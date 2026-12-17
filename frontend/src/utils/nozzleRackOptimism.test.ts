import { describe, expect, it } from 'vitest';
import type { NozzleRackSlot } from '../api/client';
import { nozzleExchangeChoice } from './manualNozzleExchange';
import { predictNozzleRack } from './nozzleRackOptimism';

const nozzle = (id: number, addr_id: number): NozzleRackSlot => ({
  id, addr_id, nozzle_type: 'HS01', nozzle_diameter: '0.4', wear: 0, stat: 160, max_temp: 350,
  serial_number: '', filament_color: '', filament_id: '', filament_type: '',
});
const choice = (action: 'fetch' | 'dock', label: 'fetch' | 'exchange' | 'dock', slot = 2) => ({ slot, action, label, enabled: true });
const status = (nozzle_rack: NozzleRackSlot[]) => ({ connected: true, state: 'IDLE', nozzle_rack });

describe('predictNozzleRack', () => {
  it.each([
    ['H3C', true], ['H2C', false],
  ] as const)('%s predicts fetch and dock without mutating telemetry', (model, rackPrinter) => {
    const rack = [nozzle(16, 0), nozzle(17, 1)];
    const original = structuredClone(rack);
    const fetched = predictNozzleRack(rack, choice('fetch', 'fetch'), rackPrinter);
    expect(fetched.find((slot) => slot.id === 0)).toMatchObject({ nozzle_type: 'HS01' });
    expect(fetched.some((slot) => slot.id === 17)).toBe(false);
    expect(nozzleExchangeChoice(model, status(fetched), 2, true)).toMatchObject({ label: 'dock', enabled: true });
    const docked = predictNozzleRack(fetched, choice('dock', 'dock'), rackPrinter);
    expect(docked.some((slot) => slot.id === 0)).toBe(false);
    expect(docked.find((slot) => slot.id === 17)).toMatchObject({ nozzle_type: 'HS01' });
    expect(nozzleExchangeChoice(model, status(docked), 2, true)).toMatchObject({ label: 'fetch', enabled: true });
    expect(rack).toEqual(original);
  });

  it('returns the old H3C hotend to its home during exchange', () => {
    const rack = [nozzle(0, 1), nozzle(16, 0), nozzle(18, 2)];
    const predicted = predictNozzleRack(rack, choice('fetch', 'exchange', 3), true);
    expect(predicted.find((slot) => slot.id === 17)).toMatchObject({ addr_id: 1 });
    expect(predicted.find((slot) => slot.id === 0)).toMatchObject({ addr_id: 2 });
    expect(predicted.some((slot) => slot.id === 18)).toBe(false);
  });

  it('predicts H2C exchange without guessing the old hotend destination', () => {
    const predicted = predictNozzleRack([nozzle(0, 0), nozzle(17, 1)], choice('fetch', 'exchange'), false);
    expect(predicted.find((slot) => slot.id === 0)).toMatchObject({ addr_id: 1 });
    expect(predicted.some((slot) => slot.id === 17)).toBe(false);
  });
});
