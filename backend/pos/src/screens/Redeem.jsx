// Using points at the till (Phase 18, design §2): the reward dialog and the waiting panel.
// The Sell screen owns the bill and the requests; these two only draw and report.
import { useEffect, useState } from 'react';
import { t } from '../i18n/index.js';
import { Icon } from '../icons.jsx';
import { formatFils } from '../lib/money.js';
import { rewardState } from '../lib/loyalty.js';
import { Dialog, FormError, Ltr, Sent, Spinner, SubmitButton, rich } from '../ui.jsx';

/** "2.000 JD off" or "Milk free", as text. */
export const rewardLabel = (r) => (r.kind === 'credit'
  ? t('loyalty.creditOff', { value: formatFils(r.valueFils) })
  : t('loyalty.itemFree', { item: r.item?.name ?? r.itemName ?? '' }));

// Whole seconds left until [iso], re-read every second. Plain text, never announced.
export function useSecondsLeft(iso) {
  const left = () => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 1000));
  const [s, setS] = useState(left);
  useEffect(() => {
    setS(left());
    const id = setInterval(() => setS(left()), 1000);
    return () => clearInterval(id);
  }, [iso]);
  return s;
}

export const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function RewardDialog({ rewards, customer, lines, nets, grossFils, business, onClose, onSend }) {
  const [sel, setSel] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const rows = rewards.map((r) => ({ r, state: rewardState(r, { points: customer.points, lines, nets, grossFils, business }) }));
  const first = rows.find((x) => x.state === 'ok')?.r.id;
  const reason = ({ r, state }) => (state === 'short'
    ? t('reward.short', { n: r.pointsCost - customer.points })
    : state === 'item_missing' ? t('reward.itemMissing', { item: r.item?.name ?? '' })
      : state === 'too_big' ? t('reward.tooBig') : state === 'no_value' ? t('reward.noValue') : null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !sel) return;
    setBusy(true);
    setError(null);
    const err = await onSend(rows.find((x) => x.r.id === sel).r);
    if (err) { setError(err); setBusy(false); }
  };
  return (
    <Dialog title={t('reward.title')} onClose={onClose} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <p className="nx-fs-14 nx-muted">{t('reward.intro', { name: customer.firstName, n: customer.points })}</p>
        <fieldset className="nx-stack nx-gap-8">
          <legend className="nx-label nx-muted">{t('reward.legend')}</legend>
          {rows.map((x) => (
            <label key={x.r.id} className="nx-reward">
              <input type="radio" name="reward" value={x.r.id} disabled={busy || x.state !== 'ok'} checked={sel === x.r.id}
                data-autofocus={x.r.id === first || undefined} onChange={() => setSel(x.r.id)} />
              <span className="nx-stack nx-gap-4">
                <span className="nx-w700 nx-fs-15"><bdi>{rewardLabel(x.r)}</bdi></span>
                {reason(x) && <span className="nx-fs-13 nx-muted">{reason(x)}</span>}
              </span>
              <span className="nx-mono nx-fs-15 nx-w700"><Ltr>{x.r.pointsCost}</Ltr> <span className="nx-fs-13 nx-muted nx-nowrap">{t('loyalty.pointsSuffix')}</span></span>
            </label>
          ))}
        </fieldset>
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <button type="button" className="nx-btn nx-btn--outline" disabled={busy} data-autofocus={!first || undefined}
            onClick={(e) => e.currentTarget.closest('dialog').close()}>{t('pay.back')}</button>
          <SubmitButton busy={busy} aria-disabled={busy || !sel || undefined}>{t('reward.send')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

// The card between the hint and the lines while the customer decides, then once they approved.
export function WaitingPanel({ name, until, approved, slow, busy, onCancel }) {
  const left = useSecondsLeft(until);
  return (
    <section className="nx-card nx-wait" role="group" aria-labelledby="wait-title">
      {approved ? <span className="nx-paid-mark"><Icon name="check" size={24} /></span> : <Spinner />}
      <div className="nx-stack nx-gap-4">
        <h2 id="wait-title" className="nx-w700 nx-fs-15">{approved ? rich('wait.approved', { name: <Sent>{name}</Sent> }) : rich('wait.title', { name: <Sent>{name}</Sent> })}</h2>
        <p className="nx-fs-13 nx-muted">{approved ? t('wait.approvedHelp') : t('wait.help')}</p>
        {slow && <p className="nx-fs-13 nx-muted nx-row nx-gap-6"><Icon name="alert" size={16} />{t('wait.slow')}</p>}
      </div>
      <div className="nx-stack nx-gap-8 nx-wait-end">
        {!approved && (
          <>
            <p className="nx-label nx-muted">{t('wait.timeLeft')}</p>
            {left > 0
              ? <time role="timer" dateTime={`PT${left}S`} className="nx-mono nx-latin nx-fs-22"><Ltr>{clock(left)}</Ltr></time>
              : <p className="nx-fs-13">{t('wait.timeUp')}</p>}
          </>
        )}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-disabled={busy || undefined} onClick={() => !busy && onCancel()}>{t('wait.cancel')}</button>
      </div>
    </section>
  );
}
