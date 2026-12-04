// Item page and its dialogs (design §3.6, §3.7).
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { lang, t } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { toLatinDigits } from '../lib/digits.js';
import { formatBp, formatFils, formatInt, formatSigned, milliToUnits, parseBp, parseFils } from '../lib/money.js';
import {
  CancelButton, Dialog, ErrorCard, Field, FormError, LoadingCard, Ltr, Sent, SubmitButton, errorText, isPlainEnter, rich, useToast,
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

export function ItemFormDialog({ business, item, initial, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    name: item?.name ?? '',
    category: item?.category ?? '',
    price: item ? formatFils(item.priceFils).replace(/,/g, '') : '',
    own: item ? item.taxRateBp !== null : false,
    rate: item?.taxRateBp != null ? formatBp(item.taxRateBp) : '',
    barcode: item?.barcode ?? initial?.barcode ?? '',
    trackStock: item?.trackStock ?? true,
    serialTracked: item?.serialTracked ?? false,
    low: item?.lowStockQty != null ? String(item.lowStockQty) : '',
  }));
  const [lowTouched, setLowTouched] = useState(false);
  const [barcodeNote, setBarcodeNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const nextRef = useRef(null);
  const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const locked = !!item && item.stockMilli !== 0;

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const tracked = f.trackStock || f.serialTracked;
    const level = tracked ? parseLevel(f.low) : null;
    if (Number.isNaN(level)) return setLowTouched(true);
    const body = {
      name: f.name,
      category: f.category.trim() || null,
      priceFils: parseFils(f.price) ?? f.price,
      taxRateBp: f.own ? parseBp(f.rate) ?? f.rate : null,
      barcode: toLatinDigits(f.barcode).trim() || null,
      lowStockQty: level,
    };
    if (!locked) {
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

  // A scanner's Enter in the barcode field keeps the value and moves on.
  const barcodeKey = (e) => {
    if (!isPlainEnter(e)) return;
    e.preventDefault();
    setF((o) => ({ ...o, barcode: toLatinDigits(o.barcode).trim() }));
    setBarcodeNote(t('form.barcodeAdded'));
    nextRef.current?.focus();
  };

  return (
    <Dialog title={t(item ? 'form.editTitle' : 'form.addTitle')} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <Field label={t('form.name')}>
          {(a) => <input {...a} className="nx-input" name="name" required maxLength={80} dir="auto" autoComplete="off" autoFocus value={f.name} onChange={set('name')} />}
        </Field>
        <Field label={t('form.group')} help={t('form.groupHelp')} optional>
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
              autoCorrect="off" value={f.barcode} onChange={(e) => { setBarcodeNote(''); set('barcode')(e); }} onKeyDown={barcodeKey}
            />
          )}
        </Field>
        <div className="nx-stack">
          <label className="nx-check-row">
            <input ref={nextRef} type="checkbox" name="trackStock" disabled={locked} checked={f.trackStock || f.serialTracked} onChange={set('trackStock')} />
            {t('form.trackStock')}
          </label>
          <label className="nx-check-row">
            <input type="checkbox" name="serialTracked" disabled={locked} checked={f.serialTracked} onChange={set('serialTracked')} />
            {t('form.serialTracked')}
          </label>
          {locked && <p className="nx-help">{t('form.trackLocked')}</p>}
        </div>
        {(f.trackStock || f.serialTracked) && (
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

function changeLabel(m) {
  if (m.kind === 'restock') return t('item.kindRestock');
  if (m.kind === 'adjustment') return t(m.serial ? 'item.kindRemoved' : 'item.kindCount');
  return m.kind;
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
      const [{ movements }, serials] = await Promise.all([
        api(`/api/pos/items/${id}/movements`),
        item.serialTracked ? api(`/api/pos/items/${id}/serials`) : null,
      ]);
      setData({ item, movements, serials });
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
  const taxRate = item.taxRateBp ?? session.business.taxRateBp;

  return (
    <>
      <div className="nx-stack nx-gap-12">
        {back}
        <div className="nx-stack nx-gap-6">
          <h1 className="nx-display nx-fs-36">
            <Sent>{item.name}</Sent>
            {serial && <> <span className="nx-badge">{t('catalogue.serials')}</span></>}
            {!item.active && <> <span className="nx-badge">{t('catalogue.archived')}</span></>}
          </h1>
          {item.category && <p className="nx-muted"><Sent>{item.category}</Sent></p>}
        </div>
      </div>
      {owner && (
        <div className="nx-row nx-gap-12">
          {item.trackStock && !serial && <>
            <button type="button" className="nx-btn" onClick={() => setDialog('in')}>{t('item.stockIn')}</button>
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => setDialog('count')}>{t('item.count')}</button>
          </>}
          {serial && <>
            <button type="button" className="nx-btn" onClick={() => setDialog('add')}>{t('item.addSerials')}</button>
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => setDialog('remove')}>{t('item.removeSerials')}</button>
          </>}
          <button type="button" className="nx-btn nx-btn--outline" onClick={() => setDialog('edit')}>{t('item.edit')}</button>
          <button type="button" className="nx-btn nx-btn--outline" onClick={archive}>{t(item.active ? 'item.archive' : 'item.restore')}</button>
        </div>
      )}
      <div className="nx-two">
        <section className="nx-card nx-stack nx-gap-12" aria-labelledby="details-h">
          <h2 id="details-h" className="nx-display nx-fs-18">{t('item.details')}</h2>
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
            <div>
              <dt>{t('item.stock')}</dt>
              <dd>{t(serial ? 'item.trackedSerial' : item.trackStock ? 'item.tracked' : 'catalogue.notTracked')}</dd>
            </div>
            {owner && item.trackStock && (
              <div>
                <dt>{t('item.lowStock')}</dt>
                <dd>{item.lowStockQty == null ? <span className="nx-muted">{t('item.lowStockOff')}</span> : <Ltr className="nx-mono nx-latin">{formatInt(item.lowStockQty)}</Ltr>}</dd>
              </div>
            )}
          </dl>
        </section>
        <section className="nx-card nx-stack nx-gap-12" aria-labelledby="stock-h">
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
        </section>
      </div>
      <section className="nx-card nx-stack nx-gap-12" aria-labelledby="history-h">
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
      </section>
      {dialog === 'edit' && (
        <ItemFormDialog
          business={session.business} item={item} onClose={() => setDialog(null)}
          onSaved={(updated) => { setDialog(null); setData({ ...data, item: updated }); if (updated.serialTracked !== item.serialTracked) load(); }}
        />
      )}
      {dialog && dialog !== 'edit' && <StockDialog mode={dialog} item={item} onClose={() => setDialog(null)} onDone={afterStock} />}
    </>
  );
}
