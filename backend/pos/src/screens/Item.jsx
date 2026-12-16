// Item page and its dialogs (design §3.6, §3.7).
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { lang, t } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { OffPhoto, offCredit } from '../OffPhoto.jsx';
import { toLatinDigits } from '../lib/digits.js';
import { formatBp, formatFils, formatInt, formatSigned, milliToUnits, parseBp, parseFils } from '../lib/money.js';
import {
  CancelButton, Dialog, ErrorCard, Field, FormError, LoadingCard, Ltr, Sent, Spinner, SubmitButton, errorText, isPlainEnter, rich, useToast,
} from '../ui.jsx';

// "03 Dec 2026 14:05", 24-hour, Gregorian months with 0-9 in both languages.
export function formatDate(iso, withTime = true) {
  const parts = new Intl.DateTimeFormat(lang() === 'ar' ? 'ar-u-nu-latn-ca-gregory' : 'en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
  }).formatToParts(new Date(iso));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}${withTime ? ` ${p.hour}:${p.minute}` : ''}`;
}

// The big stock number counts from the old value to the new one (design §6).
function useCountUp(target) {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    from.current = target;
    if (start === target || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(target);
      return undefined;
    }
    const t0 = performance.now();
    let raf;
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 400);
      setShown(Math.round(start + (target - start) * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return shown;
}

// Whole numbers go as numbers; anything else goes as typed so the server's own text explains it.
const wholeOrRaw = (text) => {
  const s = toLatinDigits(text).trim().replace(/,/g, '');
  return /^\d{1,9}$/.test(s) ? Number(s) : s;
};

// The "Low stock" mark: an active, tracked item at or below its alert level.
export const isLow = (item) => item.trackStock && item.active && item.lowStockQty != null && item.stockMilli <= item.lowStockQty * 1000;

// The alert level field: '' is none (null), else a whole number 0..1,000,000, or NaN.
const parseLevel = (text) => {
  const s = toLatinDigits(text).trim().replace(/,/g, '');
  if (s === '') return null;
  return /^\d{1,7}$/.test(s) && Number(s) <= 1_000_000 ? Number(s) : NaN;
};

const DIGIT_CODE = /^[0-9]{8,14}$/;

// The no-stock kind a business type can add from the form's Type picker.
const NO_STOCK_KIND = { restaurant: 'menu_item', services: 'service' };

export function ItemFormDialog({ business, item, initial, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    name: item?.name ?? '',
    category: item?.category ?? '',
    price: item ? formatFils(item.priceFils).replace(/,/g, '') : '',
    own: item ? item.taxRateBp !== null : false,
    rate: item?.taxRateBp != null ? formatBp(item.taxRateBp) : '',
    barcode: item?.barcode ?? initial?.barcode ?? '',
    imageUrl: item?.imageUrl ?? null,
    favourite: item?.favourite ?? false,
    trackStock: item?.trackStock ?? true,
    serialTracked: item?.serialTracked ?? false,
    low: item?.lowStockQty != null ? String(item.lowStockQty) : '',
    // A scanned barcode is a packaged product, so Sell's "Add item" starts as a stock item.
    kind: (item?.kind ?? (!initial?.barcode && NO_STOCK_KIND[business.type])) || 'product',
  }));
  const menu = f.kind === 'menu_item';
  const service = f.kind === 'service';
  const noStock = menu || service;
  const noStockKind = NO_STOCK_KIND[business.type];
  const pickType = !item && !!noStockKind;
  const [lowTouched, setLowTouched] = useState(false);
  const [barcodeNote, setBarcodeNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const nextRef = useRef(null);
  const nameRef = useRef(null);
  const lookupRef = useRef(null);
  const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const locked = !!item && item.stockMilli !== 0;

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    lookupRef.current?.abort();
    const tracked = !noStock && (f.trackStock || f.serialTracked);
    const level = tracked ? parseLevel(f.low) : null;
    if (Number.isNaN(level)) return setLowTouched(true);
    const body = {
      name: f.name,
      category: f.category.trim() || null,
      priceFils: parseFils(f.price) ?? f.price,
      taxRateBp: f.own ? parseBp(f.rate) ?? f.rate : null,
      barcode: toLatinDigits(f.barcode).trim() || null,
      imageUrl: f.imageUrl,
      favourite: f.favourite,
    };
    if (pickType) body.kind = f.kind;
    if (!noStock) body.lowStockQty = level;
    if (!noStock && !locked) {
      body.serialTracked = f.serialTracked;
      body.trackStock = f.trackStock || f.serialTracked;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await api(item ? `/api/pos/items/${item.id}` : '/api/pos/items', { method: item ? 'PATCH' : 'POST', body });
      toast(t('common.saved'));
      onSaved(data.item);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
    return undefined;
  };

  // Open Food Facts fills an empty name and the photo, never the price. A miss, a timeout or an outage
  // only changes the help line. Closing, saving or editing the barcode drops a late reply.
  const lookup = async (code) => {
    lookupRef.current?.abort();
    const ctrl = new AbortController();
    lookupRef.current = ctrl;
    setBarcodeNote(t('lookup.busy'));
    let product = null;
    try {
      product = (await api(`/api/pos/product-lookup?barcode=${code}`, { signal: ctrl.signal })).product;
    } catch { /* a miss */ }
    if (ctrl.signal.aborted) return;
    setBarcodeNote(t(product ? 'lookup.found' : 'lookup.miss'));
    if (product) setF((o) => ({ ...o, name: o.name || product.name, imageUrl: o.imageUrl ?? product.imageUrl }));
  };
  useEffect(() => {
    const code = toLatinDigits(f.barcode).trim();
    if (!item && DIGIT_CODE.test(code)) lookup(code);
    return () => lookupRef.current?.abort();
  }, []);

  // A scanner's Enter in the barcode field keeps the value and moves on (and looks the code up when the name is empty).
  const barcodeKey = (e) => {
    if (!isPlainEnter(e)) return;
    e.preventDefault();
    const code = toLatinDigits(f.barcode).trim();
    setF((o) => ({ ...o, barcode: code }));
    if (!item && !f.name.trim() && DIGIT_CODE.test(code)) lookup(code);
    else setBarcodeNote(t('form.barcodeAdded'));
    nextRef.current?.focus();
  };

  const removePhoto = () => {
    setF((o) => ({ ...o, imageUrl: null }));
    nameRef.current?.focus();
  };

  return (
    <Dialog title={t(item ? 'form.editTitle' : 'form.addTitle')} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        {pickType && (
          <fieldset className="nx-stack nx-gap-6">
            <legend className="nx-field-label">{t('form.type')}</legend>
            <div className="nx-segment nx-w-440">
              {[noStockKind, 'product'].map((k) => (
                <label key={k}>
                  <input className="nx-visually-hidden" type="radio" name="kind" value={k} checked={f.kind === k} onChange={() => setF((o) => ({ ...o, kind: k }))} />
                  {t(k === 'menu_item' ? 'form.typeMenu' : k === 'service' ? 'form.typeService' : 'form.typeStock')}
                </label>
              ))}
            </div>
            <p className="nx-help" aria-live="polite">
              {t(menu ? 'form.typeMenuHelp' : service ? 'form.typeServiceHelp' : noStockKind === 'service' ? 'form.typeStockHelpServices' : 'form.typeStockHelp')}
            </p>
          </fieldset>
        )}
        <Field label={t('form.name')}>
          {(a) => <input {...a} className="nx-input" name="name" required maxLength={80} dir="auto" autoComplete="off" autoFocus ref={nameRef} value={f.name} onChange={set('name')} />}
        </Field>
        {f.imageUrl && (
          <OffPhoto url={f.imageUrl} code={toLatinDigits(f.barcode).trim()} credit={offCredit('lookup.credit')}>
            <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={removePhoto}>{t('lookup.removePhoto')}</button>
          </OffPhoto>
        )}
        <Field
          label={t(menu ? 'form.section' : service ? 'form.serviceGroup' : 'form.group')}
          help={t(menu ? 'form.sectionHelp' : service ? 'form.serviceGroupHelp' : 'form.groupHelp')} optional
        >
          {(a) => <input {...a} className="nx-input" name="category" maxLength={40} dir="auto" autoComplete="off" value={f.category} onChange={set('category')} />}
        </Field>
        <Field label={t('form.price')} help={t('form.priceHelp')}>
          {(a) => (
            <div className="nx-affix" dir="ltr">
              <input {...a} className="nx-input nx-mono nx-latin" name="price" required inputMode="decimal" dir="ltr" autoComplete="off" value={f.price} onChange={set('price')} />
              <span className="nx-affix-end nx-fs-13">{t('form.jd')}</span>
            </div>
          )}
        </Field>
        <fieldset className="nx-stack nx-gap-6">
          <legend className="nx-field-label">{t('form.tax')}</legend>
          <label className="nx-check-row">
            <input type="radio" name="tax" checked={!f.own} onChange={() => setF((o) => ({ ...o, own: false }))} />
            <span>{rich('form.taxDefault', { rate: <Ltr>{formatBp(business.taxRateBp)}%</Ltr> })}</span>
          </label>
          <label className="nx-check-row">
            <input type="radio" name="tax" checked={f.own} onChange={() => setF((o) => ({ ...o, own: true }))} />
            {t('form.taxOwn')}
          </label>
          {f.own && (
            <Field label={t('form.taxRate')}>
              {(a) => (
                <div className="nx-affix" dir="ltr">
                  <input {...a} className="nx-input nx-mono nx-latin" name="rate" required inputMode="decimal" dir="ltr" autoComplete="off" value={f.rate} onChange={set('rate')} />
                  <span className="nx-affix-end">%</span>
                </div>
              )}
            </Field>
          )}
        </fieldset>
        <Field label={t('form.barcode')} help={barcodeNote || t('form.barcodeHelp')} helpLive optional>
          {(a) => (
            <input
              {...a} className="nx-input nx-mono nx-latin" name="barcode" maxLength={64} dir="ltr" autoComplete="off" spellCheck="false"
              autoCorrect="off" value={f.barcode} onChange={(e) => { lookupRef.current?.abort(); setBarcodeNote(''); set('barcode')(e); }} onKeyDown={barcodeKey}
            />
          )}
        </Field>
        <div className="nx-stack">
          <label className="nx-check-row">
            <input type="checkbox" name="favourite" checked={f.favourite} onChange={set('favourite')} />
            <Icon name="star" size={18} />{t('item.favourite')}
          </label>
        </div>
        {!noStock && <div className="nx-stack">
          <label className="nx-check-row">
            <input ref={nextRef} type="checkbox" name="trackStock" disabled={locked} checked={f.trackStock || f.serialTracked} onChange={set('trackStock')} />
            {t('form.trackStock')}
          </label>
          <label className="nx-check-row">
            <input type="checkbox" name="serialTracked" disabled={locked} checked={f.serialTracked} onChange={set('serialTracked')} />
            {t('form.serialTracked')}
          </label>
          {locked && <p className="nx-help">{t('form.trackLocked')}</p>}
        </div>}
        {!noStock && (f.trackStock || f.serialTracked) && (
          <Field label={t('form.lowStock')} help={t('form.lowStockHelp')} error={lowTouched && Number.isNaN(parseLevel(f.low)) ? t('form.lowStockBad') : null} optional>
            {(a) => (
              <input
                {...a} className="nx-input nx-mono nx-latin" name="lowStock" inputMode="numeric" dir="ltr" autoComplete="off"
                value={f.low} onChange={set('low')} onBlur={() => setLowTouched(true)}
              />
            )}
          </Field>
        )}
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <CancelButton />
          <SubmitButton busy={busy}>{t(item ? 'form.save' : 'form.add')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

const STOCK_MODES = {
  in: { title: 'stock.inTitle', submit: 'stock.inSubmit' },
  count: { title: 'stock.countTitle', submit: 'stock.countSubmit' },
  add: { title: 'stock.addTitle', submit: 'item.addSerials' },
  remove: { title: 'stock.removeTitle', submit: 'item.removeSerials' },
};

function StockDialog({ mode, item, onClose, onDone }) {
  const toast = useToast();
  const [qty, setQty] = useState('');
  const [serialText, setSerialText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [badSerials, setBadSerials] = useState([]);
  const serialMode = mode === 'add' || mode === 'remove';
  const serials = serialText.split('\n').map((s) => toLatinDigits(s).trim()).filter(Boolean);
  const before = milliToUnits(item.stockMilli);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBadSerials([]);
    if (serialMode) {
      const dupe = serials.find((s, i) => serials.indexOf(s) !== i);
      if (dupe) return setError(rich('stock.dupe', { s: <Ltr className="nx-mono nx-latin">{dupe}</Ltr> }));
    }
    const body = {
      in: { kind: 'restock', qty: wholeOrRaw(qty) },
      count: { kind: 'adjustment', countedQty: wholeOrRaw(qty) },
      add: { kind: 'restock', serials },
      remove: { kind: 'adjustment', removeSerials: serials },
    }[mode];
    if (note.trim()) body.note = note;
    setBusy(true);
    try {
      const { item: updated } = await api(`/api/pos/items/${item.id}/stock`, { method: 'POST', body });
      const after = milliToUnits(updated.stockMilli);
      const s = <Ltr>{formatInt(after)}</Ltr>;
      if (mode === 'in') toast(rich('stock.inToast', { n: <Ltr>{formatInt(body.qty)}</Ltr>, s }));
      else if (mode === 'count' && after === before) toast(rich('stock.countSame', { n: <Ltr>{formatInt(after)}</Ltr> }));
      else if (mode === 'count') toast(rich('stock.countToast', { n: <Ltr>{formatInt(after)}</Ltr>, d: <Ltr>{formatSigned(after - before)}</Ltr> }));
      else toast(rich(mode === 'add' ? 'stock.addToast' : 'stock.removeToast', { n: serials.length, s }));
      onDone(updated);
    } catch (err) {
      setError(errorText(err));
      setBadSerials(err.body?.serials ?? []);
      setBusy(false);
    }
    return undefined;
  };

  // In the quantity field Enter submits (a person typed it); in the serial list it's a newline.
  return (
    <Dialog title={t(STOCK_MODES[mode].title, { name: item.name })} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        {mode === 'count' && <p className="nx-help">{rich('stock.now', { n: <Ltr className="nx-mono nx-latin">{formatInt(before)}</Ltr> })}</p>}
        {!serialMode && (
          <Field label={t(mode === 'in' ? 'stock.qty' : 'stock.counted')} help={mode === 'in' ? t('stock.qtyHelp') : undefined}>
            {(a) => <input {...a} className="nx-input nx-mono nx-latin" name="qty" required inputMode="numeric" dir="ltr" autoComplete="off" autoFocus value={qty} onChange={(e) => setQty(e.target.value)} />}
          </Field>
        )}
        {serialMode && (
          <Field label={t('stock.serials')} help={t('stock.serialsHelp')}>
            {(a) => (
              <>
                <textarea
                  {...a} className="nx-input nx-mono nx-latin" name="serials" required rows={8} dir="ltr" autoComplete="off" spellCheck="false"
                  autoCorrect="off" autoFocus value={serialText} onChange={(e) => setSerialText(e.target.value)}
                />
                <p className="nx-help">{t('stock.serialCount', { n: serials.length })}</p>
              </>
            )}
          </Field>
        )}
        <Field label={t('stock.note')} optional>
          {(a) => <input {...a} className="nx-input" name="note" maxLength={200} dir="auto" autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {error && (
          <div className="nx-stack nx-gap-8" role="alert">
            <p className="nx-error"><Icon name="alert" size={18} /><span>{typeof error === 'string' ? <Sent>{error}</Sent> : error}</span></p>
            {badSerials.length > 0 && <p className="nx-tokens">{badSerials.map((s) => <Ltr key={s} className="nx-mono nx-latin nx-fs-13">{s}</Ltr>)}</p>}
          </div>
        )}
        <div className="nx-dialog-foot">
          <CancelButton />
          <SubmitButton busy={busy}>{t(STOCK_MODES[mode].submit)}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

const MAX_RECIPE = 30;
// A whole amount from 1 to 100,000, or NaN.
const parseAmount = (text) => {
  const s = toLatinDigits(text).trim().replace(/,/g, '');
  return /^\d{1,6}$/.test(s) && Number(s) >= 1 && Number(s) <= 100_000 ? Number(s) : NaN;
};
// An ingredient that a recipe can't take as a new or changed line (D-Q1: an unchanged one is kept).
const unusable = (r) => !r.active || !r.trackStock || r.serialTracked;

function RecipeDialog({ item, recipe, onClose, onSaved }) {
  const toast = useToast();
  const [rows, setRows] = useState(() => recipe.map((r) => ({ ...r, text: String(r.qty), orig: r.qty })));
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [found, setFound] = useState({ state: 'idle', items: [] });
  const [touched, setTouched] = useState(false);
  const [serverBad, setServerBad] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [fixLines, setFixLines] = useState(false); // the "fix the lines" message: shown only while a line is still wrong
  const [focusId, setFocusId] = useState(null);
  const inputs = useRef({});
  const searchRef = useRef(null);
  const full = rows.length >= MAX_RECIPE;
  const searching = debounced !== '' && debounced === query.trim();

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(id);
  }, [query]);
  const search = async (text) => {
    setFound({ state: 'loading', items: [] });
    try {
      const d = await api(`/api/pos/items?kind=product&limit=20&q=${encodeURIComponent(text)}`);
      setFound({ state: 'ready', items: d.items });
    } catch {
      setFound({ state: 'failed', items: [] });
    }
  };
  useEffect(() => { if (debounced) search(debounced); }, [debounced]);
  useEffect(() => {
    if (!focusId) return;
    const el = inputs.current[focusId];
    if (el) { el.focus(); el.select(); }
    setFocusId(null);
  }, [focusId]);

  const badLine = (r) => (unusable(r) && (r.orig == null || parseAmount(r.text) !== r.orig)) || serverBad.includes(r.itemId);
  const bad = (r) => Number.isNaN(parseAmount(r.text)) || badLine(r);
  const add = (it) => {
    setRows((o) => [...o, {
      itemId: it.id, name: it.name, qty: 1, text: '1', orig: null, active: it.active, trackStock: it.trackStock,
      serialTracked: it.serialTracked, stockQty: milliToUnits(it.stockMilli),
    }]);
    setQuery('');
    setDebounced('');
    setFocusId(it.id);
  };
  const remove = (i) => {
    const prev = rows[i - 1]?.itemId;
    setRows((o) => o.filter((_, k) => k !== i));
    if (prev) setFocusId(prev); else searchRef.current?.focus();
  };
  const reason = (it) => {
    if (rows.some((r) => r.itemId === it.id)) return 'recipe.alreadyAdded';
    if (!it.trackStock) return 'catalogue.notTracked';
    if (it.serialTracked) return 'recipe.noSerials';
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setTouched(true);
    setError(null);
    setFixLines(false);
    const first = rows.find((r) => bad(r));
    if (first) {
      if (rows.some(badLine)) setFixLines(true);
      inputs.current[first.itemId]?.focus();
      return;
    }
    setBusy(true);
    try {
      await api(`/api/pos/items/${item.id}/recipe`, { method: 'PUT', body: { lines: rows.map((r) => ({ itemId: r.itemId, qty: parseAmount(r.text) })) } });
      toast(t(rows.length ? 'recipe.savedToast' : 'recipe.clearedToast'));
      onSaved();
    } catch (err) {
      const ids = err.body?.code === 'bad_ingredient' ? err.body.itemIds ?? [] : [];
      setServerBad(ids);
      setFixLines(ids.length > 0);
      setError(ids.length ? null : errorText(err));
      setBusy(false);
      if (ids.length) setFocusId(ids[0]);
    }
  };

  return (
    <Dialog title={t('recipe.dialogTitle', { name: item.name })} onClose={onClose} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit} noValidate>
        <Field label={t('recipe.searchLabel')} help={full ? t('recipe.full') : undefined}>
          {(a) => (
            <div className="nx-search">
              <Icon name="search" />
              <input
                {...a} ref={searchRef} className="nx-input" type="search" placeholder={t('recipe.search')} dir="auto" autoComplete="off"
                data-autofocus disabled={full} value={query} onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          )}
        </Field>
        <p className="nx-label nx-muted" aria-live="polite">
          {searching ? t('recipe.resultsHead', { q: debounced }) : t('recipe.listHead', { n: rows.length })}
        </p>
        <div className="nx-refund-lines" role="region" tabIndex={0} aria-label={searching ? t('recipe.resultsHead', { q: debounced }) : t('recipe.listHead', { n: rows.length })}>
          {searching && found.state === 'loading' && <p className="nx-pad-22"><Spinner small /></p>}
          {searching && found.state === 'failed' && (
            <p className="nx-pad-22 nx-error"><Icon name="alert" size={18} />{t('error.network')} <button type="button" className="nx-text-btn" onClick={() => search(debounced)}>{t('msg.retry')}</button></p>
          )}
          {searching && found.state === 'ready' && found.items.length === 0 && <p className="nx-muted nx-pad-22">{t('catalogue.noMatch', { q: debounced })}</p>}
          {searching && found.state === 'ready' && found.items.map((it) => {
            const why = reason(it);
            return (
              <div key={it.id} className="nx-refund-line">
                <div className="nx-stack nx-gap-6">
                  <span className="nx-w600"><Sent>{it.name}</Sent></span>
                  <span id={`res-${it.id}`} className="nx-mono nx-fs-13 nx-muted">{why ? t(why) : t('recipe.stockLine', { n: formatInt(milliToUnits(it.stockMilli)) })}</span>
                </div>
                <button
                  type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-disabled={Boolean(why || full) || undefined}
                  aria-describedby={`res-${it.id}`} onClick={() => !why && !full && add(it)}
                >
                  {t('recipe.addBtn')}
                </button>
              </div>
            );
          })}
          {!searching && rows.length === 0 && <p className="nx-muted nx-pad-22">{t('recipe.listEmpty')}</p>}
          {!searching && rows.map((r, i) => {
            const invalid = (touched || serverBad.length > 0) && bad(r);
            const errId = `recipe-err-${r.itemId}`;
            return (
              <div key={r.itemId} className="nx-refund-line">
                <div className="nx-stack nx-gap-6">
                  <span className="nx-w600">
                    <Sent>{r.name}</Sent>
                    {!r.active && <> <span className="nx-badge">{t('catalogue.archived')}</span></>}
                    {r.active && !r.trackStock && <> <span className="nx-badge">{t('catalogue.notTracked')}</span></>}
                    {r.serialTracked && <> <span className="nx-badge">{t('recipe.noSerials')}</span></>}
                  </span>
                  <span className="nx-mono nx-fs-13 nx-muted"><Ltr>{t('recipe.stockLine', { n: formatInt(r.stockQty) })}</Ltr></span>
                  {invalid && <p id={errId} className="nx-error"><Icon name="alert" size={18} />{t(Number.isNaN(parseAmount(r.text)) ? 'recipe.amountBad' : 'recipe.badLine')}</p>}
                </div>
                <div className="nx-row nx-gap-6 nx-no-wrap">
                  <input
                    ref={(el) => { inputs.current[r.itemId] = el; }} className="nx-input nx-qty nx-mono nx-latin" inputMode="numeric" dir="ltr"
                    autoComplete="off" aria-label={t('recipe.amount', { name: r.name })} aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errId : undefined} value={r.text}
                    onChange={(e) => { setServerBad([]); setRows((o) => o.map((x) => (x.itemId === r.itemId ? { ...x, text: e.target.value } : x))); }}
                  />
                  <button type="button" className="nx-icon-btn" aria-label={t('recipe.remove', { name: r.name })} title={t('recipe.remove', { name: r.name })} onClick={() => remove(i)}>
                    <Icon name="close" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        <FormError text={fixLines ? (rows.some(badLine) ? t('recipe.fixLines') : null) : error} />
        <div className="nx-dialog-foot">
          <CancelButton disabled={busy} />
          <SubmitButton busy={busy}>{t('recipe.save')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

function RecipeCard({ recipe, owner }) {
  const archived = recipe.some((r) => !r.active);
  const untracked = recipe.some((r) => !r.trackStock);
  const serial = recipe.some((r) => r.serialTracked);
  return (
    <section className="nx-card nx-card--flush" role="region" tabIndex={0} aria-labelledby="recipe-h">
      <div className="nx-row nx-spread nx-pad-22">
        <h2 id="recipe-h" className="nx-label nx-muted">{t('recipe.title')}</h2>
        <span className="nx-mono nx-fs-13 nx-muted">{t('recipe.count', { n: recipe.length })}</span>
      </div>
      {recipe.length === 0 && (
        <div className="nx-pad-22 nx-stack nx-gap-6">
          <p className="nx-display nx-fs-18">{t('recipe.emptyTitle')}</p>
          <p className="nx-fs-13 nx-muted">{t(owner ? 'recipe.emptyOwner' : 'recipe.emptyCashier')}</p>
        </div>
      )}
      {recipe.length > 0 && (
        <table className="nx-table">
          <thead>
            <tr className="nx-label">
              <th scope="col">{t('recipe.colIngredient')}</th>
              <th scope="col" className="nx-end">{t('recipe.colPer')}</th>
              <th scope="col" className="nx-end">{t('item.inStock')}</th>
              <td aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {recipe.map((r) => (
              <tr key={r.itemId} className="nx-row-link">
                <td>
                  <Link to={`/pos/items/${r.itemId}`} className="nx-w600 nx-clip" title={r.name}><Sent>{r.name}</Sent></Link>
                  {!r.active && <> <span className="nx-badge">{t('catalogue.archived')}</span></>}
                  {!r.trackStock && <> <span className="nx-badge">{t('catalogue.notTracked')}</span></>}
                  {r.serialTracked && <> <span className="nx-badge">{t('recipe.serialBadge')}</span></>}
                </td>
                <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatInt(r.qty)}</Ltr></td>
                <td className="nx-end nx-nowrap">
                  {r.trackStock
                    ? <Ltr className={`nx-mono nx-latin${r.stockQty < 0 ? ' nx-danger' : ''}`}>{formatInt(r.stockQty)}</Ltr>
                    : <span className="nx-fs-13 nx-muted">{t('catalogue.notTracked')}</span>}
                </td>
                <td className="nx-muted"><Icon name="chevron" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archived && <p className="nx-fs-13 nx-muted nx-pad-22">{t('recipe.noteArchived')}</p>}
      {untracked && <p className="nx-fs-13 nx-muted nx-pad-22">{t('recipe.noteUntracked')}</p>}
      {serial && <p className="nx-fs-13 nx-muted nx-pad-22">{t('recipe.noteSerial')}</p>}
    </section>
  );
}

function changeLabel(m) {
  if (m.kind === 'restock') return t('item.kindRestock');
  if (m.kind === 'adjustment') return t(m.serial ? 'item.kindRemoved' : 'item.kindCount');
  return t({ sale: 'item.kindSale', refund: 'item.kindRefund', recipe_use: 'item.kindRecipe' }[m.kind] ?? 'item.kindCount');
}

export function Item({ id, session }) {
  const owner = session.staff.role === 'owner';
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null);

  const load = async () => {
    setError(null);
    try {
      const { item } = await api(`/api/pos/items/${id}`);
      const isMenu = item.kind === 'menu_item';
      const [{ movements }, serials, recipe] = await Promise.all([
        item.kind !== 'product' ? { movements: [] } : api(`/api/pos/items/${id}/movements`),
        item.serialTracked ? api(`/api/pos/items/${id}/serials`) : null,
        isMenu ? api(`/api/pos/items/${id}/recipe`).then((d) => d.recipe) : null,
      ]);
      setData({ item, movements, serials, recipe });
    } catch (err) {
      setError(err);
    }
  };
  useEffect(() => { load(); }, [id]);

  const item = data?.item;
  const units = item ? milliToUnits(item.stockMilli) : 0;
  const shown = useCountUp(units);
  useEffect(() => {
    if (item) document.title = `${item.name} · ${session.business.name} · ${t('app.title')}`;
  });

  const back = <Link to="/pos" className="nx-link nx-fs-14"><Icon name="back" />{t('nav.catalogue')}</Link>;
  if (error) return <>{back}<ErrorCard error={error} onRetry={load} /></>;
  if (!data) return <>{back}<LoadingCard /></>;

  const archive = async () => {
    try {
      const { item: updated } = await api(`/api/pos/items/${id}`, { method: 'PATCH', body: { active: !item.active } });
      toast(t(updated.active ? 'item.restoredToast' : 'item.archivedToast'));
      setData({ ...data, item: updated });
    } catch (err) {
      toast(errorText(err), false);
    }
  };
  const afterStock = () => {
    setDialog(null);
    load();
  };

  const serial = item.serialTracked;
  const isMenu = item.kind === 'menu_item';
  const isService = item.kind === 'service';
  const taxRate = item.taxRateBp ?? session.business.taxRateBp;

  return (
    <>
      <div className="nx-stack nx-gap-12">
        {back}
        <div className="nx-stack nx-gap-6">
          <h1 className="nx-display nx-fs-36">
            <Sent>{item.name}</Sent>
            {isMenu && <> <span className="nx-badge">{t('catalogue.menuMark')}</span></>}
            {isService && <> <span className="nx-badge">{t('catalogue.serviceMark')}</span></>}
            {serial && <> <span className="nx-badge">{t('catalogue.serials')}</span></>}
            {!item.active && <> <span className="nx-badge">{t('catalogue.archived')}</span></>}
          </h1>
          {item.category && <p className="nx-muted"><Sent>{item.category}</Sent></p>}
        </div>
      </div>
      {owner && (
        <div className="nx-row nx-gap-12">
          {isMenu && <button type="button" className="nx-btn" onClick={() => setDialog('recipe')}>{t(data.recipe.length ? 'recipe.edit' : 'recipe.add')}</button>}
          {item.trackStock && !serial && <>
            <button type="button" className="nx-btn" onClick={() => setDialog('in')}>{t('item.stockIn')}</button>
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => setDialog('count')}>{t('item.count')}</button>
          </>}
          {serial && <>
            <button type="button" className="nx-btn" onClick={() => setDialog('add')}>{t('item.addSerials')}</button>
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => setDialog('remove')}>{t('item.removeSerials')}</button>
          </>}
          <button type="button" className={`nx-btn${isService ? '' : ' nx-btn--outline'}`} onClick={() => setDialog('edit')}>{t('item.edit')}</button>
          <button type="button" className="nx-btn nx-btn--outline" onClick={archive}>{t(item.active ? 'item.archive' : 'item.restore')}</button>
        </div>
      )}
      <div className="nx-two">
        <section className="nx-card nx-stack nx-gap-12" aria-labelledby="details-h">
          <h2 id="details-h" className="nx-display nx-fs-18">{t('item.details')}</h2>
          {item.imageUrl && <OffPhoto url={item.imageUrl} code={item.barcode} credit={offCredit('item.photoCredit')} />}
          <dl className="nx-dl">
            <div><dt>{t('item.price')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(item.priceFils)}</Ltr></dd></div>
            <div>
              <dt>{t('item.tax')}</dt>
              <dd>{rich(item.taxRateBp === null ? 'item.taxDefault' : 'item.taxOwn', { rate: <Ltr>{formatBp(taxRate)}%</Ltr> })}</dd>
            </div>
            <div>
              <dt>{t('item.barcode')}</dt>
              <dd>{item.barcode ? <Ltr className="nx-mono nx-latin">{item.barcode}</Ltr> : <span className="nx-muted">{t('catalogue.none')}</span>}</dd>
            </div>
            {(isMenu || isService || ['restaurant', 'services'].includes(session.business.type)) && (
              <div><dt>{t('item.type')}</dt><dd>{t(isMenu ? 'form.typeMenu' : isService ? 'form.typeService' : 'form.typeStock')}</dd></div>
            )}
            <div>
              <dt>{t('item.stock')}</dt>
              <dd>{t(isMenu ? 'item.usesRecipe' : isService ? 'item.noStockService' : serial ? 'item.trackedSerial' : item.trackStock ? 'item.tracked' : 'catalogue.notTracked')}</dd>
            </div>
            {owner && item.trackStock && (
              <div>
                <dt>{t('item.lowStock')}</dt>
                <dd>{item.lowStockQty == null ? <span className="nx-muted">{t('item.lowStockOff')}</span> : <Ltr className="nx-mono nx-latin">{formatInt(item.lowStockQty)}</Ltr>}</dd>
              </div>
            )}
          </dl>
        </section>
        {isService ? null : isMenu ? <RecipeCard recipe={data.recipe} owner={owner} /> : <section className="nx-card nx-stack nx-gap-12" aria-labelledby="stock-h">
          <div className="nx-row nx-spread nx-gap-12">
            <h2 id="stock-h" className="nx-label nx-muted">{t('item.inStock')}</h2>
            {isLow(item) && <span className="nx-badge nx-badge--low">{t('item.low')}</span>}
          </div>
          {!item.trackStock ? <p className="nx-display nx-fs-22 nx-muted">{t('catalogue.notTracked')}</p> : (
            <>
              <p className={`nx-big nx-latin${units < 0 ? ' nx-danger' : ''}`}><Ltr>{formatInt(shown)}</Ltr></p>
              {serial && (
                <>
                  <hr className="nx-rule" />
                  {data.serials.total === 0 ? <p className="nx-muted nx-fs-13">{t('item.noSerials')}</p> : (
                    <>
                      <p className="nx-tokens">{data.serials.serials.map((s) => <Ltr key={s} className="nx-mono nx-latin nx-fs-13">{s}</Ltr>)}</p>
                      {data.serials.total > data.serials.serials.length && (
                        <p className="nx-fs-13 nx-muted">
                          {rich('catalogue.showing', {
                            shown: <Ltr className="nx-mono nx-latin">{formatInt(data.serials.serials.length)}</Ltr>,
                            total: <Ltr className="nx-mono nx-latin">{formatInt(data.serials.total)}</Ltr>,
                          })}
                        </p>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </section>}
      </div>
      {!isMenu && !isService && <section className="nx-card nx-stack nx-gap-12" aria-labelledby="history-h">
        <h2 id="history-h" className="nx-label nx-muted">{t('item.history')}</h2>
        <hr className="nx-rule" />
        {data.movements.length === 0 ? <p className="nx-muted">{t('item.historyEmpty')}</p> : (
          <div className="nx-card--flush">
            <table className="nx-table">
              <thead>
                <tr className="nx-label">
                  <th scope="col">{t('item.colDate')}</th>
                  <th scope="col">{t('item.colChange')}</th>
                  <th scope="col" className="nx-end">{t('item.colQty')}</th>
                  <th scope="col">{t('item.colSerial')}</th>
                  <th scope="col">{t('item.colBy')}</th>
                  <th scope="col">{t('item.colNote')}</th>
                </tr>
              </thead>
              <tbody>
                {data.movements.map((m, i) => (
                  <tr key={i}>
                    <td className="nx-nowrap"><span className="nx-mono nx-fs-13">{formatDate(m.createdAt)}</span></td>
                    <td className="nx-fs-14">{changeLabel(m)}</td>
                    <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatSigned(milliToUnits(m.qtyMilli))}</Ltr></td>
                    <td className="nx-nowrap">{m.serial && <Ltr className="nx-mono nx-latin nx-fs-13">{m.serial}</Ltr>}</td>
                    <td className="nx-fs-13"><Sent>{m.staffName}</Sent></td>
                    <td className="nx-fs-13 nx-muted">{m.note && <Sent>{m.note}</Sent>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>}
      {dialog === 'recipe' && <RecipeDialog item={item} recipe={data.recipe} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); load(); }} />}
      {dialog === 'edit' && (
        <ItemFormDialog
          business={session.business} item={item} onClose={() => setDialog(null)}
          onSaved={(updated) => { setDialog(null); setData({ ...data, item: updated }); if (updated.serialTracked !== item.serialTracked) load(); }}
        />
      )}
      {dialog && dialog !== 'edit' && dialog !== 'recipe' && <StockDialog mode={dialog} item={item} onClose={() => setDialog(null)} onDone={afterStock} />}
    </>
  );
}
