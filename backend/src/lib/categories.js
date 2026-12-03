// The receipt categories (Phase 13). Stores use the first five; receipts the
// user adds can use all eight. The app mirrors this list in the same order.
const STORE_CATEGORIES = Object.freeze(['Supermarket', 'Food', 'Pharmacy', 'Clothing', 'Electronics']);
const ALL_CATEGORIES = Object.freeze([...STORE_CATEGORIES, 'Services', 'Bills', 'Other']);
// The main receipt category a POS business picks (Phase 16): the store five
// plus Services and Other. Never Bills.
const BUSINESS_CATEGORIES = Object.freeze([...STORE_CATEGORIES, 'Services', 'Other']);

// Exact match on the list (never `name in obj`, so 'constructor' or
// '__proto__' can't pass).
const isUserCategory = (name) => ALL_CATEGORIES.includes(name);

module.exports = { STORE_CATEGORIES, ALL_CATEGORIES, BUSINESS_CATEGORIES, isUserCategory };
