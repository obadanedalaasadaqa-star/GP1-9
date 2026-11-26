// The one small chart under an Ask AI answer. Built only from the outputs of
// the tools that answer ran (server-made, validated data), never from the
// model's text or its raw tool input. The last chartable tool wins; if its
// builder has too little data, the one before it is tried.
//
// Arabic (Phase 14, lang 'ar'): only `label` and `title` fields change. The
// machine `change` ('new', '+12%', '-8%', '0%') stays as it is in both
// languages, because the app branches on it. Monthly columns are the month
// name alone; the year is in the title as a month span (P2). The English
// month labels are parsed from the tool output; nothing is ever added to the
// tool output, which goes to the model.
const { cleanLabel } = require('./aiFormat');
const { rangeLabel, MONTHS_LONG } = require('./aiDates');
const { MONTHS_AR, categoryAr, monthSpanLabelAr, rangeLabelAr } = require('./i18n/months');

const MAX_BARS = 8;
const MAX_STORES = 5;
const MAX_COLUMNS = 25;
const MAX_PAIRS = 5;

// A finite number >= 0, rounded to 3 decimals; anything else is 0.
function num(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 1000) / 1000;
}

const label = (s) => cleanLabel(s, 40);
const item = (l, v, note) => ({ label: label(l), value: num(v), ...(note !== undefined && { note }) });

// 'November 2026' -> 'Nov 26'; null when the month name is unknown.
function shortMonth(s) {
  const m = /^(\S+) (\d{4})$/.exec(String(s ?? ''));
  if (!m || !MONTHS_LONG.includes(m[1])) return null;
  return `${m[1].slice(0, 3)} ${m[2].slice(2)}`;
}

// 'November 2026' -> '2026-11' (the tool's English label); null when unknown.
function monthKeyOf(s) {
  const m = /^(\S+) (\d{4})$/.exec(String(s ?? ''));
  const i = m ? MONTHS_LONG.indexOf(m[1]) : -1;
  return i < 0 ? null : `${m[2]}-${String(i + 1).padStart(2, '0')}`;
}

// The range label in the chart's language.
const range = (from, to, lang) => (lang === 'ar' ? rangeLabelAr(from, to) : rangeLabel(from, to));
// A category label: the five known ones in Arabic, others as sent.
const cat = (c, lang) => (lang === 'ar' ? categoryAr(c) : c);

function categoryChart(out, lang) {
  const cats = (out.categories ?? []).slice(0, MAX_BARS);
  if (cats.length < 2) return null;
  const items = cats.map((c) => item(cat(c.category, lang), c.total, `${c.sharePercent}%`));
  if (items.every((i) => i.value === 0)) return null;
  const title = lang === 'ar'
    ? `حسب الفئة · ${range(out.from, out.to, lang)}`
    : `By category · ${rangeLabel(out.from, out.to)}`;
  return { kind: 'bars', title, unit: 'JD', items };
}

function summaryChart(out, lang) {
  const stores = (out.topStores ?? []).slice(0, MAX_STORES);
  if (stores.length < 2) return null;
  return {
    kind: 'bars',
    title: lang === 'ar'
      ? `أكبر المتاجر · ${range(out.from, out.to, lang)}`
      : `Top stores · ${rangeLabel(out.from, out.to)}`,
    unit: 'JD',
    items: stores.map((s) => item(s.store, s.total)),
  };
}

function monthlyChart(out, lang) {
  const months = (out.months ?? []).slice(0, MAX_COLUMNS);
  if (months.length === 0) return null;
  const items = [];
  const keys = [];
  for (const m of months) {
    const short = shortMonth(m.month);
    if (!short) return null;
    if (lang === 'ar') {
      // The month name alone (never «نوفمبر 26», which reads as a day).
      const key = monthKeyOf(m.month);
      // shortMonth and monthKeyOf read the same names today; if they ever
      // drift, drop the chart instead of throwing (code review #8).
      if (!key) return null;
      keys.push(key);
      items.push(item(MONTHS_AR[Number(key.slice(5)) - 1], m.total));
    } else {
      items.push(item(short, m.total));
    }
  }
  if (items.every((i) => i.value === 0)) return null;
  const title = lang === 'ar'
    ? `الإنفاق الشهري · ${monthSpanLabelAr(keys[0], keys[keys.length - 1])}`
    : 'Monthly spending';
  return { kind: 'columns', title, unit: 'JD', items };
}

function compareChart(out, lang) {
  if (!out.a || !out.b) return null;
  const a = num(out.a.total);
  const b = num(out.b.total);
  if (a === 0 && b === 0) return null;
  const aLabel = range(out.a.from, out.a.to, lang);
  const bLabel = range(out.b.from, out.b.to, lang);
  return {
    kind: 'compare',
    title: lang === 'ar' ? `${aLabel} مقابل ${bLabel}` : `${aLabel} vs ${bLabel}`,
    unit: 'JD',
    items: [],
    a: { label: label(aLabel), value: a },
    b: { label: label(bLabel), value: b },
    change: out.change, // a machine string in every language
    pairs: (out.categories ?? []).slice(0, MAX_PAIRS).map((c) => ({
      label: label(cat(c.category, lang)), a: num(c.aTotal), b: num(c.bTotal),
    })),
  };
}

function topProductsChart(out, lang) {
  const ar = lang === 'ar';
  const scope = typeof out.scope === 'object' && out.scope
    ? range(out.scope.from, out.scope.to, lang)
    : (ar ? 'كل الإيصالات' : 'all receipts');
  const products = out.products ?? [];
  let title;
  let unit;
  let items;
  if (out.sort === 'spend') {
    title = ar ? `الأكثر إنفاقًا · ${scope}` : `Most spent on · ${scope}`;
    unit = 'JD';
    items = products.filter((p) => p.spent != null).slice(0, MAX_BARS).map((p) => item(p.name, p.spent));
  } else if (out.sort === 'quantity') {
    title = ar ? `الأكثر شراءً بالكمية · ${scope}` : `Most bought by quantity · ${scope}`;
    unit = 'items';
    items = products.slice(0, MAX_BARS).map((p) => item(p.name, p.quantity));
  } else {
    // 'times', and the default if sort were ever missing.
    title = ar ? `الأكثر شراءً · ${scope}` : `Most bought · ${scope}`;
    unit = 'times';
    items = products.slice(0, MAX_BARS).map((p) => item(p.name, p.timesBought));
  }
  if (items.length < 2) return null;
  return { kind: 'bars', title, unit, items };
}

const BUILDERS = {
  get_category_breakdown: categoryChart,
  get_spending_summary: summaryChart,
  get_monthly_totals: monthlyChart,
  compare_periods: compareChart,
  get_top_products: topProductsChart,
};

/**
 * runs: [{ name, out }] for every tool run that succeeded, in order.
 * lang: 'en' (default) or 'ar' (labels and titles only).
 * Returns one chart object or null.
 */
function buildChart(runs, lang = 'en') {
  for (let i = (runs?.length ?? 0) - 1; i >= 0; i--) {
    const build = BUILDERS[runs[i].name];
    if (!build || !runs[i].out) continue;
    const chart = build(runs[i].out, lang);
    if (chart) return chart;
  }
  return null;
}

module.exports = { buildChart, shortMonth };
