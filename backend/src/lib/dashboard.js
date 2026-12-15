// Pure shaping of the owner's dashboard reply (Phase 19). No DB. Money stays in fils, quantities in units.
const { divRound } = require('./posBill');
const { parseBounds } = require('./stats');

const METHODS = ['cash', 'card'];

/** rows: the summary row of dashboardQueries; low: its lowStock row. from, to: Dates. */
function shape(rows, low, from, to) {
  const gross = Number(rows.sales.grossFils);
  const bills = Number(rows.sales.bills);
  const refundFils = Number(rows.refunds.fils);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    sales: {
      bills, grossFils: gross, discountFils: Number(rows.sales.discountFils ?? 0), refunds: Number(rows.refunds.count), refundFils,
      netFils: gross - refundFils, averageFils: bills === 0 ? 0 : divRound(gross, bills),
    },
    payments: rows.payments.filter((p) => METHODS.includes(p.method))
      .sort((x, y) => METHODS.indexOf(x.method) - METHODS.indexOf(y.method)).map((p) => ({
      method: p.method, bills: Number(p.bills), grossFils: Number(p.grossFils), refundFils: Number(p.refundFils),
    })),
    cashiers: rows.cashiers.map((c) => ({ name: c.name, bills: Number(c.bills), grossFils: Number(c.grossFils) })),
    topItems: rows.topItems.map((i) => ({
      itemId: i.itemId, name: i.name, qty: Number(i.qtyMilli) / 1000, salesFils: Number(i.salesFils),
    })),
    loyalty: {
      earned: Number(rows.loyalty.earned), redeemed: Number(rows.loyalty.redeemed), refunded: Number(rows.loyalty.refunded),
      redemptions: Number(rows.loyalty.redemptions), customers: Number(rows.loyalty.customers),
    },
    lowStock: {
      items: low.items.map((i) => ({ id: i.id, name: i.name, stockQty: i.stockMilli / 1000, lowStockQty: i.lowStockMilli / 1000 })),
      total: low.total,
    },
  };
}

const MAX_SPAN_MS = 400 * 86_400_000;

/** The owner's and the admin's ?bounds= check: [from, to], or null when it is bad or spans over 400 days. */
function dashboardBounds(raw) {
  const parsed = parseBounds(raw);
  if (parsed.error || parsed.bounds.length !== 2 || parsed.bounds[1] - parsed.bounds[0] > MAX_SPAN_MS) return null;
  return parsed.bounds;
}

module.exports = { shape, dashboardBounds };
