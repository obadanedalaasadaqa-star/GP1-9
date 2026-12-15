// The chat tools of the business AI (Phase 22). Same shape as aiTools.js, but for one business: [bid] is a
// context value from the staff session and no tool has a business or id field. The dispatcher is closed (S88):
// a name outside BIZ_TOOLS, app tool names included, is refused before any query.
// Outputs carry no ids, barcodes or customer data; cashiers are first names only (S89).
const { ToolInputError, capOutput, checkRange, checkFilter } = require('./aiTools');
const dashboardQueries = require('./dashboardQueries');
const businessAiQueries = require('./businessAiQueries');
const { shape } = require('./dashboard');
const { formatChange, cleanLabel } = require('./aiFormat');
const { localRangeToUtc, parseLocalDate, daysBetween } = require('./aiDates');

const MAX_TREND_DAYS = 92;
const MAX_TREND_MONTHS = 24;
const LIMITS = { get_item_sales: { def: 10, max: 20 }, get_stock: { def: 15, max: 30 } };
const SORTS = ['qty', 'sales'];

const defaultQueries = { summary: dashboardQueries.summary, ...businessAiQueries };

/** Fils as a JD string with 3 decimals (what the POS prints): jd(1255) === '1.255'. ASCII minus, no grouping. */
const jd = (fils) => (Number(fils) / 1000).toFixed(3);
const signedJd = (fils) => (fils > 0 ? `+${jd(fils)}` : jd(fils));
const qtyOf = (milli) => Number(milli) / 1000;

/** First names only (Q5, S89): from the RAW summary row, never from shape().cashiers[].name (first + last). */
const cashiersOf = (rows) => rows.cashiers.slice(0, 10).map((c) => ({
  cashier: cleanLabel(c.firstName, 40), bills: Number(c.bills), gross: jd(c.grossFils),
}));

// ── Definitions ────────────────────────────────────────────────────────────

const DATE = (what) => ({ type: 'string', description: `${what} local date, YYYY-MM-DD, inclusive.` });
const RANGE_PROPS = { from: DATE('First'), to: DATE('Last') };
const ITEM = { type: 'string', description: 'Optional: only items whose name contains this text (case-insensitive).' };

const tool = (name, description, properties, required) => ({
  name,
  description,
  strict: true,
  input_schema: { type: 'object', properties, required, additionalProperties: false },
});

const BIZ_TOOLS = [
  tool('get_sales_summary',
    'Sales for this business between two local dates (both inclusive): net, gross, refunds, discounts given, bills, average bill, payments (cash and card), sales per cashier, the top 10 items and loyalty points. Use it for any total over a period.',
    RANGE_PROPS, ['from', 'to']),
  tool('compare_periods',
    'Compares the net sales of period A with period B (local dates, inclusive): bills, the difference A minus B and the change in percent. Use it for any comparison.',
    {
      a_from: DATE('Period A first'), a_to: DATE('Period A last'),
      b_from: DATE('Period B first'), b_to: DATE('Period B last'),
    }, ['a_from', 'a_to', 'b_from', 'b_to']),
  tool('get_sales_trend',
    'Bills, gross, refunds and net per day (at most 92 days) or per month (at most 24 months apart) between two local dates. Use it for busiest days, slow days or growth over time.',
    { ...RANGE_PROPS, by: { type: 'string', enum: ['day', 'month'], description: 'day or month.' } }, ['from', 'to', 'by']),
  tool('get_item_sales',
    'Items sold between two local dates (both inclusive), net of refunds: quantity, sales and number of bills. sort: "qty" (default) for best sellers by units, "sales" for most money.',
    {
      ...RANGE_PROPS,
      item: ITEM,
      sort: { type: 'string', enum: SORTS, description: 'Optional: qty (default) or sales.' },
      limit: { type: 'integer', description: 'Optional: how many items, 1 to 20 (default 10).' },
    }, ['from', 'to']),
  tool('get_stock',
    'Current stock of the tracked items: stock and the level at which it counts as low (alertAt). low_only lists only the items that are running low.',
    {
      item: ITEM,
      low_only: { type: 'boolean', description: 'Optional: only items at or below their low-stock level.' },
      limit: { type: 'integer', description: 'Optional: how many items, 1 to 30 (default 15).' },
    }, []),
];
const DEFS = new Map(BIZ_TOOLS.map((t) => [t.name, t]));

// ── Validation ─────────────────────────────────────────────────────────────

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkLimit(name, value) {
  const { def, max } = LIMITS[name];
  const limit = value ?? def;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new ToolInputError(`limit must be a whole number from 1 to ${max}.`);
  }
  return limit;
}

function validate(name, input) {
  const def = DEFS.get(name); // a Map, so no prototype names slip through
  if (!def) throw new ToolInputError('Unknown tool.');
  if (!isPlainObject(input)) throw new ToolInputError('The input must be an object.');
  const props = def.input_schema.properties;
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(props, key)) throw new ToolInputError(`Unknown field: ${key}.`);
  }
  for (const key of def.input_schema.required) {
    if (input[key] === undefined || input[key] === null) throw new ToolInputError(`Missing field: ${key}.`);
  }
  if (name === 'compare_periods') {
    checkRange(input.a_from, input.a_to);
    checkRange(input.b_from, input.b_to);
    return { a_from: input.a_from, a_to: input.a_to, b_from: input.b_from, b_to: input.b_to };
  }
  if (name === 'get_stock') {
    if (input.low_only !== undefined && typeof input.low_only !== 'boolean') throw new ToolInputError('low_only must be true or false.');
    return { item: checkFilter(input.item), lowOnly: input.low_only === true, limit: checkLimit(name, input.limit) };
  }
  checkRange(input.from, input.to);
  const out = { from: input.from, to: input.to };
  if (name === 'get_sales_trend') {
    if (input.by !== 'day' && input.by !== 'month') throw new ToolInputError('by must be day or month.');
    out.by = input.by;
    if (input.by === 'day' && daysBetween(input.from, input.to) + 1 > MAX_TREND_DAYS) {
      throw new ToolInputError(`Per-day trends cover at most ${MAX_TREND_DAYS} days.`);
    }
    const a = parseLocalDate(input.from);
    const b = parseLocalDate(input.to);
    if (input.by === 'month' && (b.y - a.y) * 12 + (b.m - a.m) > MAX_TREND_MONTHS) {
      throw new ToolInputError(`Per-month trends can be at most ${MAX_TREND_MONTHS} months apart.`);
    }
  }
  if (name === 'get_item_sales') {
    out.item = checkFilter(input.item);
    const sort = input.sort ?? 'qty';
    if (!SORTS.includes(sort)) throw new ToolInputError('sort must be qty or sales.');
    out.sort = sort;
    out.limit = checkLimit(name, input.limit);
  }
  return out;
}

// ── Running ────────────────────────────────────────────────────────────────

const NO_LOW = { items: [], total: 0 };

async function salesSummary(bid, { from, to }, tz, q) {
  const { fromUtc, toUtc } = localRangeToUtc(from, to, tz);
  const rows = await q.summary(bid, fromUtc, toUtc);
  const d = shape(rows, NO_LOW, fromUtc, toUtc); // totals, payments, items and loyalty; cashiers come from the raw rows
  return capOutput({
    from, to,
    net: jd(d.sales.netFils), gross: jd(d.sales.grossFils), refunds: jd(d.sales.refundFils), discountsGiven: jd(d.sales.discountFils),
    bills: d.sales.bills, averageBill: jd(d.sales.averageFils),
    payments: d.payments.map((p) => ({ method: p.method, bills: p.bills, gross: jd(p.grossFils), refunds: jd(p.refundFils) })),
    cashiers: cashiersOf(rows),
    topItems: d.topItems.map((i) => ({ item: cleanLabel(i.name, 60), qty: i.qty, sales: jd(i.salesFils) })),
    loyalty: {
      pointsEarned: d.loyalty.earned, pointsRedeemed: d.loyalty.redeemed, rewardsUsed: d.loyalty.redemptions, customers: d.loyalty.customers,
    },
  }, 'topItems');
}

async function comparePeriods(bid, input, tz, q) {
  const ra = localRangeToUtc(input.a_from, input.a_to, tz);
  const rb = localRangeToUtc(input.b_from, input.b_to, tz);
  const [a, b] = (await Promise.all([q.summary(bid, ra.fromUtc, ra.toUtc), q.summary(bid, rb.fromUtc, rb.toUtc)]))
    .map((r) => shape(r, NO_LOW, ra.fromUtc, ra.toUtc).sales);
  return {
    a: { from: input.a_from, to: input.a_to, net: jd(a.netFils), bills: a.bills },
    b: { from: input.b_from, to: input.b_to, net: jd(b.netFils), bills: b.bills },
    difference: signedJd(a.netFils - b.netFils),
    change: formatChange(a.netFils, b.netFils),
  };
}

async function salesTrend(bid, { from, to, by }, tz, q) {
  const { fromUtc, toUtc } = localRangeToUtc(from, to, tz);
  const rows = await q.salesTrend(bid, fromUtc, toUtc, tz, by);
  return capOutput({
    by,
    buckets: rows.map((r) => ({
      [by]: r.bucket, bills: r.bills, gross: jd(r.grossFils), refunds: jd(r.refundFils), net: jd(r.grossFils - r.refundFils),
    })),
  }, 'buckets');
}

async function itemSales(bid, input, tz, q) {
  const { fromUtc, toUtc } = localRangeToUtc(input.from, input.to, tz);
  const rows = await q.itemSales(bid, fromUtc, toUtc, { name: input.item, sort: input.sort, limit: input.limit });
  return capOutput({
    items: rows.slice(0, input.limit).map((r) => ({ item: cleanLabel(r.name, 60), qty: qtyOf(r.qtyMilli), sales: jd(r.salesFils), bills: r.bills })),
    truncated: rows.length > input.limit,
  }, 'items');
}

async function stock(bid, input, tz, q) {
  const r = await q.stockItems(bid, { name: input.item, lowOnly: input.lowOnly, limit: input.limit });
  return capOutput({
    items: r.items.slice(0, input.limit).map((i) => ({
      item: cleanLabel(i.name, 60), stock: qtyOf(i.stockMilli), alertAt: i.lowStockMilli == null ? null : qtyOf(i.lowStockMilli),
    })),
    lowTotal: r.lowTotal,
    truncated: r.items.length > input.limit,
  }, 'items');
}

const RUNNERS = {
  get_sales_summary: salesSummary, compare_periods: comparePeriods, get_sales_trend: salesTrend,
  get_item_sales: itemSales, get_stock: stock,
};

/**
 * Validate and run one business tool for [bid] (from the staff session). queries defaults to the real
 * queries (unit tests pass fakes). Any failure that isn't a ToolInputError is logged by code only and
 * rethrown as a generic error, so a database error that echoes the owner's filter text never reaches a log (S92).
 */
async function runBusinessTool(name, input, { bid, tz, queries = defaultQueries }) {
  const clean = validate(name, input);
  try {
    return await RUNNERS[name](bid, clean, tz, queries);
  } catch (err) {
    if (err instanceof ToolInputError) throw err;
    console.error(`[pos/ai] tool ${name} ${err?.code ?? err?.name}`);
    throw new Error('tool failed');
  }
}

module.exports = { BIZ_TOOLS, runBusinessTool, validate, cashiersOf, jd, signedJd };
