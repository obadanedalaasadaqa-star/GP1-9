// Loyalty (owner, Phase 18 design §2.1): the earn rule and the rewards customers can spend points on.
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { Icon } from '../icons.jsx';
import { toLatinDigits } from '../lib/digits.js';
import { formatFils, parseFils } from '../lib/money.js';
import { Dialog, CancelButton, ErrorCard, Field, FormError, LoadingCard, Ltr, Sent, SubmitButton, errorText, useToast } from '../ui.jsx';
import { rewardLabel } from './Redeem.jsx';
import { PageHead } from './Shell.jsx';

const wholeNumber = (s) => (/^\d{1,7}$/.test(toLatinDigits(s).trim()) ? Number(toLatinDigits(s).trim()) : null);

function EarnRule({ business, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ points: String(business.loyaltyEarnPoints), per: String(business.loyaltyEarnPerJd) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const points = wholeNumber(f.points);
  const per = wholeNumber(f.per);
  const valid = points !== null && points <= 1000 && per !== null && per >= 1 && per <= 1000;
  const changed = f.points.trim() !== String(business.loyaltyEarnPoints) || f.per.trim() !== String(business.loyaltyEarnPerJd);
  const example = valid ? Math.floor(7500 / (per * 1000)) * points : 0;
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !valid || !changed) return;
    setBusy(true);
    setError(null);
    try {
      const data = await api('/api/pos/business', { method: 'PATCH', body: { loyaltyEarnPoints: points, loyaltyEarnPerJd: per } });
      toast(t('loyalty.ruleSaved'));
      onSaved(data.business);
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };
  const on = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.value }));
  return (
    <section className="nx-card nx-stack nx-gap-16 nx-w-640" aria-labelledby="earn-h">
      <h2 id="earn-h" className="nx-display nx-fs-18">{t('loyalty.earnTitle')}</h2>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <div className="nx-pair">
          <Field label={t('loyalty.earnPoints')}>
            {(a) => (
              <div className="nx-affix" dir="ltr">
                <input {...a} className="nx-input nx-mono nx-latin" required inputMode="numeric" dir="ltr" autoComplete="off" value={f.points} onChange={on('points')} />
                <span className="nx-affix-end nx-fs-13">{t('loyalty.pointsSuffix')}</span>
              </div>
            )}
          </Field>
          <Field label={t('loyalty.earnPer')}>
            {(a) => (
              <div className="nx-affix" dir="ltr">
                <input {...a} aria-describedby={[a['aria-describedby'], `${a.id}-unit`].filter(Boolean).join(' ')} className="nx-input nx-mono nx-latin" required inputMode="numeric" dir="ltr" autoComplete="off" value={f.per} onChange={on('per')} />
                <span id={`${a.id}-unit`} className="nx-affix-end nx-fs-13">{t('form.jd')}</span>
              </div>
            )}
          </Field>
        </div>
        <p className="nx-help">{t('loyalty.earnHelp')}</p>
        <p className="nx-fs-14" aria-live="polite">{valid && example > 0 ? t('loyalty.example', { n: example }) : t('loyalty.exampleOff')}</p>
        <FormError text={error} />
        <div><SubmitButton busy={busy} className="nx-btn nx-btn--outline nx-btn--compact" aria-disabled={busy || !valid || !changed || undefined}>{t('loyalty.saveRule')}</SubmitButton></div>
      </form>
    </section>
  );
}

// Search the catalogue and pick one item (an item reward's item).
function ItemPicker({ value, onPick }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState([]);
  useEffect(() => {
    const ctrl = new AbortController();
    const id = setTimeout(() => {
      const p = new URLSearchParams({ limit: '8' });
      if (toLatinDigits(q).trim()) p.set('q', toLatinDigits(q).trim());
      api(`/api/pos/items?${p}`, { signal: ctrl.signal }).then((d) => setList(d.items), () => {});
    }, 250);
    return () => { clearTimeout(id); ctrl.abort(); };
  }, [q]);
  if (value) {
    return (
      <div className="nx-row nx-spread nx-gap-8 nx-no-wrap">
        <span className="nx-w700"><Sent>{value.name}</Sent></span>
        <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => onPick(null)}>{t('reward.change')}</button>
      </div>
    );
  }
  return (
    <div className="nx-stack nx-gap-8">
      <input className="nx-input" type="search" aria-label={t('reward.item')} placeholder={t('reward.search')} dir="auto" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="nx-tokens">
        {list.map((it) => (
          <button key={it.id} type="button" className="nx-chip" onClick={() => onPick(it)}>
            <Sent>{it.name}</Sent> <Ltr className="nx-mono nx-latin nx-fs-13">{formatFils(it.priceFils)}</Ltr>
          </button>
        ))}
      </div>
    </div>
  );
}

function RewardDialog({ reward, onClose, onSaved }) {
  const toast = useToast();
  const editing = !!reward;
  const [kind, setKind] = useState(reward?.kind ?? 'credit');
  const [cost, setCost] = useState(reward ? String(reward.pointsCost) : '');
  const [value, setValue] = useState(reward?.valueFils ? formatFils(reward.valueFils) : '');
  const [item, setItem] = useState(reward?.item ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const pointsCost = wholeNumber(cost);
    const valueFils = parseFils(value);
    if (pointsCost === null || pointsCost < 1) return setError(t('loyalty.colPoints'));
    if (kind === 'credit' && !valueFils) return setError(t('reward.value'));
    if (kind === 'item' && !item) return setError(t('reward.chooseItem'));
    setBusy(true);
    setError(null);
    try {
      const body = editing
        ? { pointsCost, ...(kind === 'credit' ? { valueFils } : {}) }
        : { kind, pointsCost, ...(kind === 'credit' ? { valueFils } : { itemId: item.id }) };
      const d = await api(editing ? `/api/pos/rewards/${reward.id}` : '/api/pos/rewards', { method: editing ? 'PATCH' : 'POST', body });
      toast(t('common.saved'));
      onSaved(d.reward);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
    return undefined;
  };
  return (
    <Dialog title={t(editing ? 'reward.editTitle' : 'reward.addTitle')} onClose={onClose} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        {!editing && (
          <div className="nx-segment" role="radiogroup" aria-label={t('reward.type')}>
            {['credit', 'item'].map((k) => (
              <label key={k}>
                <input className="nx-visually-hidden" type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
                {t(k === 'credit' ? 'reward.kindCredit' : 'reward.kindItem')}
              </label>
            ))}
          </div>
        )}
        <Field label={t('reward.pointsNeeded')}>
          {(a) => (
              <div className="nx-affix" dir="ltr">
                <input {...a} className="nx-input nx-mono nx-latin" inputMode="numeric" dir="ltr" autoComplete="off" data-autofocus value={cost} onChange={(e) => setCost(e.target.value)} />
                <span className="nx-affix-end nx-fs-13">{t('loyalty.pointsSuffix')}</span>
              </div>
            )}
        </Field>
        {kind === 'credit' ? (
          <Field label={t('reward.value')} help={t('reward.valueHelp')}>
            {(a) => (
              <div className="nx-affix" dir="ltr">
                <input {...a} aria-describedby={[a['aria-describedby'], `${a.id}-unit`].filter(Boolean).join(' ')} className="nx-input nx-mono nx-latin" inputMode="decimal" dir="ltr" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
                <span id={`${a.id}-unit`} className="nx-affix-end nx-fs-13">{t('form.jd')}</span>
              </div>
            )}
          </Field>
        ) : (
          <div className="nx-field">
            <p className="nx-field-label">{t('reward.item')}</p>
            <p className="nx-help">{t('reward.itemHelp')}</p>
            {editing ? <span className="nx-w700"><Sent>{item.name}</Sent></span> : <ItemPicker value={item} onPick={setItem} />}
          </div>
        )}
        {editing && <p className="nx-help">{t('reward.editHelp')}</p>}
        <FormError text={error} />
        <div className="nx-dialog-foot"><CancelButton /><SubmitButton busy={busy}>{t(editing ? 'reward.saveChanges' : 'loyalty.add')}</SubmitButton></div>
      </form>
    </Dialog>
  );
}

export function Loyalty({ session, onSaved }) {
  const toast = useToast();
  const { business } = session;
  const [rewards, setRewards] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null); // { reward? }
  const load = () => {
    setError(null);
    api('/api/pos/rewards?all=1').then((d) => setRewards(d.rewards), setError);
  };
  useEffect(load, []);
  const upsert = (r) => setRewards((l) => (l.some((x) => x.id === r.id) ? l.map((x) => (x.id === r.id ? r : x)) : [...l, r]));
  const toggle = async (r) => {
    try {
      upsert((await api(`/api/pos/rewards/${r.id}`, { method: 'PATCH', body: { active: !r.active } })).reward);
      toast(t(r.active ? 'loyalty.archivedToast' : 'loyalty.restoredToast'));
    } catch (err) {
      toast(errorText(err), false);
    }
  };
  const active = rewards?.filter((r) => r.active).length ?? 0;
  return (
    <>
      <PageHead
        title={t('loyalty.title')} business={business}
        button={<button type="button" className="nx-btn" onClick={() => setDialog({})}><Icon name="plus" />{t('loyalty.add')}</button>}
      />
      <p className="nx-fs-14 nx-muted">{t('loyalty.intro', { business: business.name })}</p>
      <EarnRule business={business} onSaved={onSaved} />
      <div className="nx-row nx-spread nx-gap-8">
        <h2 className="nx-display nx-fs-18">{t('loyalty.rewards')}</h2>
        {rewards && <p className="nx-mono nx-fs-13 nx-muted">{t('loyalty.activeCount', { n: active })}</p>}
      </div>
      {error && <ErrorCard error={error} onRetry={load} />}
      {!error && !rewards && <LoadingCard />}
      {rewards && rewards.length === 0 && (
        <div className="nx-card nx-stack nx-gap-6"><p className="nx-display nx-fs-18">{t('loyalty.empty')}</p><p className="nx-fs-13 nx-muted">{t('loyalty.emptyHelp')}</p></div>
      )}
      {rewards && rewards.length > 0 && (
        <div className="nx-card nx-card--flush">
          <table className="nx-table">
            <thead>
              <tr className="nx-label">
                <th scope="col">{t('loyalty.colReward')}</th>
                <th scope="col" className="nx-end">{t('loyalty.colPoints')}</th>
                <th scope="col">{t('loyalty.colStatus')}</th>
                <th scope="col"><span className="nx-visually-hidden">{t('staff.colActions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {rewards.map((r) => (
                <tr key={r.id} className={r.active ? undefined : 'nx-muted'}>
                  <td className="nx-w600">
                    <Sent>{rewardLabel(r)}</Sent>
                    {r.item && <p className="nx-fs-13 nx-muted">{r.item.active ? t('loyalty.itemWorth', { price: formatFils(r.item.priceFils) }) : t('loyalty.itemArchived')}</p>}
                  </td>
                  <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{r.pointsCost}</Ltr></td>
                  <td>{r.active
                    ? <span className="nx-row nx-gap-6"><Icon name="check" size={18} />{t('loyalty.active')}</span>
                    : <span className="nx-row nx-gap-6"><Icon name="dot" size={18} />{t('loyalty.archived')}</span>}</td>
                  <td>
                    <div className="nx-row nx-gap-8">
                      <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => setDialog({ reward: r })}>{t('loyalty.edit')}</button>
                      <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => toggle(r)}>{t(r.active ? 'loyalty.archive' : 'loyalty.restore')}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="nx-fs-13 nx-muted">{t('loyalty.tableHelp')}</p>
      {dialog && <RewardDialog reward={dialog.reward} onClose={() => setDialog(null)} onSaved={(r) => { upsert(r); setDialog(null); }} />}
    </>
  );
}
