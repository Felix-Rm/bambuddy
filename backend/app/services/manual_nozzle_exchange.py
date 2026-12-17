"""Validation for operator-requested H2C and H3C rack movements."""

import math


class NozzleExchangeError(ValueError):
    """The requested movement cannot be sent."""


def _model(value):
    if not isinstance(value, str):
        return None
    key = "".join(value.upper().replace("-", " ").split())
    return {
        "H2C": "H2C",
        "O1C": "H2C",
        "O1C2": "H2C",
        "BAMBULABH2C": "H2C",
        "H3C": "H3C",
        "N10": "H3C",
        "BAMBULABH3C": "H3C",
    }.get(key)


def validate_nozzle_exchange(state, configured_model, action, position):
    """Return firmware source and destination IDs for one selected rack slot.

    Rack occupancy and mounted/home information can lag queued commands. The
    operator must select a valid movement (including the fixed H3C home); the
    printer ultimately decides whether it can execute it.
    """
    model = _model(configured_model)
    if model is None:
        raise NozzleExchangeError("Manual exchange is supported only on H2C and H3C")
    count = 9 if model == "H3C" else 6
    if action not in ("fetch", "dock") or type(position) is not int or not 1 <= position <= count:
        raise NozzleExchangeError("Invalid action or rack position")
    if str(state.state).upper() in ("RUNNING", "PAUSE"):
        raise NozzleExchangeError("Printer is printing or paused")

    target = 15 + position
    if action == "fetch":
        # Filament status is attached to a hotend and follows it between rack
        # and carriage. Look up its fixed home as well as its current rack ID,
        # so a queued dock followed by fetch is guarded even with stale data.
        rack = state.nozzle_rack or []
        chamber = state.temperatures.get("chamber")
        if (
            model == "H3C"
            and isinstance(chamber, (int, float))
            and not isinstance(chamber, bool)
            and math.isfinite(chamber)
            and chamber >= 38
            and any(
                isinstance(entry, dict)
                and (
                    entry.get("id") == target
                    or (entry.get("id") == 0 and entry.get("addr_id") == position - 1)
                )
                and type(entry.get("stat")) is int
                and entry["stat"] & (0b1111 << 5)
                for entry in rack
            )
        ):
            raise NozzleExchangeError("Chamber must be below 38 C to fetch a loaded hotend")
        return target, 0

    return 0, target
