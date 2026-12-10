const { cleanText, parseImageUrl } = require('./posItems');

// Open Food Facts v2 (ODbL, no key). A constant URL: only the digit code is added (S109).
const BASE = 'https://world.openfoodfacts.org/api/v2/product/';
const FIELDS = '?fields=product_name,brands,quantity,image_front_small_url';
const MAX_BODY = 64 * 1024;
const MAX_NAME = 80;

/**
 * { name, imageUrl } for a barcode, or null for a miss, a timeout, a bad reply or an outage. Never throws.
 * Only these two fields leave the server; both are cleaned or allowlisted.
 * shortcut: no cache and no global cap; Open Food Facts allows ~100 product reads/min, posLookup keeps one
 * owner far below that. Add an in-memory cache if many shops use it.
 */
async function lookupProduct(code, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`${BASE}${encodeURIComponent(code)}${FIELDS}`, {
      redirect: 'error', signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'NexusPOS/1.0' },
    });
    if (!res.ok || Number(res.headers.get('content-length')) > MAX_BODY) return null;
    const text = await res.text();
    if (text.length > MAX_BODY) return null;
    const body = JSON.parse(text);
    if (body?.status !== 1 || body.product === null || typeof body.product !== 'object') return null;
    const p = body.product;
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    const brand = str(p.brands).split(',')[0].trim();
    const title = str(p.product_name);
    const parts = [brand && !title.toLowerCase().includes(brand.toLowerCase()) ? brand : '', title, str(p.quantity)];
    const name = [...cleanText(parts.filter(Boolean).join(' '))].slice(0, MAX_NAME).join('').trim();
    if (!name) return null;
    return { name, imageUrl: parseImageUrl(p.image_front_small_url) ?? null };
  } catch (err) {
    console.error('[lookup] failed', err?.name);
    return null;
  }
}

module.exports = { lookupProduct };
