// The Sell menu panel's sections (Phase 20): the active menu items of the till cache, grouped by
// category. A section is { name, items }; items with no category go in a last section with name null.
export function menuSections(items, locale) {
  const by = new Map();
  for (const it of items) {
    if (it.kind !== 'menu_item' || !it.active) continue;
    const key = it.category || null;
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(it);
  }
  const cmp = (a, b) => a.localeCompare(b, locale);
  return [...by]
    .map(([name, list]) => ({ name, items: list.sort((a, b) => cmp(a.name, b.name)) }))
    .sort((a, b) => (a.name === null) - (b.name === null) || (a.name === null ? 0 : cmp(a.name, b.name)));
}
