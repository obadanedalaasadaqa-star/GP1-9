// Sell (design §2): scan, bill, pay. One scan function, `submitCode`, serves the
// gun, the camera and Enter in the box; scans queue and are handled in order.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, read, store } from '../api.js';
import { t } from '../i18n/index.js';
import { Icon } from '../icons.jsx';
import {
  afterSale, billDiscountField, billKey, billReducer, hasSerial, heldKey, liveLines, MAX_HELD, MAX_LINES, newBill, restoreBill, restoreHeld, serializeBill,
  serializeHeld, stockLeft, toRequestLines,
} from '../lib/bill.js';
import { startCamera } from '../lib/camera.js';
import { toLatinDigits } from '../lib/digits.js';
import { formatFils, formatInt, parseFils } from '../lib/money.js';
import { rewardCredit, rewardItem } from '../lib/loyalty.js';
import { createQueue } from '../lib/queue.js';
import { parseScan } from '../lib/scan.js';
import { beep, setSound, soundOn } from '../lib/sound.js';
import { billBase, computeTotals, discountFils, lineGross, lineNet } from '../lib/totals.js';
import { formatTime } from '../lib/when.js';
import { Dialog, Field, FormError, Ltr, Sent, Spinner, SubmitButton, errorText, isPlainEnter, rich, useToast } from '../ui.jsx';
import { ReceiptStatus } from './Bills.jsx';
import { DiscountDialog } from './Discount.jsx';
import { ItemFormDialog } from './Item.jsx';
import { MenuPanel } from './MenuPanel.jsx';
import { PrintBill, printNow } from './PrintBill.jsx';
import { RewardDialog, WaitingPanel } from './Redeem.jsx';

const newId = () => globalThis.crypto.randomUUID();
const SYNC_MS = 5 * 60 * 1000;
const POLL_MS = 2000;
const SERIAL_RE = /NXS-[A-Z0-9]{5}-[A-Z0-9]{5}/i;

// The till's item cache: id -> item, rebuilt into a barcode index on every change.
function useCatalogue() {
  const items = useRef(new Map());
  const at = useRef(null);
  const ready = useRef(Promise.resolve());
  const [state, setState] = useState('loading'); // loading | ready | failed
  const [version, setVersion] = useState(0);

  const upsert = (list) => {
    for (const it of list) {
      if (it.active) items.current.set(it.id, it);
      else items.current.delete(it.id);
    }
    setVersion((v) => v + 1);
  };
  // A sale lowers the cached stock without a /catalog call (posCatalog allows only 30 per 10 minutes); the 5-minute sync corrects it.
  const sold = (lines) => upsert(afterSale([...items.current.values()], lines));
  const load = (delta) => {
    const p = api(`/api/pos/catalog${delta && at.current ? `?since=${encodeURIComponent(at.current)}` : ''}`).then(
      (d) => { upsert(d.items); at.current = d.at; setState('ready'); },
      () => { if (!delta) setState('failed'); },
    );
    if (!delta) { setState('loading'); ready.current = p; }
    return p;
  };
  useEffect(() => {
    load(false);
    const id = setInterval(() => load(true), SYNC_MS);
    return () => clearInterval(id);
  }, []);
  const byBarcode = useMemo(() => {
    const m = new Map();
    for (const it of items.current.values()) if (it.barcode) m.set(it.barcode, it);
    return m;
  }, [version]);
  const all = useMemo(() => [...items.current.values()], [version]);
  return { state, byBarcode, all, upsert, sold, reload: load, ready };
}

function CameraPanel({ onCode, onClose }) {
  const video = useRef(null);
  const [status, setStatus] = useState('starting'); // starting | on | blocked | none
  useEffect(() => {
    let cam = null;
    let gone = false;
    startCamera(video.current, onCode).then(
      (c) => { if (gone) c.stop(); else { cam = c; setStatus('on'); } },
      (err) => setStatus(err.message === 'blocked' ? 'blocked' : 'none'),
    );
    const hide = () => { if (document.hidden) onClose(); };
    document.addEventListener('visibilitychange', hide);
    return () => { gone = true; cam?.stop(); document.removeEventListener('visibilitychange', hide); };
  }, []);
  const failed = status === 'blocked' || status === 'none';
  return (
    <div className="nx-card nx-scan-cam" aria-label={t('cam.view')} role="group">
      {!failed && <div className="nx-scan-view"><video ref={video} muted playsInline /><span className="nx-scan-frame" /></div>}
      <p className="nx-fs-13 nx-muted nx-scan-cam-text">
        {failed ? t(status === 'blocked' ? 'cam.blocked' : 'cam.none') : t('cam.hint')}
      </p>
    </div>
  );
}

function SerialDialog({ item, bill, onPick, onClose }) {
  const [serials, setSerials] = useState(null);
  const [total, setTotal] = useState(0);
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    api(`/api/pos/items/${item.id}/serials`).then((d) => { setSerials(d.serials); setTotal(d.total); }, () => setSerials([]));
  }, []);
  const v = value.trim();
  const dup = v && hasSerial(bill, v);
  const unknown = v && serials && total <= serials.length && !serials.includes(v);
  const error = touched && dup ? t('serial.dup', { serial: v }) : touched && unknown ? t('serial.notStock', { serial: v }) : null;
  const ok = v && !dup && !unknown;
  const shown = (serials ?? []).filter((s) => s.toLowerCase().includes(v.toLowerCase()));
  const submit = (e) => {
    e?.preventDefault();
    setTouched(true);
    if (ok) onPick(v);
  };
  return (
    <Dialog title={t('serial.title')} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <Field label={t('serial.title')} help={t('serial.help', { item: item.name })} error={error}>
          {(a) => (
            <input
              {...a} className="nx-input nx-mono nx-latin" dir="ltr" data-autofocus autoComplete="off" spellCheck="false" maxLength={64}
              value={value} onChange={(e) => { setValue(toLatinDigits(e.target.value)); setTouched(false); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !isPlainEnter(e)) e.preventDefault(); }}
            />
          )}
        </Field>
        {serials && serials.length === 0 && <p className="nx-fs-14 nx-muted">{t('serial.none')}</p>}
        <div className="nx-tokens">
          {shown.map((s) => (
            <button key={s} type="button" className="nx-chip" aria-pressed={s === v} onClick={() => { setValue(s); setTouched(false); }}>
              <Ltr className="nx-mono nx-latin nx-fs-13">{s}</Ltr>
            </button>
          ))}
        </div>
        <div className="nx-dialog-foot">
          <button type="button" className="nx-btn nx-btn--outline" onClick={(e) => e.currentTarget.closest('dialog').close()}>{t('pay.back')}</button>
          <button type="submit" className="nx-btn" disabled={!ok}>{t('serial.add')}</button>
        </div>
      </form>
    </Dialog>
  );
}

function PayDialog({ totalFils, creditFils, discountFils, hasCustomer, error, onBack, onPay }) {
  const [method, setMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [email, setEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const tendered = parseFils(cash);
  const enough = method === 'card' || (tendered !== null && tendered >= totalFils);
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !enough) return;
    setBusy(true);
    await onPay(method === 'cash' ? { method, tenderedFils: tendered } : { method }, hasCustomer && email);
    setBusy(false);
  };
  return (
    <Dialog title={t('pay.title')} onClose={onBack} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <div className="nx-stack nx-gap-6">
          <p className="nx-label nx-muted">{t('sell.total')}</p>
          <Ltr className="nx-big nx-latin">{formatFils(totalFils)}</Ltr>
          {discountFils > 0 && <p className="nx-fs-13 nx-muted">{t('pay.discountNote', { amount: formatFils(discountFils) })}</p>}
          {creditFils > 0 && <p className="nx-fs-13 nx-muted">{t('reward.payNote', { amount: formatFils(creditFils) })}</p>}
        </div>
        <div className="nx-segment" role="radiogroup" aria-label={t('pay.title')}>
          {['cash', 'card'].map((m) => (
            <label key={m}>
              <input className="nx-visually-hidden" type="radio" name="method" value={m} checked={method === m} disabled={busy} onChange={() => setMethod(m)} />
              {t(`pay.${m}`)}
            </label>
          ))}
        </div>
        {method === 'cash' ? (
          <>
            <Field label={t('pay.received')}>
              {(a) => (
                <input
                  {...a} className="nx-input nx-mono nx-latin" dir="ltr" inputMode="decimal" autoComplete="off" data-autofocus readOnly={busy}
                  value={cash} onChange={(e) => setCash(e.target.value)}
                />
              )}
            </Field>
            <fieldset className="nx-chips">
              <legend className="nx-visually-hidden">{t('pay.quick')}</legend>
              {/* type="button": inside a form the default is submit, which would take the payment. */}
              <button type="button" className="nx-chip" disabled={busy} onClick={() => setCash(formatFils(totalFils))}>{t('pay.exact')}</button>
              {[5, 10, 20, 50].map((n) => (
                <button key={n} type="button" className="nx-chip" disabled={busy || n * 1000 < totalFils} onClick={() => setCash(formatFils(n * 1000))}>
                  <Ltr className="nx-mono nx-latin">{n}</Ltr>
                </button>
              ))}
            </fieldset>
            <div className="nx-stack nx-gap-6" aria-live="polite">
              {enough ? (
                <>
                  <p className="nx-label nx-muted">{t('pay.change')}</p>
                  <Ltr className="nx-display nx-fs-36 nx-latin nx-nowrap">{formatFils(tendered - totalFils)}</Ltr>
                </>
              ) : <p className="nx-fs-14 nx-muted">{t('pay.atLeast', { amount: formatFils(totalFils) })}</p>}
            </div>
          </>
        ) : <p className="nx-fs-14 nx-muted">{t('pay.cardHelp')}</p>}
        {hasCustomer && (
          <div className="nx-stack nx-gap-6">
            <label className="nx-check-row"><input type="checkbox" checked={email} disabled={busy} onChange={(e) => setEmail(e.target.checked)} />{t('pay.email')}</label>
            <p className="nx-help">{t('pay.emailHelp')}</p>
          </div>
        )}
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={(e) => e.currentTarget.closest('dialog').close()}>{t('pay.back')}</button>
          <SubmitButton busy={busy} aria-disabled={busy || !enough || undefined} disabled={!enough && !busy}>{t('pay.title')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

function CancelDialog({ onKeep, onConfirm }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={t('cancel.title')} onClose={onKeep} busy={busy}>
      <div className="nx-stack nx-gap-16">
        <p>{t('cancel.body')}</p>
        <div className="nx-dialog-foot">
          <button type="button" className="nx-btn nx-btn--outline" data-autofocus disabled={busy} onClick={(e) => e.currentTarget.closest('dialog').close()}>{t('cancel.keep')}</button>
          <button type="button" className="nx-btn nx-btn--danger" aria-disabled={busy || undefined} onClick={async () => { if (busy) return; setBusy(true); await onConfirm(); setBusy(false); }}>
            {busy && <Spinner small />}{t('sell.cancelBill')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function HeldDialog({ held, business, canBring, onBring, onClose }) {
  return (
    <Dialog title={t('hold.list', { n: held.length })} onClose={onClose}>
      <div className="nx-stack nx-gap-16">
        {!canBring && <p id="held-hint" className="nx-help">{t('hold.finish')}</p>}
        <ul className="nx-held-list nx-rules">
          {held.map((h, i) => {
            const time = formatTime(h.heldAt);
            return (
              <li key={h.bill.clientId} className="nx-held-line">
                <div className="nx-stack nx-gap-6">
                  {h.bill.customer ? <span className="nx-w600"><Sent>{h.bill.customer.firstName}</Sent></span> : <span className="nx-muted">{t('hold.noCustomer')}</span>}
                  <span className="nx-mono nx-fs-13 nx-muted">
                    {rich('hold.meta', { items: t('sell.itemsCount', { n: liveLines(h.bill).length }), time: <Ltr>{time}</Ltr> })}
                  </span>
                </div>
                <div className="nx-stack nx-gap-6" style={{ alignItems: 'flex-end' }}>
                  <Ltr className="nx-mono nx-latin nx-nowrap">{formatFils(computeTotals(h.bill.lines, business, 0, h.bill.discount).totalFils)}</Ltr>
                  <button
                    type="button" className="nx-btn nx-btn--outline nx-btn--compact" data-autofocus={i === 0 || undefined} disabled={!canBring}
                    aria-describedby={canBring ? undefined : 'held-hint'} aria-label={t('hold.bringLabel', { time })} onClick={() => onBring(h)}
                  >{t('hold.bring')}</button>
                </div>
              </li>
            );
          })}
        </ul>
        <p className="nx-help">{t('hold.stay')}</p>
      </div>
    </Dialog>
  );
}

export function Sell({ session }) {
  const { staff, business } = session;
  const owner = staff.role === 'owner';
  const toast = useToast();
  const cat = useCatalogue();

  const [bill, setBillState] = useState(() => {
    const raw = read(localStorage, billKey(staff.id));
    return raw ? restoreBill(raw, newId()) : newBill(newId());
  });
  // Held bills (Extra 2): this staff member's, never one that is also the open bill (S142).
  const [held, setHeld] = useState(() => restoreHeld(read(localStorage, heldKey(staff.id))).filter((h) => h.bill.clientId !== bill.clientId));
  const [sound, setSoundState] = useState(soundOn);
  const billRef = useRef(bill);
  const act = (a) => {
    billRef.current = billReducer(billRef.current, a);
    setBillState(billRef.current);
    return billRef.current;
  };
  const resetBill = () => { billRef.current = newBill(newId()); setBillState(billRef.current); };

  const [msg, setMsg] = useState(null); // { text, action? }
  const [live, setLive] = useState('');
  const [pending, setPending] = useState([]);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [active, setActive] = useState(-1);
  const [dialog, setDialog] = useState(null); // 'pay' | 'cancel' | { serialFor: item } | { addBarcode }
  const [payError, setPayError] = useState(null);
  const [paid, setPaid] = useState(null);
  const [camera, setCamera] = useState(false);
  const [sel, setSel] = useState(null);
  const [editing, setEditing] = useState(null);
  const [rewards, setRewards] = useState(null); // the business's active rewards, loaded once a customer is on the bill
  const [approved, setApproved] = useState(false);
  const [slow, setSlow] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const scanRef = useRef(null);
  const listRef = useRef(null);
  const sayTimer = useRef(null);
  const newBillRef = useRef(null);

  const say = (text) => {
    clearTimeout(sayTimer.current);
    sayTimer.current = setTimeout(() => setLive(text), 400);
  };
  const focusScan = () => setTimeout(() => scanRef.current?.focus(), 0);
  const warn = (text, action) => { setMsg({ text, action }); say(text); };
  const money = (f) => formatFils(f);

  useEffect(() => {
    document.title = `${t('nav.sell')} · ${business.name} · ${t('app.title')}`;
    if (bill.lines.length) toast(t('msg.restored'));
    focusScan();
    return () => clearTimeout(sayTimer.current);
  }, []);

  // S43: keep the open bill across a reload.
  useEffect(() => {
    store(localStorage, billKey(staff.id), bill.lines.length || bill.customer ? serializeBill(bill) : null);
  }, [bill]);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(id);
  }, [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-key="${bill.last}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [bill.last, bill.lines.length]);

  const creditFils = bill.open?.creditFils ?? 0;
  const priceOf = (b, credit = 0) => computeTotals(b.lines, business, credit, b.discount);
  const totals = priceOf(bill, creditFils);
  const lives = liveLines(bill);
  // The owner always; a cashier only when the owner set a limit above 0 (Extra 3).
  const canDiscount = owner || business.cashierDiscountMaxBp > 0;
  const gone = lives.some((l) => l.flag === 'gone');
  const payable = lives.length > 0 && !gone;

  // --- adding ---
  // After an item went on the bill: the live text, the sound, and the low-stock warning (advice only; the sale is never blocked).
  const added = (next, item, n) => {
    const left = stockLeft(next, item);
    const low = left !== null && item.lowStockQty != null && left <= item.lowStockQty
      ? t(left >= 1 ? 'sell.lowStock' : 'sell.noStock', { n: formatInt(Math.trunc(left)), name: item.name }) : null;
    setMsg(low ? { text: low } : null);
    say(`${t('say.added', { name: item.name, n, amount: money(priceOf(next).totalFils) })}${low ? ` ${low}` : ''}`);
    beep(true);
  };
  const addItem = (item) => {
    const b = billRef.current;
    if (b.open) { warn(t('wait.locked')); return; }
    const mult = b.multiplier;
    if (item.serialTracked) {
      if (mult && mult > 1) { warn(t('msg.serialOne')); act({ type: 'setMultiplier', qty: null }); return; }
      setDialog({ serialFor: item });
      return;
    }
    const merges = b.lines.some((l) => l.itemId === item.id && !l.voided && !l.serial);
    if (!merges && b.lines.length >= MAX_LINES) { warn(t('msg.lineCap')); return; }
    const next = act({ type: 'add', item, qty: mult ?? 1 });
    const line = next.lines.find((l) => l.key === next.last);
    added(next, item, line?.qty ?? 1);
  };
  const addSerial = (item, serial) => {
    setDialog(null);
    if (billRef.current.lines.length >= MAX_LINES) { warn(t('msg.lineCap')); return; }
    const next = act({ type: 'add', item, serial });
    added(next, item, 1);
    focusScan();
  };

  const unknown = (code) => {
    const text = t(owner ? 'msg.unknownOwner' : 'msg.unknownCashier', { code });
    beep(false);
    warn(text, owner ? { label: t('msg.addItem'), run: () => setDialog({ addBarcode: code }) } : undefined);
  };

  async function addByBarcode(code) {
    await cat.ready.current;
    const hit = cat.byBarcode.get(code);
    if (hit) return addItem(hit);
    try {
      const { items } = await api(`/api/pos/items?barcode=${encodeURIComponent(code)}`);
      const it = items[0];
      if (!it) return unknown(code);
      if (!it.active) { beep(false); return warn(t('msg.archived')); }
      cat.upsert([it]);
      return addItem(it);
    } catch (err) {
      beep(false);
      return warn(errorText(err));
    }
  }

  async function addCustomer(code) {
    if (business.status !== 'active') return warn(t('msg.pending'));
    try {
      const { customer } = await api('/api/pos/customers/lookup', { method: 'POST', body: { code } });
      const serial = SERIAL_RE.exec(code)?.[0].toUpperCase();
      if (!serial) return undefined;
      act({ type: 'setCustomer', serial, firstName: customer.firstName, points: customer.points });
      setMsg(null);
      beep(true);
      return say(t('say.customer', { name: customer.firstName }));
    } catch (err) {
      beep(false);
      return warn(err instanceof ApiError && err.status === 403 ? t('msg.pending') : errorText(err));
    }
  }

  const submitCode = async (raw) => {
    const p = parseScan(raw);
    if (billRef.current.open && p.kind !== 'arabic') return warn(t('wait.locked'));
    if (p.kind === 'arabic') { beep(false); return warn(t('catalogue.arabicKeys')); }
    if (p.kind === 'multiplier') { act({ type: 'setMultiplier', qty: p.qty }); return setMsg(null); }
    if (p.kind === 'customer') return addCustomer(p.code);
    if (p.kind === 'barcode') return addByBarcode(p.code);
    if (p.kind === 'text') { beep(false); return warn(t('sell.noMatch', { text: p.text })); }
    return undefined;
  };
  // The queue lives across renders, so it calls the newest submitCode through a ref.
  const submitRef = useRef(submitCode);
  submitRef.current = submitCode;
  const queueRef = useRef(null);
  if (!queueRef.current) queueRef.current = createQueue((c) => submitRef.current(c), setPending);
  const push = (code) => queueRef.current.push(code);

  // --- the scan box ---
  const results = useMemo(() => {
    const p = parseScan(debounced);
    if (p.kind !== 'text' && p.kind !== 'barcode') return [];
    const q = (p.text ?? p.code).toLowerCase();
    return cat.all.filter((i) => i.name.toLowerCase().includes(q) || i.category?.toLowerCase().includes(q) || i.barcode?.startsWith(q)).slice(0, 20);
  }, [debounced, cat.all]);
  const showResults = debounced !== '' && debounced === query && ['text', 'barcode'].includes(parseScan(query).kind);
  const restaurant = business.type === 'restaurant';
  const services = business.type === 'services';
  const favourites = useMemo(() => cat.all.filter((i) => i.favourite).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 24), [cat.all]);
  const quick = useMemo(() => cat.all.filter((i) => !i.barcode && !i.favourite).slice(0, 40), [cat.all]);

  const clearBox = () => { setQuery(''); setDebounced(''); setActive(-1); };
  const onScanKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (showResults) { setDebounced(''); setActive(-1); } else if (query) clearBox(); else { act({ type: 'setMultiplier', qty: null }); setMsg(null); }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!showResults || results.length === 0) return;
      e.preventDefault();
      setActive((a) => (e.key === 'ArrowDown' ? Math.min(a + 1, results.length - 1) : Math.max(a - 1, 0)));
    } else if (e.key === '*' && /^\d{1,4}$/.test(toLatinDigits(query).trim())) {
      e.preventDefault();
      push(`${query}*`);
      clearBox();
    } else if (isPlainEnter(e)) {
      e.preventDefault();
      if (showResults && active >= 0 && results[active]) { addItem(results[active]); clearBox(); return; }
      const text = query;
      clearBox();
      if (text.trim()) push(text);
    }
  };
  const onMultiplierButton = () => {
    const n = Number(toLatinDigits(query).trim());
    if (Number.isInteger(n) && n >= 1 && n <= 9999) { act({ type: 'setMultiplier', qty: n }); clearBox(); setMsg(null); }
    scanRef.current?.focus();
  };

  // --- lines ---
  const onListKey = (e) => {
    const rows = [...listRef.current.querySelectorAll('button[data-key]')];
    const at = rows.indexOf(document.activeElement);
    const go = (i) => { e.preventDefault(); rows[Math.max(0, Math.min(i, rows.length - 1))]?.focus(); };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'Escape') { e.preventDefault(); setEditing(null); scanRef.current?.focus(); }
  };
  const setQty = (line, qty) => { act({ type: 'setQty', key: line.key, qty }); setMsg(null); };
  // Undo puts a copy back as a new live line; the voided line stays, so the owner still sees the void.
  const undoVoid = (line) => {
    const before = billRef.current;
    if (act({ type: 'undoVoid', key: line.key }) === before) {
      warn(line.serial && hasSerial(before, line.serial) ? t('serial.dup', { serial: line.serial }) : t('msg.lineCap'));
    } else {
      setMsg(null);
      say(t('say.undone', { name: line.name }));
    }
    focusScan();
  };
  const voidLine = (line) => {
    const next = act({ type: 'void', key: line.key });
    setEditing(null);
    setMsg({ text: t('sell.voidedBanner', { name: line.name }), action: { label: t('sell.undo'), run: () => undoVoid(line) } });
    say(t('say.voided', { name: line.name, amount: money(priceOf(next).totalFils) }));
    focusScan();
  };

  // --- discounts (Extra 3) ---
  const applyDiscount = (line, discount) => {
    const next = act(line ? { type: 'setLineDiscount', key: line.key, discount } : { type: 'setBillDiscount', discount });
    setDialog(null);
    const total = money(priceOf(next).totalFils);
    const amount = line ? lineGross(line) - lineNet(next.lines.find((l) => l.key === line.key)) : next.discount ? discountFils(next.discount, billBase(next.lines)) : 0;
    say(!discount ? t('say.discountRemoved', { total }) : line ? t('say.discount', { amount: money(amount), name: line.name, total }) : t('say.discountBill', { amount: money(amount), total }));
  };

  // --- holding bills ---
  const saveHeld = (list) => { store(localStorage, heldKey(staff.id), list.length ? serializeHeld(list) : null); setHeld(list); };
  const holdBill = () => {
    const b = billRef.current;
    if (b.open || held.length >= MAX_HELD || (!b.lines.length && !b.customer)) return;
    // Written before the bill is replaced, so a crash can't leave one clientId both held and open (S142).
    saveHeld([...held, { heldAt: new Date().toISOString(), bill: b }]);
    resetBill();
    setMsg(null);
    setEditing(null);
    toast(t('hold.done'));
    focusScan();
  };
  const bringBack = (h) => {
    if (billRef.current.lines.length || billRef.current.customer) return;
    saveHeld(held.filter((x) => x !== h));
    billRef.current = h.bill;
    setBillState(h.bill);
    setMsg(null);
    setDialog(null);
    refreshPoints();
    focusScan();
  };

  // --- paying ---
  const reprice = async (items) => {
    act({ type: 'reprice', items });
    cat.upsert(items);
    cat.reload(true);
  };
  async function pay(payment, emailCopy) {
    const b = billRef.current;
    setPayError(null);
    // An approved reward bill is already stored: only the payment and the total go (S48).
    const body = b.open
      ? { payment, totalFils: priceOf(b, b.open.creditFils).totalFils, emailCopy }
      : {
        clientId: b.clientId, lines: toRequestLines(b), ...billDiscountField(b), totalFils: priceOf(b).totalFils, payment,
        ...(b.customer ? { customerCode: b.customer.serial, emailCopy } : {}),
      };
    try {
      const { bill: saved } = await api(b.open ? `/api/pos/bills/${b.open.id}/pay` : '/api/pos/bills', { method: 'POST', body });
      // The server refuses a pay on a cancelled bill (409); this guards a stored bill that says otherwise.
      if (saved.status !== 'paid') return setPayError(t('error.network'));
      cat.sold(b.lines);
      resetBill();
      setDialog(null);
      setMsg(null);
      setEditing(null);
      setPaid(saved);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status === 0) return setPayError(t('pay.network'));
      const code = err.body?.code;
      // The stored bill can't be edited: every refusal ends the dialog, and Cancel request is the way out.
      if (b.open && code) {
        // Design 2.5: cancel the request, keep the lines, drop the reward, unlock. If the cancel itself fails, stay as before.
        try { await api(`/api/pos/bills/${b.open.id}/cancel`, { method: 'POST' }); } catch { setDialog(null); return warn(err.message); }
        const name = b.customer?.firstName ?? '';
        const none = ` ${t('msg.noPointsUsed')}`;
        const gone = b.lines.find((l) => err.body.itemIds?.includes(l.itemId))?.name ?? '';
        unlock(code === 'points_short' ? t('msg.pointsShortNow', { name })
          : code === 'approval_expired' ? t('msg.expired', { name })
            : code === 'item_unavailable' ? t('msg.itemGone', { name: gone }) + none
              : code === 'prices_changed' || code === 'total_mismatch' ? t('msg.pricesChanged') + none
                : err.message + none);
        if (code === 'prices_changed') await reprice(err.body.items);
        else if (code === 'total_mismatch') await cat.reload(true);
        else if (code === 'item_unavailable') act({ type: 'flag', itemIds: err.body.itemIds, flag: 'gone' });
        else if (code === 'serial_not_in_stock') act({ type: 'flagSerials', serials: err.body.serials ?? [] });
        return undefined;
      }
      if (code === 'prices_changed') { await reprice(err.body.items); setDialog(null); return warn(t('msg.pricesChanged')); }
      if (code === 'total_mismatch') { await cat.reload(true); setDialog(null); return warn(t('msg.pricesChanged')); }
      if (code === 'item_unavailable') {
        act({ type: 'flag', itemIds: err.body.itemIds, flag: 'gone' });
        const name = billRef.current.lines.find((l) => err.body.itemIds.includes(l.itemId))?.name ?? '';
        setDialog(null);
        return warn(t('msg.itemGone', { name }));
      }
      if (code === 'serial_not_in_stock') {
        act({ type: 'flagSerials', serials: err.body.serials ?? [] });
        setDialog(null);
        return warn(err.message);
      }
      if (code === 'customer_not_found') { act({ type: 'clearCustomer' }); setDialog(null); return warn(err.message); }
      if (code === 'stock_range') { setDialog(null); return warn(err.message); }
      return setPayError(err.message || t('error.network'));
    }
    return undefined;
  }
  // --- using points (Phase 18) ---
  const refreshPoints = async () => {
    const c = billRef.current.customer;
    if (!c) return;
    try {
      const { customer } = await api('/api/pos/customers/lookup', { method: 'POST', body: { code: c.serial } });
      act({ type: 'setCustomer', serial: c.serial, firstName: customer.firstName, points: customer.points });
    } catch { /* the old balance stays; the server checks it again */ }
  };
  const unlock = (text, quiet) => {
    act({ type: 'unlock', clientId: newId() });
    setApproved(false);
    setSlow(false);
    setDialog(null);
    if (quiet) toast(text); else warn(text); // a cashier's own cancel is a toast, not a banner
    refreshPoints();
    focusScan();
  };
  async function requestReward(reward) {
    const b = billRef.current;
    const credit = rewardCredit(reward, rewardItem(reward, b.lines, priceOf(b).netFils) ?? {}, business);
    const body = {
      clientId: b.clientId, lines: toRequestLines(b), ...billDiscountField(b), totalFils: priceOf(b, credit).totalFils,
      customerCode: b.customer.serial, redeem: { rewardId: reward.id },
    };
    try {
      const { bill: saved } = await api('/api/pos/bills', { method: 'POST', body });
      act({ type: 'setOpen', open: { id: saved.id, until: saved.approvalUntil, creditFils: credit, cost: reward.pointsCost, itemName: reward.item?.name ?? null } });
      setApproved(false);
      setCamera(false);
      setDialog(null);
      setMsg(null);
      say(t('say.waiting', { name: b.customer.firstName }));
      return null;
    } catch (err) {
      if (!(err instanceof ApiError) || err.status === 0) return t('reward.network');
      const code = err.body?.code;
      if (code === 'prices_changed') { await reprice(err.body.items); setDialog(null); warn(t('msg.pricesChanged')); return null; }
      if (code === 'total_mismatch') { await cat.reload(true); setDialog(null); warn(t('msg.pricesChanged')); return null; }
      if (code === 'item_unavailable') {
        act({ type: 'flag', itemIds: err.body.itemIds, flag: 'gone' });
        setDialog(null);
        warn(t('msg.itemGone', { name: b.lines.find((l) => err.body.itemIds.includes(l.itemId))?.name ?? '' }));
        return null;
      }
      if (code === 'serial_not_in_stock') { act({ type: 'flagSerials', serials: err.body.serials ?? [] }); setDialog(null); warn(err.message); return null; }
      if (code === 'customer_not_found') { act({ type: 'clearCustomer' }); setDialog(null); warn(err.message); return null; }
      if (code === 'points_short') { setDialog(null); warn(t('msg.pointsShortNow', { name: b.customer.firstName })); refreshPoints(); return null; }
      if (['reward_not_found', 'reward_changed', 'reward_item_missing'].includes(code)) {
        setRewards(null);
        setDialog(null);
        warn(err.message);
        return null;
      }
      return err.message || t('error.network');
    }
  }
  async function cancelRequest() {
    const open = billRef.current.open;
    if (!open || cancelling) return;
    setCancelling(true);
    try {
      await api(`/api/pos/bills/${open.id}/cancel`, { method: 'POST' });
      unlock(t('msg.cancelled'), true);
    } catch (err) {
      warn(errorText(err)); // a paid or already-cancelled bill is picked up by the next poll
    }
    setCancelling(false);
  }
  // The till can't hold a socket (staff tokens are refused), so it asks every 2 s while a request waits.
  const outcomeRef = useRef(null);
  outcomeRef.current = (s) => {
    const name = billRef.current.customer?.firstName ?? '';
    if (s.status === 'paid') { cat.sold(billRef.current.lines); resetBill(); setDialog(null); setPaid(s); return; }
    if (s.status === 'cancelled') { unlock(t(s.approval === 'declined' ? 'msg.declined' : 'msg.cancelled', { name }), s.approval !== 'declined'); return; }
    if (s.approval === 'expired') {
      api(`/api/pos/bills/${s.id}/cancel`, { method: 'POST' }).then(() => unlock(t('msg.expired', { name })), () => {});
      return;
    }
    if (s.approval === 'approved' && !approvedRef.current) {
      approvedRef.current = true;
      setApproved(true);
      say(t('say.approved', { name }));
      setPayError(null);
      setDialog('pay');
    }
  };
  const approvedRef = useRef(false);
  approvedRef.current = approved;
  const openId = bill.open?.id;
  useEffect(() => {
    if (!openId) return undefined;
    let live = true;
    let fails = 0;
    const tick = async () => {
      try {
        const { bill: s } = await api(`/api/pos/bills/${openId}`);
        if (!live) return;
        fails = 0;
        setSlow(false);
        outcomeRef.current(s);
      } catch (err) {
        if (!live) return;
        if (err instanceof ApiError && err.status === 404) { unlock(t('msg.cancelled')); return; }
        if (++fails >= 3) setSlow(true);
      }
    };
    const id = setInterval(tick, POLL_MS);
    return () => { live = false; clearInterval(id); };
  }, [openId]);
  useEffect(() => {
    if (!bill.customer || rewards) return;
    api('/api/pos/rewards').then((d) => setRewards(d.rewards), () => {});
  }, [!!bill.customer, rewards]);

  async function cancelBill() {
    const b = billRef.current;
    try {
      const { bill: saved } = await api('/api/pos/bills', {
        method: 'POST',
        body: { clientId: b.clientId, cancel: true, lines: toRequestLines(b).map((l) => ({ ...l, voided: true })), totalFils: 0 },
      });
      if (saved.status !== 'cancelled') { setDialog(null); return warn(t('error.network')); }
      toast(t('cancel.done', { n: saved.number }));
      resetBill();
      setDialog(null);
      setMsg(null);
      focusScan();
    } catch (err) {
      setDialog(null);
      warn(errorText(err));
    }
  }

  // The print dialog opens by itself after every payment (Q3).
  useEffect(() => {
    if (!paid) return undefined;
    let live = true;
    printNow().then(() => { if (live) newBillRef.current?.focus(); });
    return () => { live = false; };
  }, [paid]);

  const closeDialog = () => { setDialog(null); setPayError(null); focusScan(); };

  if (paid) {
    const cash = paid.paymentMethod === 'cash';
    return (
      <>
        <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-560 nx-mx-auto" aria-labelledby="paid-title">
          <span className="nx-paid-mark"><Icon name="check" size={24} /></span>
          <h1 id="paid-title" className="nx-display nx-fs-22">{t('paid.title', { n: paid.number })}</h1>
          <dl className="nx-dl">
            <div><dt className="nx-label">{t('sell.total')}</dt><dd><Ltr className="nx-mono nx-latin nx-fs-15">{formatFils(paid.totalFils)}</Ltr></dd></div>
            {cash && <div><dt className="nx-label">{t('pay.change')}</dt><dd><Ltr className="nx-display nx-fs-36 nx-latin">{formatFils(paid.changeFils)}</Ltr></dd></div>}
          </dl>
          <hr className="nx-rule" />
          <ReceiptStatus bill={paid} businessStatus={business.status} />
          <div className="nx-dialog-foot">
            <button type="button" className="nx-btn nx-btn--outline" onClick={printNow}><Icon name="printer" />{t('paid.printAgain')}</button>
            <button type="button" ref={newBillRef} className="nx-btn" autoFocus onClick={() => { setPaid(null); focusScan(); }}>{t('paid.new')}</button>
          </div>
        </section>
        <PrintBill business={business} bill={paid} />
      </>
    );
  }

  const cheapest = rewards?.length ? Math.min(...rewards.map((r) => r.pointsCost)) : null;
  const canUse = !bill.open && cheapest !== null && bill.customer?.points >= cheapest;
  const pointsLine = bill.customer && cheapest !== null && bill.customer.points < cheapest
    ? <p className="nx-fs-13 nx-muted">{t('sell.pointsFirst', { n: bill.customer.points, cost: t('reward.cost', { n: cheapest }) })}</p>
    : <p className="nx-fs-13 nx-muted">{t('sell.points', { n: bill.customer?.points ?? 0 })}</p>;
  const loading = cat.state === 'loading';
  const root = (e) => {
    if (!e.target.closest('button, input, a, select, textarea, [role="option"], dialog, label, video')) scanRef.current?.focus();
  };
  return (
    // The click only returns focus to the scan box; every control inside is keyboard-reachable already.
    <div className="nx-sell" onClick={root}>
      <h1 className="nx-visually-hidden">{t('nav.sell')}</h1>
      <div className="nx-scan">
          <div className="nx-scan-box">
            <Icon name="search" />
            {bill.multiplier && <span className="nx-badge nx-scan-mult"><Ltr className="nx-mono">× {bill.multiplier}</Ltr></span>}
            <input
              ref={scanRef} disabled={!!bill.open} className="nx-input nx-mono nx-latin nx-scan-input" role="combobox" dir="ltr" autoComplete="off" spellCheck="false"
              enterKeyHint="done" aria-label={t('sell.scan')} placeholder={t('sell.scan')} aria-describedby="sell-hint"
              aria-controls="sell-results" aria-expanded={showResults} aria-activedescendant={showResults && active >= 0 ? `res-${active}` : undefined}
              value={query} onChange={(e) => { setQuery(e.target.value); setActive(-1); }} onKeyDown={onScanKey}
            />
            {showResults && (
              <ul id="sell-results" role="listbox" className="nx-results" aria-label={t('sell.scan')}>
                {results.length === 0 && <li className="nx-fs-14 nx-muted nx-results-none">{t('sell.noMatch', { text: query.trim() })}</li>}
                {results.map((it, i) => (
                  <li key={it.id} id={`res-${i}`} role="option" aria-selected={i === active} className="nx-result" onClick={() => { addItem(it); clearBox(); focusScan(); }}>
                    <span className="nx-stack"><span className="nx-w600"><Sent>{it.name}</Sent></span>{it.category && <span className="nx-fs-13 nx-muted"><Sent>{it.category}</Sent></span>}</span>
                    <Ltr className="nx-mono nx-latin">{formatFils(it.priceFils)}</Ltr>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button" className="nx-btn nx-btn--outline nx-btn--compact nx-mono" aria-pressed={!!bill.multiplier}
            aria-label={t('sell.qtyFirst')} title={t('sell.qtyTip')} disabled={!!bill.open} onClick={onMultiplierButton}
          >×</button>
          <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-pressed={camera} disabled={!!bill.open} onClick={() => setCamera((c) => !c)}>
            <Icon name="camera" />{t('sell.camera')}
          </button>
          <button
            type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-pressed={sound} aria-label={t('sound.label')} title={t('sound.label')}
            onClick={() => { setSound(!sound); setSoundState(!sound); }}
          ><Icon name={sound ? 'volume' : 'volumeOff'} /></button>
        </div>
        <p id="sell-hint" className="nx-fs-13 nx-muted">{!msg && (bill.open ? t('wait.locked') : loading ? t('sell.hintLoading') : t('sell.hint'))}</p>
        {msg && (
          <p className="nx-banner" role="presentation">
            <Icon name="alert" /><span className="nx-grow"><Sent>{msg.text}</Sent></span>
            {msg.action && <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={msg.action.run}>{msg.action.label}</button>}
          </p>
        )}
        {cat.state === 'failed' && (
          <p className="nx-banner">
            <Icon name="alert" /><span className="nx-grow">{t('msg.catalogueFailed')}</span>
            <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => cat.reload(false)}>{t('msg.retry')}</button>
          </p>
        )}
        {favourites.length > 0 && cat.state === 'ready' && !bill.open && (
          <section className="nx-quick" aria-labelledby="fav-h">
            <h2 id="fav-h" className="nx-visually-hidden">{t('sell.favourites')}</h2>
            {favourites.map((it) => (
              <button
                key={it.id} type="button" className="nx-chip" aria-label={t('sell.quickAdd', { name: it.name, price: formatFils(it.priceFils) })} title={it.name}
                onClick={() => { addItem(it); focusScan(); }}
              >
                <Icon name="star" size={18} /><span className="nx-tab-label"><Sent>{it.name}</Sent></span>{' '}
                <Ltr className="nx-mono nx-latin nx-fs-13">{formatFils(it.priceFils)}</Ltr>
              </button>
            ))}
          </section>
        )}
        {(restaurant || services) && cat.state === 'ready' && !bill.open && (
          <MenuPanel
            kind={services ? 'service' : 'menu_item'} items={cat.all} owner={owner} onEscape={focusScan}
            onAdd={(it, keyboard) => { addItem(it); if (!keyboard) focusScan(); }}
          />
        )}
        {!restaurant && !services && quick.length > 0 && !bill.open && (
          <section className="nx-quick" aria-labelledby="quick-h">
            <h2 id="quick-h" className="nx-visually-hidden">{t('sell.quick')}</h2>
            {quick.map((it) => (
              <button
                key={it.id} type="button" className="nx-chip" aria-label={t('sell.quickAdd', { name: it.name, price: formatFils(it.priceFils) })}
                onClick={() => { addItem(it); focusScan(); }}
              >
                <Sent>{it.name}</Sent> <Ltr className="nx-mono nx-latin nx-fs-13">{formatFils(it.priceFils)}</Ltr>
              </button>
            ))}
          </section>
        )}
        {camera && !bill.open && <CameraPanel onCode={push} onClose={() => setCamera(false)} />}
        {bill.open && <WaitingPanel name={bill.customer?.firstName ?? ''} until={bill.open.until} approved={approved} slow={slow} busy={cancelling} onCancel={cancelRequest} />}
      <div className="nx-sell-grid">
        <section className="nx-card nx-lines" aria-labelledby="bill-h">
          <div className="nx-lines-head">
            <h2 id="bill-h" className="nx-label">{t('sell.bill')}</h2>
            {held.length > 0 && <button type="button" className="nx-text-btn" onClick={() => setDialog('held')}>{t('hold.list', { n: held.length })}</button>}
            <span className="nx-mono nx-fs-13 nx-muted">{t('sell.itemsCount', { n: lives.length })}</span>
          </div>
          {bill.lines.length === 0 && pending.length === 0 ? (
            <div className="nx-lines-empty">
              <Icon name="barcode" size={40} />
              <p className="nx-display nx-fs-18">{t('sell.empty')}</p>
              <p className="nx-fs-13 nx-muted">{t(restaurant ? 'sell.emptyHelpMenu' : services ? 'sell.emptyHelpServices' : 'sell.emptyHelp')}</p>
            </div>
          ) : (
            <ul className="nx-lines-list" ref={listRef} onKeyDown={onListKey}>
              {pending.map((c, i) => (
                <li key={`p${i}`} className="nx-line nx-line--pending">
                  <Spinner small /><Ltr className="nx-mono nx-latin nx-fs-13">{c}</Ltr><span className="nx-fs-13 nx-muted">{t('sell.lookup')}</span>
                </li>
              ))}
              {bill.lines.map((l) => (
                <li key={l.key} className={`nx-line${l.key === bill.last ? ' nx-line--last' : ''}${l.voided ? ' nx-voided nx-line--voided' : ''}`}>
                  {l.voided ? <LineBody line={l} /> : (
                    <button
                      type="button" data-key={l.key} className="nx-line-btn" aria-expanded={editing === l.key}
                      tabIndex={(sel ?? bill.lines.find((x) => !x.voided)?.key) === l.key ? 0 : -1}
                      onFocus={() => setSel(l.key)} onClick={() => !bill.open && setEditing(editing === l.key ? null : l.key)}
                    ><LineBody line={l} /></button>
                  )}
                  {editing === l.key && !l.voided && (
                    <div className="nx-line-edit">
                      {!l.serial && (
                        <>
                          <button type="button" className="nx-icon-btn nx-round" aria-label={t('sell.fewer')} disabled={l.qty <= 1} onClick={() => setQty(l, l.qty - 1)}><Icon name="minus" /></button>
                          <input
                            className="nx-input nx-mono nx-latin nx-qty" inputMode="numeric" dir="ltr" aria-label={t('sell.qty')} value={l.qty}
                            onChange={(e) => { const n = Number(toLatinDigits(e.target.value)); if (Number.isInteger(n) && n >= 1) setQty(l, n); }}
                            onKeyDown={(e) => { if (isPlainEnter(e)) { e.preventDefault(); setEditing(null); scanRef.current?.focus(); } }}
                          />
                          <button type="button" className="nx-icon-btn nx-round" aria-label={t('sell.more')} onClick={() => setQty(l, l.qty + 1)}><Icon name="plus" /></button>
                        </>
                      )}
                      {canDiscount && (
                        <button
                          type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-label={t('discount.lineLabel', { name: l.name })}
                          onClick={() => setDialog({ discountLine: l.key })}
                        >{t('sell.discount')}</button>
                      )}
                      <button type="button" className="nx-btn nx-btn--outline nx-btn--compact nx-line-void" onClick={() => voidLine(l)}>{t('sell.void')}</button>
                    </div>
                  )}
                </li>
              ))}
              {bill.open && (
                <li className="nx-line nx-line--credit">
                  <span />
                  <span className="nx-stack">
                    <span className="nx-w600"><Sent>{t('reward.creditLine')}</Sent></span>
                    <span className="nx-fs-13 nx-muted">{t('reward.uses', { n: bill.open.cost })}{bill.open.itemName && <> · <Sent>{bill.open.itemName}</Sent></>}</span>
                  </span>
                  <Ltr className="nx-mono nx-latin nx-line-total">{formatFils(-creditFils)}</Ltr>
                </li>
              )}
            </ul>
          )}
        </section>
      <aside className="nx-card nx-sell-aside" aria-label={t('sell.totals')}>
        <div className="nx-stack nx-gap-6">
          <p className="nx-label nx-muted">{t('sell.customer')}</p>
          {bill.customer ? (
            <>
              <div className="nx-row nx-spread nx-gap-8 nx-no-wrap">
                <span className="nx-stack">
                  <span className="nx-w700"><Sent>{bill.customer.firstName}</Sent></span>
                  {bill.open ? <p className="nx-fs-13 nx-muted">{t('sell.pointsUsing', { n: bill.open.cost })}</p> : pointsLine}
                </span>
                {!bill.open && (
                  <button
                    type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-label={t('sell.removeCustomerLabel', { name: bill.customer.firstName })}
                    onClick={() => { act({ type: 'clearCustomer' }); focusScan(); }}
                  >{t('sell.removeCustomer')}</button>
                )}
              </div>
              {canUse && (
                <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" disabled={!payable} onClick={() => setDialog('reward')}>{t('sell.usePoints')}</button>
              )}
            </>
          ) : (
            <>
              <p className="nx-muted">{t('sell.noCustomer')}</p>
              <p className="nx-fs-13 nx-muted">{t('sell.noCustomerHelp')}</p>
            </>
          )}
        </div>
        <hr className="nx-rule" />
        {canDiscount && lives.length > 0 && !bill.open && (
          <div><button type="button" className="nx-text-btn" onClick={() => setDialog({ discountLine: null })}>{t('sell.discount')}</button></div>
        )}
        <dl className="nx-dl">
          {(totals.saleDiscountFils > 0 || (!business.pricesIncludeTax && totals.taxFils > 0)) && (
            <div><dt>{t('sell.subtotal')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(totals.subtotalFils)}</Ltr></dd></div>
          )}
          {totals.saleDiscountFils > 0 && <div><dt>{t('sell.discount')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(-totals.saleDiscountFils)}</Ltr></dd></div>}
          {totals.taxFils > 0 && (business.pricesIncludeTax
            ? <div><dt>{t('sell.taxIncluded')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(totals.taxFils)}</Ltr></dd></div>
            : <div><dt>{t('sell.tax')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(totals.taxFils)}</Ltr></dd></div>)}
          {creditFils > 0 && <div><dt>{t('reward.creditLine')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(-creditFils)}</Ltr></dd></div>}
        </dl>
        <div className="nx-stack nx-gap-6">
          <p className="nx-label nx-muted">{t('sell.total')}</p>
          <Ltr className="nx-display nx-fs-36 nx-latin nx-nowrap">{formatFils(totals.totalFils)}</Ltr>
        </div>
        <div className="nx-stack nx-gap-8 nx-sell-pay">
          <button type="button" className="nx-btn nx-btn--block" disabled={!payable || (!!bill.open && !approved)} onClick={() => { setPayError(null); setDialog('pay'); }}>{t('sell.pay')}</button>
          {!bill.open && (
            <div className="nx-row nx-no-wrap nx-gap-8">
              <button
                type="button" className="nx-btn nx-btn--outline nx-btn--compact nx-grow" disabled={(bill.lines.length === 0 && !bill.customer) || held.length >= MAX_HELD}
                aria-describedby={held.length >= MAX_HELD ? 'hold-cap' : undefined} onClick={holdBill}
              >{t('hold.button')}</button>
              <button type="button" className="nx-btn nx-btn--outline nx-btn--compact nx-grow" disabled={bill.lines.length === 0} onClick={() => setDialog('cancel')}>{t('sell.cancelBill')}</button>
            </div>
          )}
          {!bill.open && held.length >= MAX_HELD && (bill.lines.length > 0 || bill.customer) && <p id="hold-cap" className="nx-help">{t('hold.cap')}</p>}
        </div>
      </aside>
      </div>
      <div role="status" aria-live="polite" className="nx-visually-hidden">{live}</div>

      {dialog === 'pay' && <PayDialog totalFils={totals.totalFils} creditFils={creditFils} discountFils={totals.saleDiscountFils} hasCustomer={!!bill.customer} error={payError} onBack={closeDialog} onPay={pay} />}
      {dialog === 'reward' && bill.customer && (
        <RewardDialog
          rewards={rewards ?? []} customer={bill.customer} lines={bill.lines} nets={totals.netFils} grossFils={totals.totalFils} business={business}
          onClose={closeDialog} onSend={requestReward}
        />
      )}
      {dialog === 'held' && (
        <HeldDialog held={held} business={business} canBring={bill.lines.length === 0 && !bill.customer} onBring={bringBack} onClose={closeDialog} />
      )}
      {dialog?.discountLine !== undefined && (
        <DiscountDialog
          bill={bill} line={bill.lines.find((l) => l.key === dialog.discountLine) ?? null} business={business} owner={owner}
          onApply={(d) => applyDiscount(bill.lines.find((l) => l.key === dialog.discountLine) ?? null, d)} onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'cancel' && <CancelDialog onKeep={closeDialog} onConfirm={cancelBill} />}
      {dialog?.serialFor && <SerialDialog item={dialog.serialFor} bill={bill} onPick={(s) => addSerial(dialog.serialFor, s)} onClose={closeDialog} />}
      {dialog?.addBarcode && (
        <ItemFormDialog
          business={business} initial={{ barcode: dialog.addBarcode }} onClose={closeDialog}
          onSaved={(item) => { setDialog(null); cat.upsert([item]); setMsg(null); addItem(item); focusScan(); }}
        />
      )}
    </div>
  );
}

function LineBody({ line }) {
  return (
    <>
      <Ltr className="nx-mono nx-latin nx-line-qty">{line.qty} ×</Ltr>
      <span className="nx-stack">
        <span className="nx-w600">
          <Sent>{line.name}</Sent>
          {line.voided && <> <span className="nx-badge">{t('sell.voided')}</span></>}
          {line.flag && <> <span className="nx-badge">{t(line.flag === 'price' ? 'sell.newPrice' : 'sell.unavailableBadge')}</span></>}
        </span>
        <span className="nx-mono nx-fs-13 nx-muted">{rich('sell.each', { price: <Ltr className="nx-latin">{formatFils(line.priceFils)}</Ltr> })}</span>
        {line.serial && <Ltr className="nx-mono nx-latin nx-fs-13">{line.serial}</Ltr>}
        {line.discount && !line.voided && lineGross(line) > lineNet(line) && (
          <span className="nx-mono nx-fs-13 nx-muted">
            {rich('sell.lineDiscount', { amount: <Ltr className="nx-latin">{formatFils(-(lineGross(line) - lineNet(line)))}</Ltr>, net: <Ltr className="nx-latin">{formatFils(lineNet(line))}</Ltr> })}
          </span>
        )}
      </span>
      <Ltr className="nx-mono nx-latin nx-line-total">{formatFils(line.qty * line.priceFils)}</Ltr>
    </>
  );
}
