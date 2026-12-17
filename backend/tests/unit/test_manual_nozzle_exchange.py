"""Operator-requested rack moves use the printer's normal live state."""

import json
from unittest.mock import MagicMock

import pytest

from backend.app.services.bambu_mqtt import BambuMQTTClient
from backend.app.services.manual_nozzle_exchange import NozzleExchangeError


def client(model="H3C"):
    c = BambuMQTTClient("127.0.0.1", "SERIAL", "secret", model=model)
    c._client = MagicMock()
    c._client.publish.return_value.rc = 0
    c.state.connected = True
    c.state.state = "IDLE"
    return c


def hotend(ident, home=None, **kwargs):
    return {"id": ident, "type": "HS01", "diameter": "0.4", "addr_id": home, **kwargs}


def wire(c):
    args, kwargs = c._client.publish.call_args
    assert args[0] == c.topic_publish
    assert kwargs["qos"] == 1
    return json.loads(args[1])["print"]


def test_h3c_fetch_then_dock_then_fetch_without_pending():
    c = client()
    c.state.nozzle_rack = [hotend(17, 1), hotend(18, 2)]
    seq = c.manual_nozzle_exchange("fetch", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 17, "to": 0}
    c.state.nozzle_rack = [hotend(0, 1), hotend(18, 2)]
    seq = c.manual_nozzle_exchange("dock", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 0, "to": 17}
    c.state.nozzle_rack = [hotend(17, 1), hotend(18, 2)]
    c.manual_nozzle_exchange("fetch", 2)
    assert c._client.publish.call_count == 3
    assert not hasattr(c, "_manual_nozzle_pending")


def test_h2c_fetch_and_dock_payloads():
    c = client("O1C2")
    c.state.nozzle_rack = [hotend(16), hotend(21)]
    seq = c.manual_nozzle_exchange("fetch", 6)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 21, "to": 0}
    c.state.nozzle_rack = [hotend(16), hotend(0)]
    seq = c.manual_nozzle_exchange("dock", 6)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 0, "to": 21}


@pytest.mark.parametrize("model", ["H2C", "H3C"])
@pytest.mark.parametrize("state", ["RUNNING", "PAUSE"])
@pytest.mark.parametrize("action", ["fetch", "dock"])
def test_printing_or_paused_refused(model, state, action):
    c = client(model)
    c.state.state = state
    with pytest.raises(NozzleExchangeError, match="printing or paused"):
        c.manual_nozzle_exchange(action, 1)
    c._client.publish.assert_not_called()


@pytest.mark.parametrize("model", ["H2C", "H3C"])
def test_dock_then_fetch_with_unchanged_rack(model):
    c = client(model)
    c.state.nozzle_rack = [hotend(0, 1), hotend(18, 2)]
    seq = c.manual_nozzle_exchange("dock", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 0, "to": 17}
    # The telemetry still says the tool is on the carriage, not in slot 2.
    seq = c.manual_nozzle_exchange("fetch", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 17, "to": 0}
    assert c._client.publish.call_count == 2


@pytest.mark.parametrize("model", ["H2C", "H3C"])
def test_fetch_then_dock_with_unchanged_rack(model):
    c = client(model)
    c.state.nozzle_rack = [hotend(17, 1), hotend(18, 2)]
    seq = c.manual_nozzle_exchange("fetch", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 17, "to": 0}
    # The telemetry still says slot 2 is occupied and the carriage is empty.
    seq = c.manual_nozzle_exchange("dock", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 0, "to": 17}
    assert c._client.publish.call_count == 2


def test_h3c_exchange_then_dock_uses_predicted_home_not_stale_carriage():
    c = client()
    c.state.nozzle_rack = [hotend(0, 1), hotend(18, 2)]
    seq = c.manual_nozzle_exchange("fetch", 3)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 18, "to": 0}
    # The exchange will mount slot 3, but telemetry still reports slot 2.
    seq = c.manual_nozzle_exchange("dock", 3)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 0, "to": 18}
    assert c._client.publish.call_count == 2


def test_rack_occupancy_and_home_are_not_authoritative():
    c = client()
    c.state.nozzle_rack = [hotend(0), hotend(0, 1), hotend(17, 1), hotend(17, 1)]
    c.manual_nozzle_exchange("fetch", 2)
    c.manual_nozzle_exchange("dock", 2)
    c.state.nozzle_rack = [{"id": 17, "type": "", "diameter": ""}]
    c.manual_nozzle_exchange("fetch", 2)
    c.state.nozzle_rack = []
    c.state.state = "unknown"
    c.manual_nozzle_exchange("dock", 2)
    assert c._client.publish.call_count == 4


def test_chamber_guard_only_when_reported():
    c = client()
    c.state.nozzle_rack = [hotend(16, 0, stat=32)]
    c.state.temperatures["chamber"] = 38
    with pytest.raises(NozzleExchangeError, match="Chamber"):
        c.manual_nozzle_exchange("fetch", 1)
    c.state.temperatures.clear()
    c.manual_nozzle_exchange("fetch", 1)


def test_chamber_guard_follows_stale_mounted_h3c_home():
    c = client()
    c.state.nozzle_rack = [hotend(0, 1, stat=32), hotend(18, 2, stat=0)]
    c.state.temperatures["chamber"] = 38
    c.manual_nozzle_exchange("dock", 2)
    with pytest.raises(NozzleExchangeError, match="Chamber"):
        c.manual_nozzle_exchange("fetch", 2)
    # A different unloaded hotend is not blocked by the mounted tool.
    c.manual_nozzle_exchange("fetch", 3)
    assert c._client.publish.call_count == 2


def test_chamber_guard_ignores_other_rack_slot_with_stale_home():
    c = client()
    c.state.nozzle_rack = [hotend(16, 1, stat=32), hotend(17, 1, stat=0)]
    c.state.temperatures["chamber"] = 38
    c.manual_nozzle_exchange("fetch", 2)
    c._client.publish.assert_called_once()


@pytest.mark.parametrize("chamber", [None, True, float("nan"), float("inf"), 37.9])
def test_chamber_guard_does_not_block_without_high_finite_temperature(chamber):
    c = client()
    c.state.nozzle_rack = [hotend(16, 0, stat=32)]
    c.state.temperatures["chamber"] = chamber
    c.manual_nozzle_exchange("fetch", 1)
    c._client.publish.assert_called_once()


@pytest.mark.parametrize("action,position", [("invalid", 1), ("fetch", True), ("dock", 0), ("dock", 1.0)])
def test_invalid_action_or_position(action, position):
    c = client()
    with pytest.raises(NozzleExchangeError, match="Invalid action or rack position"):
        c.manual_nozzle_exchange(action, position)
    c._client.publish.assert_not_called()


@pytest.mark.parametrize("model,position", [("H2C", 7), ("H3C", 10), ("X1C", 1)])
def test_invalid_model_or_position(model, position):
    c = client(model)
    with pytest.raises(NozzleExchangeError):
        c.manual_nozzle_exchange("fetch", position)
    c._client.publish.assert_not_called()


def test_disconnected_and_publish_failure():
    c = client()
    c.state.connected = False
    with pytest.raises(NozzleExchangeError, match="not connected"):
        c.manual_nozzle_exchange("fetch", 1)
    c._client.publish.assert_not_called()
    c.state.connected = True
    c._client.publish.return_value.rc = 1
    with pytest.raises(NozzleExchangeError, match="Failed to publish"):
        c.manual_nozzle_exchange("fetch", 1)
    c._client.publish.return_value.rc = 0
    c.manual_nozzle_exchange("fetch", 1)


def test_carriage_only_does_not_make_unreported_rack_empty():
    c = client("H2C")
    c.state.nozzle_rack = [hotend(0)]
    c.manual_nozzle_exchange("fetch", 2)
    assert wire(c)["from"] == 17


def test_h3c_capture_requires_no_extra_telemetry():
    from copy import deepcopy

    from backend.tests.unit.test_h3c_ams3h import FRAME

    c = client()
    data = deepcopy(FRAME)
    data["gcode_state"] = "IDLE"
    c._update_state(data)
    seq = c.manual_nozzle_exchange("dock", 7)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 0, "to": 22}


def test_movement_is_scoped_to_requested_client():
    first, second = client(), client()
    first.state.nozzle_rack = [hotend(16, 0)]
    second.state.nozzle_rack = [hotend(17, 1)]
    first.manual_nozzle_exchange("fetch", 1)
    second._client.publish.assert_not_called()


def test_h3c_exchange_with_mounted_tool_uses_selected_rack_source():
    c = client()
    c.state.nozzle_rack = [hotend(0, 1), hotend(18, 2)]
    seq = c.manual_nozzle_exchange("fetch", 3)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 18, "to": 0}
    c.state.nozzle_rack = [hotend(17, 1), hotend(0, 2)]
    seq = c.manual_nozzle_exchange("fetch", 2)
    assert wire(c) == {"command": "nozzle_exchange", "sequence_id": seq, "from": 17, "to": 0}
    assert c._client.publish.call_count == 2


def test_h3c_exchange_ignores_unknown_or_occupied_stale_home():
    c = client()
    c.state.nozzle_rack = [hotend(0), hotend(18, 2)]
    c.manual_nozzle_exchange("fetch", 3)
    c.state.nozzle_rack = [hotend(0, 1), hotend(17, 1), hotend(18, 2)]
    c.manual_nozzle_exchange("fetch", 3)
    assert c._client.publish.call_count == 2
