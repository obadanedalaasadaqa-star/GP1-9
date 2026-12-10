// The menu (restaurant, Phase 20) or services (Phase 21) panel on Sell: section tabs and a tile grid.
// Roving tabindex for both (no focusgroup, design.md top). Names are text children only (S81).
import { useMemo, useRef, useState } from 'react';
import { t, lang } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { formatFils } from '../lib/money.js';
import { menuSections } from '../lib/menu.js';
import { Ltr, Sent } from '../ui.jsx';

// The nearest tile in direction [dir] from [from], by live edges: same row or column first, then the smallest gap.
function nearestTile(tiles, from, dir) {
  const a = from.getBoundingClientRect();
  let best = null;
  for (const el of tiles) {
    if (el === from) continue;
    const b = el.getBoundingClientRect();
    const dx = (b.left + b.right - a.left - a.right) / 2;
    const dy = (b.top + b.bottom - a.top - a.bottom) / 2;
    const ahead = dir === 'right' ? dx > 1 : dir === 'left' ? dx < -1 : dir === 'down' ? dy > 1 : dy < -1;
    if (!ahead) continue;
    const along = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
    const across = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    const score = (across > 1 ? 1e6 : 0) + along + across * 10;
    if (!best || score < best.score) best = { el, score };
  }
  return best?.el ?? null;
}

export function MenuPanel({ items, owner, onAdd, onEscape, kind = 'menu_item' }) {
  const k = kind === 'service' ? 'services' : 'menu'; // the i18n key prefix
  const sections = useMemo(() => menuSections(items, lang(), kind), [items, kind]);
  const [selKey, setSelKey] = useState(null); // '' is the "Other" section
  const [tileId, setTileId] = useState(null);
  const tabs = useRef(null);
  const grid = useRef(null);

  if (sections.length === 0) {
    return (
      <div className="nx-row nx-gap-12">
        <p className="nx-fs-14 nx-muted">{t(owner ? `${k}.emptyOwner` : `${k}.emptyCashier`)}</p>
        {owner && <Link to="/pos" className="nx-link nx-fs-14">{t('menu.openCatalogue')}</Link>}
      </div>
    );
  }
  const keyOf = (s) => s.name ?? '';
  const current = sections.find((s) => keyOf(s) === selKey) ?? sections[0];
  const label = (s) => s.name ?? t(`${k}.other`);
  const tabId = (s) => `menu-tab-${encodeURIComponent(keyOf(s)) || 'other'}`;
  const tile = tileId && current.items.some((i) => i.id === tileId) ? tileId : current.items[0].id;

  const onTabKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onEscape(); return; }
    const rtl = document.documentElement.dir === 'rtl';
    const i = sections.indexOf(current);
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key];
    let n = null;
    if (step) n = (i + step + sections.length) % sections.length;
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = sections.length - 1;
    if (n === null) return;
    e.preventDefault();
    setSelKey(keyOf(sections[n]));
    const el = tabs.current.querySelectorAll('[role="tab"]')[n];
    el.focus();
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  const onTileKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onEscape(); return; }
    const dir = { ArrowRight: 'right', ArrowLeft: 'left', ArrowDown: 'down', ArrowUp: 'up' }[e.key];
    if (!dir) return;
    const el = e.target.closest('.nx-tile');
    const next = el && nearestTile([...grid.current.querySelectorAll('.nx-tile')], el, dir);
    if (!next) return; // no tile that way: let the grid or page scroll
    e.preventDefault();
    setTileId(next.dataset.id);
    next.focus();
    next.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <section className="nx-menu" aria-labelledby="menu-h">
      <h2 id="menu-h" className="nx-visually-hidden">{t(`${k}.heading`)}</h2>
      <div className="nx-quick" role="tablist" aria-label={t(`${k}.sections`)} ref={tabs} onKeyDown={onTabKey}>
        {sections.map((s) => (
          <button
            key={keyOf(s)} type="button" role="tab" id={tabId(s)} className="nx-chip" title={label(s)}
            aria-selected={s === current} aria-controls="menu-panel" tabIndex={s === current ? 0 : -1}
            onClick={() => setSelKey(keyOf(s))}
          >
            <span className="nx-tab-label"><Sent>{label(s)}</Sent></span>
          </button>
        ))}
      </div>
      <div id="menu-panel" role="tabpanel" aria-labelledby={tabId(current)}>
        <div className="nx-menu-grid" role="toolbar" aria-label={t(`${k}.itemsIn`, { section: label(current) })} ref={grid} onKeyDown={onTileKey}>
          {current.items.map((it) => (
            <button
              key={it.id} type="button" className="nx-tile" data-id={it.id} tabIndex={it.id === tile ? 0 : -1} title={it.name}
              aria-label={t('sell.quickAdd', { name: it.name, price: formatFils(it.priceFils) })}
              onFocus={() => setTileId(it.id)}
              onClick={(e) => onAdd(it, e.detail === 0)}
            >
              <span className="nx-tile-name"><Sent>{it.name}</Sent></span>
              <Ltr className="nx-mono nx-latin nx-fs-13 nx-muted">{formatFils(it.priceFils)}</Ltr>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
