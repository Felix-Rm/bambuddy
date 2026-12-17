import type { NozzleRackSlot } from '../api/client';
import type { NozzleExchangeChoice } from './manualNozzleExchange';

/** Predict rack locations after publication, without mutating the input. Printer
 * telemetry remains authoritative and will replace this cache on its next update. */
export function predictNozzleRack(slots: NozzleRackSlot[], choice: NozzleExchangeChoice, rackPrinter: boolean): NozzleRackSlot[] {
  const target = choice.slot + 15;
  const carriage = slots.find((slot) => slot.id === 0 && (slot.nozzle_diameter || slot.nozzle_type));
  const targetSlot = slots.find((slot) => slot.id === target && (slot.nozzle_diameter || slot.nozzle_type));
  let next = slots.filter((slot) => slot.id !== 0 && slot.id !== target);
  if (choice.action === 'dock') {
    if (carriage) next = [...next, { ...carriage, id: target }];
  } else {
    if (rackPrinter && carriage && carriage.addr_id != null && carriage.addr_id >= 0 && carriage.addr_id < 9) {
      const home = 16 + carriage.addr_id;
      next = [...next.filter((slot) => slot.id !== home), { ...carriage, id: home }];
    }
    if (targetSlot) next = [...next, { ...targetSlot, id: 0, ...(rackPrinter ? { addr_id: choice.slot - 1 } : {}) }];
  }
  return next;
}
