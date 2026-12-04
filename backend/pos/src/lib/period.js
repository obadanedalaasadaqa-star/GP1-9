const SATURDAY = 6;

// The start of the local day, the week (it starts on Saturday, Q5) or the month, as a Date.
export function periodStart(period, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'week') d.setDate(d.getDate() - ((d.getDay() - SATURDAY + 7) % 7));
  if (period === 'month') d.setDate(1);
  return d;
}
