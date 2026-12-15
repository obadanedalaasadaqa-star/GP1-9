// The cash count (Extra 3, design 5): expected cash, the counted cash and the difference, then save. Owner only.
// The typed amounts live in component state only: never in localStorage or any storage (S153).
import { useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { Icon } from '../icons.jsx';
import { cashForm, cashInit } from '../lib/cash.js';
import { formatFils, formatFilsSigned, parseFils } from '../lib/money.js';
import { periodStart } from '../lib/period.js';
import { formatWhen } from '../lib/when.js';
import { Link } from '../nav.jsx';
import { ErrorCard, Field, FormError, LoadingCard, Ltr, Sent, SubmitButton, errorText, useToast } from '../ui.jsx';
import { PageHead } from './Shell.jsx';

const MAX_CASH_FILS = 100_000_000;
// null when the text is not an amount from 0 to 100,000 JD.
const amount = (text) => { const n = parseFils(text); return n !== null && n <= MAX_CASH_FILS ? n : null; };
const Fils = ({ v, signed }) => <Ltr className="nx-mono nx-latin">{signed ? formatFilsSigned(v) : formatFils(v)}</Ltr>;

function CashCard({ data, setData, from }) {
  const toast = useToast();
  const [form, dispatch] = useReducer(cashForm, null, () => cashInit(data.current, crypto.randomUUID()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const [tick, setTick] = useState(0); // bumps when the counted field should take focus
  const openingRef = useRef(null);
  const countedRef = useRef(null);
  const expectedRef = useRef(null);
  useEffect(() => { countedRef.current?.focus(); }, [tick]);
  useEffect(() => { if (form.banner) expectedRef.current?.focus(); }, [form.banner]);

  const opening = amount(form.opening);
  const counted = amount(form.counted);
  const { salesFils, refundFils } = form.current;
  const expected = opening === null ? null : opening + salesFils - refundFils;
  const diff = counted !== null && expected !== null ? counted - expected : null;
  const edit = (field) => (e) => { dispatch({ type: 'edit', field, value: e.target.value, clientId: crypto.randomUUID() }); setError(null); };
  const first = data.current.lastNumber === 0;

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setSubmitted(true);
    if (opening === null) return openingRef.current?.focus();
    if (counted === null) return countedRef.current?.focus();
    setBusy(true);
    setError(null);
    try {
      const body = { clientId: form.clientId, from, lastNumber: form.lastNumber, openingFils: opening, countedFils: counted, expectedFils: expected };
      const { count } = await api('/api/pos/cash-counts', { method: 'POST', body });
      toast(t('cash.saved', { n: count.number }));
      let fresh;
      try { fresh = await api(`/api/pos/cash-counts?from=${encodeURIComponent(from)}`); } catch {
        // The count is saved. The figures come back from the server on the next save, which checks them again.
        fresh = { counts: [count, ...data.counts].slice(0, 30), current: { ...form.current, lastNumber: count.number, openingFils: count.countedFils, salesFils: 0, refundFils: 0 } };
      }
      setData(fresh);
      dispatch({ type: 'saved', current: fresh.current, clientId: crypto.randomUUID() });
      setSubmitted(false);
      setTick((n) => n + 1);
    } catch (err) {
      if (err.status === 409 && err.body?.code === 'count_changed') dispatch({ type: 'count_changed', current: err.body.current, clientId: crypto.randomUUID() });
      else setError(errorText(err));
    }
    setBusy(false);
    return undefined;
  };

  const banner = form.banner === 'changed' ? t('cash.changed', { amount: `\u2066${formatFils(expected ?? 0)}\u2069` })
    : form.banner === 'changedCount' ? t('cash.changedCount', { amount: `\u2066${formatFils(form.current.openingFils)}\u2069` }) : null;
  return (
    <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-640" aria-labelledby="cash-h">
      <h2 id="cash-h" className="nx-label">{t('cash.section')}</h2>
      <form className="nx-stack nx-gap-16" onSubmit={submit} noValidate>
        <Field label={t('cash.opening')} help={t(first ? 'cash.openingFirst' : 'cash.openingHelp')} error={submitted && opening === null ? t('cash.badAmount') : null}>
          {(a) => <input {...a} ref={openingRef} className="nx-input nx-mono nx-latin" name="opening" inputMode="decimal" dir="ltr" autoComplete="off" value={form.opening} onChange={edit('opening')} />}
        </Field>
        <dl className="nx-dl">
          <div><dt>{t('cash.sales')}</dt><dd><Fils v={salesFils} /></dd></div>
          <div><dt>{t('cash.refunds')}</dt><dd><Fils v={-refundFils} /></dd></div>
        </dl>
        <hr className="nx-rule" />
        <div className="nx-stack nx-gap-6">
          <p className="nx-label nx-muted">{t('cash.expected')}</p>
          <p ref={expectedRef} tabIndex={-1} className="nx-display nx-fs-36 nx-latin nx-nowrap">{expected === null ? '—' : <Ltr>{formatFils(expected)}</Ltr>}</p>
        </div>
        <Field label={t('cash.counted')} help={t('cash.countedHelp')} error={submitted && counted === null ? t('cash.badAmount') : null}>
          {(a) => <input {...a} ref={countedRef} className="nx-input nx-mono nx-latin" name="counted" inputMode="decimal" dir="ltr" autoComplete="off" value={form.counted} onChange={edit('counted')} />}
        </Field>
        <div className="nx-stack nx-gap-6" aria-live="polite">
          <p className="nx-label nx-muted">{t('cash.diff')}</p>
          {diff === null ? <p className="nx-help">{t('cash.diffEmpty')}</p> : (
            <>
              <Ltr className="nx-display nx-fs-36 nx-latin nx-nowrap">{formatFilsSigned(diff)}</Ltr>
              <p className="nx-fs-15">{diff < 0 ? t('cash.short', { amount: formatFils(-diff) }) : diff > 0 ? t('cash.over', { amount: formatFils(diff) }) : t('cash.match')}</p>
            </>
          )}
        </div>
        {banner && <p className="nx-banner" role="alert"><Icon name="alert" />{banner}</p>}
        <FormError text={error} />
        <div className="nx-stack nx-gap-6">
          <div><SubmitButton busy={busy} aria-disabled={busy || opening === null || counted === null || undefined}>{t('cash.save')}</SubmitButton></div>
          <p className="nx-help">{t('cash.saveHelp')}</p>
        </div>
      </form>
    </section>
  );
}

export function Cash({ session }) {
  const [from] = useState(() => periodStart('today').toISOString()); // only used by the very first count
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = () => {
    setError(null);
    api(`/api/pos/cash-counts?from=${encodeURIComponent(from)}`).then(setData, setError);
  };
  useEffect(load, []);

  const back = <Link to="/pos/dashboard" className="nx-link nx-fs-14"><Icon name="back" />{t('dash.title')}</Link>;
  const since = data && t(data.current.lastNumber === 0 ? 'cash.sinceFirst' : 'cash.since', { when: formatWhen(data.current.sinceAt) });
  return (
    <>
      {back}
      <PageHead title={t('cash.title')} business={session.business} count={since} />
      {error && <ErrorCard error={error} onRetry={load} />}
      {!data && !error && <LoadingCard />}
      {data && <CashCard data={data} setData={setData} from={from} />}
      {data && (
        <section className="nx-card nx-card--flush" role="region" tabIndex={0} aria-labelledby="cash-history">
          <h2 id="cash-history" className="nx-label nx-pad-22">{t('cash.history')}</h2>
          {data.counts.length === 0 ? (
            <div className="nx-stack nx-gap-8 nx-pad-22">
              <p className="nx-display nx-fs-18">{t('cash.empty')}</p>
              <p className="nx-fs-13 nx-muted">{t('cash.emptyHelp')}</p>
            </div>
          ) : (
            <table className="nx-table">
              <thead>
                <tr className="nx-label">
                  <th scope="col">{t('bills.colNo')}</th>
                  <th scope="col">{t('refunds.colDate')}</th>
                  <th scope="col">{t('bills.colCashier')}</th>
                  <th scope="col" className="nx-end">{t('cash.colOpening')}</th>
                  <th scope="col" className="nx-end">{t('cash.colExpected')}</th>
                  <th scope="col" className="nx-end">{t('cash.colCounted')}</th>
                  <th scope="col" className="nx-end">{t('cash.colDiff')}</th>
                </tr>
              </thead>
              <tbody>
                {data.counts.map((c) => (
                  <tr key={c.id}>
                    <td className="nx-nowrap"><Ltr className="nx-mono nx-latin nx-w600">#{c.number}</Ltr></td>
                    <td className="nx-nowrap"><span className="nx-mono nx-latin nx-fs-13">{formatWhen(c.createdAt)}</span></td>
                    <td className="nx-fs-14"><span className="nx-clip" title={c.staffName}><Sent>{c.staffName}</Sent></span></td>
                    <td className="nx-end nx-nowrap">
                      <Fils v={c.openingFils} />
                      {c.suggestedOpeningFils !== null && c.suggestedOpeningFils !== c.openingFils && (
                        <p className="nx-mono nx-fs-13 nx-muted">{t('cash.openingWas', { amount: `⁦${formatFils(c.suggestedOpeningFils)}⁩` })}</p>
                      )}
                    </td>
                    <td className="nx-end nx-nowrap"><Fils v={c.expectedFils} /></td>
                    <td className="nx-end nx-nowrap"><Fils v={c.countedFils} /></td>
                    <td className="nx-end nx-nowrap"><Fils v={c.differenceFils} signed /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </>
  );
}
