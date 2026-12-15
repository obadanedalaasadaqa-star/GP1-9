// The Discount dialog (Extra 3, design 2.4): a percent or an amount off one line or the whole bill.
// The Sell screen owns the bill; this only works out what is allowed and reports { kind, value } or null.
import { useRef, useState } from 'react';
import { t } from '../i18n/index.js';
import { amountText } from '../lib/cash.js';
import { MAX_FILS, billBase, discountFils, lineGross } from '../lib/totals.js';
import { formatBp, formatFils, parseBp, parseFils } from '../lib/money.js';
import { CancelButton, Dialog, Field, Ltr, SubmitButton } from '../ui.jsx';

/**
 * What the dialog may take off: { base, max }. base is the line's price or the bill after its item discounts;
 * max is the base, or for a cashier the rest of the limit (a share of the whole bill) after every other discount.
 */
export function discountRoom(bill, line, business, owner) {
  const live = bill.lines.filter((l) => !l.voided);
  const items = live.reduce((n, l) => n + discountFils(l.discount, lineGross(l)), 0);
  const base = line ? lineGross(line) : billBase(bill.lines);
  if (owner) return { base, max: base, limit: null };
  const subtotal = live.reduce((n, l) => n + lineGross(l), 0);
  const limit = Math.floor((subtotal * (business.cashierDiscountMaxBp ?? 0)) / 10000);
  const others = line
    ? items - discountFils(line.discount, lineGross(line)) + discountFils(bill.discount, billBase(bill.lines))
    : items;
  return { base, max: Math.min(base, Math.max(0, limit - others)), limit };
}

/** The text typed for a kind → { fils, discount } or null when it isn't a number in range. */
export function readDiscount(kind, text, base) {
  if (kind === 'percent') {
    const bp = parseBp(text);
    return bp !== null && bp >= 1 ? { discount: { kind, value: bp }, fils: discountFils({ kind, value: bp }, base) } : null;
  }
  const fils = parseFils(text);
  return fils !== null && fils >= 1 && fils <= MAX_FILS ? { discount: { kind, value: fils }, fils: Math.min(fils, base) } : null;
}

export function DiscountDialog({ bill, line, business, owner, onApply, onClose }) {
  const current = line ? line.discount : bill.discount;
  const [kind, setKind] = useState(current?.kind ?? 'percent');
  const [text, setText] = useState(current ? (current.kind === 'percent' ? formatBp(current.value) : amountText(current.value)) : '');
  const [touched, setTouched] = useState(false);
  const input = useRef(null);
  const { base, max, limit } = discountRoom(bill, line, business, owner);
  const read = readDiscount(kind, text, base);
  // An amount over the base is refused here; read() has already capped it for the preview.
  const over = read && (kind === 'amount' ? read.discount.value > max : read.fils > max);
  const bad = !read ? t(kind === 'percent' ? 'discount.badPercent' : 'discount.badAmount') : over ? t('discount.max', { amount: formatFils(max) }) : null;
  const takes = read && !over ? read.fils : 0;
  const submit = (e) => {
    e.preventDefault();
    setTouched(true);
    if (bad) return input.current?.focus();
    return onApply(read.discount);
  };
  const help = [
    !owner && limit !== null ? t('discount.limitHelp', { pct: `${formatBp(business.cashierDiscountMaxBp ?? 0)}%`, left: formatFils(max) }) : null,
    business.pricesIncludeTax || !(business.taxRateBp > 0) ? null : t('discount.taxNote'),
  ].filter(Boolean).join(' ');
  return (
    <Dialog title={line ? t('discount.titleLine', { name: line.name }) : t('discount.titleBill')} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit} noValidate>
        <div className="nx-segment" role="radiogroup" aria-label={t('discount.kind')}>
          {['percent', 'amount'].map((k) => (
            <label key={k}>
              <input className="nx-visually-hidden" type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
              {t(`discount.${k}`)}
            </label>
          ))}
        </div>
        <Field label={t(kind === 'percent' ? 'discount.percentLabel' : 'discount.amountLabel')} help={help || undefined} error={touched ? bad : null}>
          {(a) => (kind === 'percent' ? (
            <div className="nx-affix" dir="ltr">
              <input
                {...a} ref={input} className="nx-input nx-mono nx-latin" name="value" inputMode="decimal" dir="ltr" autoComplete="off" data-autofocus
                value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text && setTouched(true)}
              />
              <span className="nx-affix-end">%</span>
            </div>
          ) : (
            <input
              {...a} ref={input} className="nx-input nx-mono nx-latin" name="value" inputMode="decimal" dir="ltr" autoComplete="off" data-autofocus
              value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text && setTouched(true)}
            />
          ))}
        </Field>
        <dl className="nx-dl">
          <div><dt>{t(line ? 'discount.lineBefore' : 'discount.billBefore')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(base)}</Ltr></dd></div>
          <div><dt>{t('discount.takesOff')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(-takes)}</Ltr></dd></div>
        </dl>
        <div className="nx-stack nx-gap-6" aria-live="polite">
          <p className="nx-label nx-muted">{t(line ? 'discount.lineAfter' : 'discount.billAfter')}</p>
          <Ltr className="nx-display nx-fs-36 nx-latin nx-nowrap">{formatFils(base - takes)}</Ltr>
        </div>
        <div className="nx-dialog-foot">
          {current && <button type="button" className="nx-btn nx-btn--outline" onClick={() => onApply(null)}>{t('discount.remove')}</button>}
          <CancelButton />
          <SubmitButton aria-disabled={!read || over || undefined}>{t('discount.apply')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}
