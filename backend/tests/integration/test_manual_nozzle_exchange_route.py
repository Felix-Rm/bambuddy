"""Manual hotend movement HTTP contract on an isolated FastAPI app."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import FastAPI

from backend.app.api.routes.printers import router
from backend.app.core.database import get_db
from backend.app.core.permissions import Permission
from backend.app.services.manual_nozzle_exchange import NozzleExchangeError

pytestmark = pytest.mark.asyncio


@pytest.fixture
def app_and_manager():
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    route = next(r for r in router.routes if r.path.endswith("/{printer_id}/nozzle-exchange"))
    permission_dep = route.dependant.dependencies[0].call
    app.dependency_overrides[permission_dep] = lambda: None
    result = SimpleNamespace(scalar_one_or_none=lambda: SimpleNamespace(id=1))
    app.dependency_overrides[get_db] = lambda: SimpleNamespace(execute=AsyncMock(return_value=result))
    with patch("backend.app.api.routes.printers.printer_manager") as manager:
        yield app, manager


async def test_publish_is_only_acknowledged_as_published(app_and_manager):
    app, manager = app_and_manager
    manager.get_client.return_value.manual_nozzle_exchange.return_value = "55"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/api/v1/printers/1/nozzle-exchange", json={"action": "fetch", "position": 9})
    assert response.status_code == 202
    assert response.json()["status"] == "published"
    assert "not confirmed" in response.json()["message"]
    manager.get_client.return_value.manual_nozzle_exchange.assert_called_once_with("fetch", 9)


async def test_validation_and_refusal(app_and_manager):
    app, manager = app_and_manager
    manager.get_client.return_value.manual_nozzle_exchange.side_effect = NozzleExchangeError("Rack busy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        url = "/api/v1/printers/1/nozzle-exchange"
        response = await client.post(url, json={"action": "dock", "position": 2})
        assert response.status_code == 409
        assert response.json()["detail"] == "Rack busy"
        for body in (
            {"action": "fetch", "position": True},
            {"action": "other", "position": 1},
            {"action": "dock", "position": 10},
        ):
            assert (await client.post(url, json=body)).status_code == 422


async def test_route_uses_printer_scoped_control_permission():
    route = next(r for r in router.routes if r.path.endswith("/{printer_id}/nozzle-exchange"))
    checker = route.dependant.dependencies[0].call
    permission_checker = next(cell.cell_contents for cell in checker.__closure__ if callable(cell.cell_contents))
    assert any(
        Permission.PRINTERS_CONTROL.value in cell.cell_contents
        for cell in permission_checker.__closure__
        if isinstance(cell.cell_contents, list)
    )
    assert "resolve_request_printer_scope" in checker.__code__.co_names
