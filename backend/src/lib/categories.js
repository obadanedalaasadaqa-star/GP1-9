// The receipt categories (Phase 13). Stores use the first five; receipts the
// user adds can use all eight. The app mirrors this list in the same order.
const STORE_CATEGORIES = Object.freeze(['Supermarket', 'Food', 'Pharmacy', 'Clothing', 'Electronics']);
const ALL_CATEGORIES = Object.freeze([...STORE_CATEGORIES, 'Services', 'Bills', 'Other']);

// Exact match on the list (never `name in obj`, so 'constructor' or
// '__proto__' can't pass).
const isUserCategory = (name) => ALL_CATEGORIES.includes(name);

module.exports = { STORE_CATEGORIES, ALL_CATEGORIES, isUserCategory };
