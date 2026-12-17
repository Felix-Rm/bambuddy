import { describe, expect, it } from 'vitest';
import type { NozzleRackSlot, PrinterStatus } from '../api/client';
import { nozzleExchangeChoice } from './manualNozzleExchange';

const nozzle = (id: number, addr_id: number): NozzleRackSlot => ({
  id, addr_id, nozzle_type: 'HS01', nozzle_diameter: '0.4', wear: 0, stat: 160, max_temp: 350,
  serial_number: '', filament_color: '', filament_id: '', filament_type: '',
});
const empty = (id: number): NozzleRackSlot => ({ ...nozzle(id, 0), nozzle_type: '', nozzle_diameter: '' });
const status = (nozzle_rack: NozzleRackSlot[], extra: Partial<PrinterStatus> = {}) => ({
  connected: true, state: 'IDLE', nozzle_rack, ...extra,
}) as Pick<PrinterStatus, 'connected' | 'state' | 'nozzle_rack'>;

describe('manual nozzle choices', () => {
  it('offers H3C Dock at the mounted home and Exchange for another occupied slot', () => {
    const rack = [nozzle(0, 1), nozzle(16, 0), nozzle(18, 2)];
    expect(nozzleExchangeChoice('H3C', status(rack), 2, true)).toMatchObject({ action: 'dock', label: 'dock', enabled: true });
    expect(nozzleExchangeChoice('H3C', status(rack), 1, true)).toMatchObject({ action: 'fetch', label: 'exchange', enabled: true });
    expect(nozzleExchangeChoice('H3C', status(rack), 4, true)).toMatchObject({ action: 'dock', enabled: false, reason: 'home' });
  });

  it('offers Fetch without a carriage and Dock once fresh telemetry shows the fetched tool mounted', () => {
    const before = status([nozzle(16, 0), nozzle(17, 1), nozzle(18, 2)]);
    const after = status([nozzle(0, 1), nozzle(16, 0), nozzle(18, 2)]);
    expect(nozzleExchangeChoice('N10', before, 2, true)).toMatchObject({ action: 'fetch', label: 'fetch', enabled: true });
    expect(nozzleExchangeChoice('N10', after, 2, true)).toMatchObject({ action: 'dock', label: 'dock', enabled: true });
    expect(nozzleExchangeChoice('H3C', before, 4, true)).toMatchObject({ action: 'dock', enabled: false });
  });

  it('offers H2C Fetch or Exchange for occupied slots and Dock for empty slots', () => {
    const mounted = status([nozzle(0, 0), nozzle(16, 0), empty(17)]);
    expect(nozzleExchangeChoice('H2C', mounted, 1, true)).toMatchObject({ action: 'fetch', label: 'exchange', enabled: true });
    expect(nozzleExchangeChoice('O1C', mounted, 2, true)).toMatchObject({ action: 'dock', enabled: true });
    expect(nozzleExchangeChoice('H2C', mounted, 3, true)).toMatchObject({ action: 'dock', enabled: true });
    const unmounted = status([nozzle(16, 0)]);
    expect(nozzleExchangeChoice('H2C', unmounted, 1, true)).toMatchObject({ action: 'fetch', label: 'fetch', enabled: true });
    expect(nozzleExchangeChoice('H2C', unmounted, 2, true)).toMatchObject({ action: 'dock', enabled: false });
  });

  it.each(['H2C', 'H3C'])('disables %s controls while busy, disconnected, unauthorized or pending', (model) => {
    const rack = [nozzle(0, 1), nozzle(16, 0)];
    for (const state of ['RUNNING', 'PAUSE', 'PREPARE']) {
      expect(nozzleExchangeChoice(model, status(rack, { state }), 1, true)?.enabled).toBe(false);
      expect(nozzleExchangeChoice(model, status(rack, { state }), 2, true)?.enabled).toBe(false);
    }
    expect(nozzleExchangeChoice(model, status(rack, { connected: false }), 1, true)?.enabled).toBe(false);
    expect(nozzleExchangeChoice(model, status(rack), 1, false)?.enabled).toBe(false);
    expect(nozzleExchangeChoice(model, status(rack), 1, true, true)?.enabled).toBe(false);
  });

  it('rejects unsupported models and positions and does not infer an action from missing telemetry', () => {
    expect(nozzleExchangeChoice('P3C', status([nozzle(16, 0)]), 1, true)).toBeUndefined();
    expect(nozzleExchangeChoice('H2C', status([nozzle(16, 0)]), 7, true)).toBeUndefined();
    expect(nozzleExchangeChoice('H3C', status([nozzle(16, 0)]), 10, true)).toBeUndefined();
    expect(nozzleExchangeChoice('H3C', status([]), 1, true)?.enabled).toBe(false);
  });
});
