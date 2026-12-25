import {nightsBetween} from '../public/invoice-validation.js';
export {toPaise,nightsBetween} from '../public/invoice-validation.js';

export function bookingTotals({ checkin, checkout, rooms_count, nightly_rate_paise, paid_paise = 0, tax_rate = 5 }) {
  const nights = nightsBetween(checkin, checkout);
  if (!Number.isInteger(rooms_count) || rooms_count < 1) throw new Error('Room count must be positive');
  if (!Number.isSafeInteger(nightly_rate_paise) || nightly_rate_paise < 0) throw new Error('Invalid nightly rate');
  if (!Number.isSafeInteger(paid_paise) || paid_paise < 0) throw new Error('Invalid payments');
  const total = nights * rooms_count * nightly_rate_paise;
  if (!Number.isSafeInteger(total)) throw new Error('Total exceeds allowed range');
  const taxable = Math.round(total * 100 / (100 + tax_rate));
  return { nights, total_paise: total, taxable_paise: taxable, gst_paise: total - taxable,
    paid_paise, due_paise: Math.max(0, total - paid_paise),
    credit_paise: Math.max(0, paid_paise - total) };
}
