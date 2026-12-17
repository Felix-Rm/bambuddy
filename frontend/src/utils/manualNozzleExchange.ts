import type { NozzleRackSlot, PrinterStatus } from '../api/client';

export type NozzleExchangeAction = 'fetch' | 'dock';
export type NozzleExchangeLabel = 'fetch' | 'exchange' | 'dock';
export interface NozzleExchangeChoice {
  slot: number;
  action: NozzleExchangeAction;
  label: NozzleExchangeLabel;
  enabled: boolean;
  reason?: 'home' | 'unknown' | 'unavailable';
}

/** Choose the rack action from current display telemetry. The printer and
 * server remain responsible for validating and executing the requested move. */
export function nozzleExchangeChoice(
  model: string | null | undefined,
  status: Pick<PrinterStatus, 'connected' | 'state' | 'nozzle_rack'> | undefined,
  position: number,
  canControl: boolean,
  pending = false,
): NozzleExchangeChoice | undefined {
  const normalized = (model ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
  const isH3C = ['H3C', 'N10', 'BAMBULABH3C'].includes(normalized);
  const isH2C = ['H2C', 'O1C', 'O1C2', 'BAMBULABH2C'].includes(normalized);
  const size = isH3C ? 9 : isH2C ? 6 : 0;
  if (!size || !Number.isInteger(position) || position < 1 || position > size) return undefined;

  const slots = status?.nozzle_rack;
  const populated = (slot: NozzleRackSlot) => !!(slot.nozzle_diameter || slot.nozzle_type);
  const carriage = slots?.find((slot) => slot.id === 0);
  const hasMounted = !!carriage && populated(carriage);
  const mountedHome = isH3C && hasMounted && Number.isInteger(carriage.addr_id)
    && carriage.addr_id! >= 0 && carriage.addr_id! < size ? carriage.addr_id! + 1 : undefined;
  const entry = slots?.find((slot) => slot.id === 15 + position);
  const occupied = !!entry && populated(entry);
  const homeDock = mountedHome === position;
  const action: NozzleExchangeAction = homeDock || !occupied ? 'dock' : 'fetch';
  const label: NozzleExchangeLabel = action === 'dock' ? 'dock' : hasMounted ? 'exchange' : 'fetch';
  let reason: NozzleExchangeChoice['reason'];
  if (!status?.connected || !['IDLE', 'FINISH', 'FAILED'].includes(status.state ?? '') || !canControl || pending) {
    reason = 'unavailable';
  } else if (!slots?.length || (action === 'dock' && !hasMounted)) {
    reason = 'unknown';
  } else if (action === 'dock' && isH3C && !homeDock) {
    reason = mountedHome == null ? 'unknown' : 'home';
  }
  return { slot: position, action, label, enabled: !reason, reason };
}
