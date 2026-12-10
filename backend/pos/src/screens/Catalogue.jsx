// Catalogue (design §3.5): server search with a 250 ms pause, keyset "Load
// more", scanner Enter → exact barcode lookup.
import { useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { Link, navigate } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { hasArabicLetters, toLatinDigits } from '../lib/digits.js';
import { formatFils, formatInt, milliToUnits } from '../lib/money.js';
import { initialList, listReducer } from '../lib/paging.js';
import { ErrorCard, FormError, LoadingCard, Ltr, Sent, Spinner, errorText, isPlainEnter, rich } from '../ui.jsx';
import { PageHead } from './Shell.jsx';
import { ItemFormDialog, isLow } from './Item.jsx';

const PAGE = 50;

export function StockCell({ item }) {
  if (item.kind === 'menu_item') return <span className="nx-badge">{t('catalogue.menuMark')}</span>;
  if (item.kind === 'service') return <span className="nx-badge">{t('catalogue.serviceMark')}</span>;
  if (!item.trackStock) return <span className="nx-fs-13 nx-muted">{t('catalogue.notTracked')}</span>;
  const units = milliToUnits(item.stockMilli);
  return <Ltr className={`nx-mono nx-latin${units < 0 ? ' nx-danger' : ''}`}>{formatInt(units)}</Ltr>;
}

export function Catalogue({ session }) {
  const owner = session.staff.role === 'owner';
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [list, dispatch] = useReducer(listReducer, initialList);
  const [scanLine, setScanLine] = useState('');
  const [adding, setAdding] = useState(false);
  const reqRef = useRef(0);
  const ctrlRef = useRef(null);
  const prevArchived = useRef(archived);

  // A newer request cancels the older one, and the reducer drops any late reply.
  const load = (append) => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    const req = ++reqRef.current;
    dispatch({ type: 'start', req, append });
    const params = new URLSearchParams();
    const text = toLatinDigits(q).trim();
    if (text) params.set('q', text);
    if (archived) params.set('archived', '1');
    if (append) params.set('cursor', list.nextCursor);
    api(`/api/pos/items?${params}`, { signal: ctrl.signal }).then(
      (data) => dispatch({ type: 'done', req, data }),
      (error) => { if (error.name !== 'AbortError') dispatch({ type: 'fail', req, error }); },
    );
  };

  useEffect(() => {
    // The toggle and the first load go at once; typing waits for a pause.
    const now = reqRef.current === 0 || prevArchived.current !== archived;
    prevArchived.current = archived;
    const id = setTimeout(() => load(false), now ? 0 : 250);
    return () => clearTimeout(id);
  }, [q, archived]);
  useEffect(() => () => ctrlRef.current?.abort(), []);

  const onKeyDown = async (e) => {
    if (!isPlainEnter(e)) return;
    e.preventDefault();
    const input = e.currentTarget;
    const code = toLatinDigits(input.value).trim();
    setScanLine('');
    if (!code) return;
    input.select();
    if (hasArabicLetters(code)) return setScanLine(t('catalogue.arabicKeys'));
    if (/\s/.test(code)) return undefined;
    try {
      const { items } = await api(`/api/pos/items?barcode=${encodeURIComponent(code)}`);
      if (items[0]) return navigate(`/pos/items/${items[0].id}`);
    } catch (err) {
      if (err.status !== 400) return setScanLine('');
    }
    return setScanLine(rich('catalogue.noBarcode', { code: <Ltr className="nx-mono nx-latin">{code}</Ltr> }));
  };

  const { items, total, nextCursor, loading, error } = list;
  const firstLoad = loading && total === null && items.length === 0;
  let empty = null;
  if (!loading && !error && items.length === 0) {
    if (archived) empty = t('catalogue.emptyArchived');
    else if (q.trim()) empty = t('catalogue.noMatch', { q: q.trim() });
    else empty = t(owner ? 'catalogue.emptyOwner' : 'catalogue.emptyCashier');
  }

  return (
    <>
      <PageHead
        title={t('catalogue.title')} business={session.business}
        count={total === null ? null : t('catalogue.count', { n: total })}
        button={owner && <button type="button" className="nx-btn" onClick={() => setAdding(true)}><Icon name="plus" />{t('catalogue.add')}</button>}
      />
      <search className="nx-row nx-gap-12 nx-spread">
        <div className="nx-search">
          <Icon name="search" />
          <input
            className="nx-input" type="search" aria-label={t('catalogue.search')} placeholder={t('catalogue.search')} autoComplete="off"
            enterKeyHint="search" dir="auto" autoFocus value={q} spellCheck="false" autoCorrect="off"
            onChange={(e) => { setQ(e.target.value); setScanLine(''); }} onKeyDown={onKeyDown}
            aria-describedby="scan-line"
          />
        </div>
        <div className="nx-chips">
          <button type="button" className="nx-chip" aria-pressed={!archived} onClick={() => setArchived(false)}>{t('catalogue.active')}</button>
          <button type="button" className="nx-chip" aria-pressed={archived} onClick={() => setArchived(true)}>{t('catalogue.archived')}</button>
        </div>
      </search>
      <p id="scan-line" className="nx-fs-13" aria-live="polite">{scanLine}</p>
      {firstLoad && <LoadingCard />}
      {error && items.length === 0 && <ErrorCard error={error} onRetry={() => load(false)} />}
      {!firstLoad && !(error && items.length === 0) && (
        <div className="nx-card nx-card--flush" aria-busy={loading || undefined}>
          {empty ? <p className="nx-muted nx-pad-22"><Sent>{empty}</Sent></p> : (
            <table className="nx-table">
              <thead>
                <tr className="nx-label">
                  <th scope="col">{t('catalogue.colItem')}</th>
                  <th scope="col">{t('catalogue.colBarcode')}</th>
                  <th scope="col" className="nx-end">{t('catalogue.colPrice')}</th>
                  <th scope="col" className="nx-end">{t('catalogue.colStock')}</th>
                  <td aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="nx-row-link">
                    <td>
                      <Link to={`/pos/items/${item.id}`} className="nx-w600"><Sent>{item.name}</Sent></Link>
                      {!item.active && <> <span className="nx-badge">{t('catalogue.archived')}</span></>}
                      {isLow(item) && <> <span className="nx-badge nx-badge--low">{t('item.low')}</span></>}
                      {item.category && <p className="nx-fs-13 nx-muted"><Sent>{item.category}</Sent></p>}
                    </td>
                    <td className="nx-nowrap">
                      {item.barcode ? <Ltr className="nx-mono nx-latin nx-fs-13">{item.barcode}</Ltr> : <span className="nx-fs-13 nx-muted">{t('catalogue.none')}</span>}
                    </td>
                    <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatFils(item.priceFils)}</Ltr></td>
                    <td className="nx-end nx-nowrap">
                      <StockCell item={item} />
                      {item.serialTracked && <> <span className="nx-badge">{t('catalogue.serials')}</span></>}
                    </td>
                    <td className="nx-muted"><Icon name="chevron" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {error && items.length > 0 && <FormError text={errorText(error)} />}
      {items.length > 0 && (nextCursor || total > PAGE) && (
        <div className="nx-stack nx-gap-8 nx-center nx-items-center">
          {nextCursor && (
            <button
              type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-busy={loading || undefined}
              aria-disabled={loading || undefined} onClick={() => !loading && load(true)}
            >
              {loading && <Spinner small />}{t('catalogue.loadMore')}
            </button>
          )}
          <p className="nx-fs-13 nx-muted">
            {rich('catalogue.showing', {
              shown: <Ltr className="nx-mono nx-latin">{formatInt(items.length)}</Ltr>,
              total: <Ltr className="nx-mono nx-latin">{formatInt(total ?? items.length)}</Ltr>,
            })}
          </p>
        </div>
      )}
      {adding && (
        <ItemFormDialog
          business={session.business} onClose={() => setAdding(false)}
          onSaved={(item) => navigate(`/pos/items/${item.id}`)}
        />
      )}
    </>
  );
}
