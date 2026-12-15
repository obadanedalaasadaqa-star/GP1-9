// The Refund dialog (design 3): owner only, opened from Bill detail. The amount is computed here by the same
// rule as the server (lib/refund.js); the server checks it again under lock and answers 409 when it differs.
import { useRef, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { toLatinDigits } from '../lib/digits.js';
import { formatFils } from '../lib/money.js';
import { refundAmount } from '../lib/refund.js';
import { CancelButton, ChipGroup, Dialog, FormError, Ltr, Sent, Spinner, errorText, useToast } from '../ui.jsx';
import { Icon } from '../icons.jsx';

// '' is 0; a whole number from 0 to [left], else NaN.
function parseQty(text, left) {
  const s = toLatinDigits(text).trim();
  if (s === '') return 0;
  return /^\d{1,4}$/.test(s) && Number(s) <= left ? Number(s) : NaN;
}

// The closed list the server accepts (backend/src/lib/posRefund.js).
export const REASONS = ['damaged', 'wrong_item', 'changed_mind', 'other'];

const itemLines = (bill) => bill.lines.filter((l) => l.kind === 'item' && !l.voided);
const leftOf = (l) => l.qty - l.refundedQty;

// What the owner has chosen: { chosen: [{ position, qty }], amountFils, full } with invalid lines ignored.
function calc(bill, text) {
  const live = itemLines(bill);
  const chosen = live.map((l) => ({ position: l.position, qty: parseQty(text[l.position] ?? '', leftOf(l)) })).filter((r) => r.qty > 0);
  const { amountFils, full } = refundAmount(
    bill,
    live.map((l) => ({ position: l.position, qtyMilli: l.qty * 1000, refundedQtyMilli: l.refundedQty * 1000, unitPriceFils: l.unitPriceFils, taxRateBp: l.taxRateBp,
      itemDiscountFils: l.itemDiscountFils, billDiscountFils: l.billDiscountFils,
    })),
    chosen,
  );
  return { chosen, amountFils: chosen.length ? amountFils : 0, full };
}

export function Refund({ bill: first, onClose, onDone }) {
  const toast = useToast();
  const [clientId] = useState(() => crypto.randomUUID()); // kept across retries, in memory only
  const [bill, setBill] = useState(first);
  const [text, setText] = useState({});
  const [touched, setTouched] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);
  const [reason, setReason] = useState('');
  const inputs = useRef({});
  const reasonRef = useRef(null);

  const lines = itemLines(bill).filter((l) => leftOf(l) > 0);
  const { chosen, amountFils, full } = calc(bill, text);
  const cash = bill.paymentMethod === 'cash';
  const name = bill.customer?.firstName ?? '';
  const invalid = (l) => (touched[l.position] || submitted) && Number.isNaN(parseQty(text[l.position] ?? '', leftOf(l)));

  const setQty = (position, value) => { setText((o) => ({ ...o, [position]: value })); setBanner(null); setError(null); };
  const all = () => {
    setText(Object.fromEntries(lines.map((l) => [l.position, String(leftOf(l))])));
    setBanner(null);
    setError(null);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setSubmitted(true);
    const bad = lines.find((l) => Number.isNaN(parseQty(text[l.position] ?? '', leftOf(l))));
    if (bad) return inputs.current[bad.position]?.focus();
    if (chosen.length === 0) {
      setError(t('refund.pickOne'));
      return inputs.current[lines[0]?.position]?.focus();
    }
    if (!reason) return reasonRef.current?.querySelector('input')?.focus();
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const data = await api(`/api/pos/bills/${encodeURIComponent(bill.id)}/refund`, {
        method: 'POST', body: { clientId, lines: chosen, totalFils: amountFils, reason },
      });
      toast(t(cash ? 'refund.toastCash' : 'refund.toastCard', { amount: formatFils(data.refund.amountFils) }));
      onDone(data.bill);
    } catch (err) {
      const code = err.body?.code;
      if (err.status === 409 && (code === 'total_mismatch' || code === 'bill_changed')) {
        // Reload the bill, keep what was typed (clamped to what is left now) and ask for a second look.
        try {
          const fresh = (await api(`/api/pos/bills/${encodeURIComponent(bill.id)}`)).bill;
          const next = Object.fromEntries(itemLines(fresh).filter((l) => leftOf(l) > 0).map((l) => {
            const n = parseQty(text[l.position] ?? '', Infinity);
            return [l.position, Number.isNaN(n) || n === 0 ? '' : String(Math.min(n, leftOf(l)))];
          }));
          setBill(fresh);
          setText(next);
          setBanner(code === 'bill_changed' ? t('refund.changed') : t('refund.mismatch', { amount: formatFils(calc(fresh, next).amountFils) }));
        } catch (reloadErr) {
          setError(errorText(reloadErr));
        }
      } else {
        setError(errorText(err));
      }
      setBusy(false);
    }
    return undefined;
  };

  return (
    <Dialog title={t('refund.title', { n: bill.number })} onClose={onClose} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit} noValidate>
        <div><button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={all}>{t('refund.all')}</button></div>
        <div className="nx-refund-lines" role="region" tabIndex={0} aria-label={t('refund.lines')}>
          {lines.map((l) => {
            const left = leftOf(l);
            const errId = `refund-err-${l.position}`;
            const bad = invalid(l);
            return (
              <div key={l.position} className="nx-refund-line">
                <div className="nx-stack nx-gap-6">
                  <span className="nx-w600"><Sent>{l.name}</Sent></span>
                  {l.serial && <span className="nx-mono nx-latin nx-fs-13"><Ltr>{l.serial}</Ltr></span>}
                  <span className="nx-mono nx-fs-13 nx-muted">
                    <Ltr>{[t('refund.sold', { n: l.qty }), ...(l.refundedQty > 0 ? [t('refund.done', { n: l.refundedQty })] : []), t('refund.left', { n: left })].join(' · ')}</Ltr>
                  </span>
                  {bad && <p id={errId} className="nx-error"><Icon name="alert" size={18} />{t('refund.qtyError', { n: left })}</p>}
                </div>
                {l.serial ? (
                  <label className="nx-refund-check">
                    <input
                      ref={(el) => { inputs.current[l.position] = el; }} type="checkbox" checked={(text[l.position] ?? '') === '1'}
                      onChange={(e) => setQty(l.position, e.target.checked ? '1' : '')}
                    />
                    <span className="nx-visually-hidden">{t('refund.serial', { s: l.serial })}</span>
                  </label>
                ) : (
                  <input
                    ref={(el) => { inputs.current[l.position] = el; }} className="nx-input nx-qty nx-mono nx-latin" inputMode="numeric" dir="ltr"
                    autoComplete="off" aria-label={t('refund.qty', { name: l.name })} aria-invalid={bad || undefined} aria-describedby={bad ? errId : undefined}
                    value={text[l.position] ?? ''} placeholder="0" onChange={(e) => setQty(l.position, e.target.value)} onBlur={() => setTouched((o) => ({ ...o, [l.position]: true }))}
                  />
                )}
              </div>
            );
          })}
        </div>
        <div ref={reasonRef} className="nx-stack nx-gap-6">
          <ChipGroup
            legend={t('refund.reason')} name="reason" options={REASONS} value={reason} onChange={setReason}
            label={(o) => t(`refund.reason.${o}`)} describedBy={submitted && !reason ? 'refund-reason-err' : undefined}
          />
          {submitted && !reason && <p id="refund-reason-err" className="nx-error"><Icon name="alert" size={18} />{t('refund.chooseReason')}</p>}
        </div>
        <div className="nx-stack nx-gap-6">
          <p className="nx-label nx-muted">{t(cash ? 'refund.giveCash' : 'refund.giveCard')}</p>
          <p className="nx-display nx-fs-36 nx-latin nx-nowrap" aria-live="polite"><Ltr>{formatFils(amountFils)}</Ltr></p>
          {bill.saleDiscountFils > 0 && <p className="nx-help">{t('refund.discountNote')}</p>}
          {bill.customer && (
            <p className="nx-help">
              <Sent>{full && bill.loyaltySpent > 0 ? t('refund.pointsReturn', { n: bill.loyaltySpent, name }) : t('refund.pointsBack', { name })}</Sent>
            </p>
          )}
        </div>
        {banner && <p className="nx-banner" role="alert"><Icon name="alert" />{banner}</p>}
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <CancelButton data-autofocus disabled={busy} />
          <button type="submit" className="nx-btn nx-btn--danger" aria-disabled={busy || chosen.length === 0 || undefined}>
            {busy && <Spinner small />}{chosen.length ? t('refund.confirm', { amount: formatFils(amountFils) }) : t('refund.confirmPlain')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
