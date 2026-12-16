// Bills (design §3): the paged list and one bill's detail with Reprint.
import { useEffect, useReducer, useRef, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { rewardLabel } from './Redeem.jsx';
import { formatFils, formatSigned } from '../lib/money.js';
import { initialList, listReducer } from '../lib/paging.js';
import { formatTime, formatWhen } from '../lib/when.js';
import { filsCell, toCsv } from '../lib/csvOut.js';
import { toLatinDigits } from '../lib/digits.js';
import { CancelButton, Dialog, ErrorCard, Field, FormError, LoadingCard, Ltr, Sent, Spinner, SubmitButton, errorText, useToast } from '../ui.jsx';
import { PageHead } from './Shell.jsx';
import { PrintBill, printNow } from './PrintBill.jsx';
import { REASONS, Refund } from './Refund.jsx';

// A bill that was paid, even if it has been refunded since.
const PAID = ['paid', 'partly_refunded', 'refunded'];
const methodText = (m) => (m === 'cash' ? t('pay.cash') : m === 'card' ? t('pay.card') : '');

// An open reward bill reads by what the customer did; a declined one is cancelled with a reason.
const statusKey = (b) => (b.status === 'open' ? { pending: 'bills.waiting', expired: 'bills.expired', approved: 'bills.approvedOpen' }[b.approval] ?? 'bills.waiting'
  : b.status === 'cancelled' ? (b.approval === 'declined' ? 'bills.declined' : 'bills.cancelled')
    : b.status === 'partly_refunded' ? 'bills.partlyRefunded' : b.status === 'refunded' ? 'bills.refunded' : 'bills.paid');

function Badges({ b }) {
  return (
    <>
      <span className="nx-badge">{t(statusKey(b))}</span>
      {PAID.includes(b.status) && b.reward && <> <span className="nx-badge">{t('bills.reward')}</span></>}
      {PAID.includes(b.status) && (b.customerAttached
        ? <> <span className="nx-badge">{t('bills.sentApp')}</span></>
        : b.claimed ? <> <span className="nx-badge">{t('bills.claimed')}</span></>
          : b.claimable ? <> <span className="nx-badge">{t('bills.claimQr')}</span></> : null)}
    </>
  );
}

// A local day ('YYYY-MM-DD') as the server's bounds=<from>,<to>: this midnight to the next.
const dayBounds = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return `${new Date(y, m - 1, d).toISOString()},${new Date(y, m - 1, d + 1).toISOString()}`;
};

const localYmd = (d) => d.toLocaleDateString('en-CA');
const DAY = 86_400_000;

// The sales export (Extra 3, design 6): sale and refund rows as a CSV the till builds itself, so it has the local time and the language.
function ExportDialog({ onClose }) {
  const toast = useToast();
  const today = new Date();
  const [from, setFrom] = useState(() => localYmd(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(() => localYmd(today));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [rangeError, setRangeError] = useState(null);
  const [none, setNone] = useState(false);
  const fromRef = useRef(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNone(false);
    const days = from && to ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) : null;
    const bad = days === null || days < 0 ? t('export.badRange') : days > 399 ? t('export.tooLong') : null;
    setRangeError(bad);
    if (bad) return fromRef.current?.focus();
    setBusy(true);
    try {
      const { rows } = await api(`/api/pos/sales-export?bounds=${encodeURIComponent(dayBounds(from).split(',')[0] + ',' + dayBounds(to).split(',')[1])}`);
      if (rows.length === 0) { setNone(true); setBusy(false); return undefined; }
      const money = (n) => (n == null ? '' : filsCell(n));
      const col = (k) => t(`export.col.${k}`);
      const head = ['type', 'bill', 'date', 'time', 'cashier', 'payment', 'includesTax', 'subtotal', 'discount', 'tax', 'reward', 'total'].map(col);
      const body = rows.map((r) => [
        t(r.type === 'sale' ? 'export.sale' : 'export.refund'), r.number, localYmd(new Date(r.createdAt)), formatTime(r.createdAt), r.staffName, methodText(r.paymentMethod),
        r.pricesIncludeTax == null ? '' : t(r.pricesIncludeTax ? 'export.yes' : 'export.no'),
        money(r.subtotalFils), money(r.saleDiscountFils), money(r.taxFils), money(r.rewardFils), money(r.totalFils),
      ]);
      const url = URL.createObjectURL(new Blob([toCsv([head, ...body])], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `nexus-sales-${from}-to-${to}.csv`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast(t('export.done', { n: rows.length }));
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
    return undefined;
  };
  return (
    <Dialog title={t('bills.export')} onClose={onClose} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit} noValidate>
        <p className="nx-help">{t('export.help')}</p>
        <div className="nx-form-card"><div className="nx-pair">
          <Field label={t('export.from')} error={rangeError}>
            {(a) => <input {...a} ref={fromRef} className="nx-input" name="from" type="date" dir="ltr" required max={localYmd(today)} value={from} data-autofocus onChange={(e) => setFrom(e.target.value)} />}
          </Field>
          <Field label={t('export.to')}>
            {(a) => <input {...a} className="nx-input" name="to" type="date" dir="ltr" required max={localYmd(today)} value={to} onChange={(e) => setTo(e.target.value)} />}
          </Field>
        </div></div>
        <div>
          <p className="nx-help">{t('export.notTax')}</p>
          <p className="nx-help nx-status" role="status">{none ? t('export.empty') : ''}</p>
        </div>
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <CancelButton disabled={busy} />
          <SubmitButton busy={busy}>{t('export.download')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

export function Bills({ session }) {
  const owner = session.staff.role === 'owner';
  const [list, dispatch] = useReducer(listReducer, initialList);
  const reqRef = useRef(0);
  const [number, setNumber] = useState('');
  const [date, setDate] = useState('');
  const filter = useRef({ number: '', date: '' }); // what the list shows; "Load more" and "Try again" keep it
  const numberRef = useRef(null);
  const [exporting, setExporting] = useState(false);

  const load = (append) => {
    const req = ++reqRef.current;
    dispatch({ type: 'start', req, append });
    const q = new URLSearchParams();
    if (append) q.set('cursor', list.nextCursor);
    if (filter.current.number) q.set('number', filter.current.number);
    if (filter.current.date) q.set('bounds', dayBounds(filter.current.date));
    const qs = q.toString();
    api(`/api/pos/bills${qs ? `?${qs}` : ''}`).then(
      (d) => dispatch({ type: 'done', req, data: { items: d.bills, nextCursor: d.nextCursor, total: null } }),
      (error) => dispatch({ type: 'fail', req, error }),
    );
  };
  useEffect(() => load(false), []);

  const find = (e) => {
    e.preventDefault();
    filter.current = { number, date };
    load(false);
  };
  const clear = () => {
    setNumber('');
    setDate('');
    filter.current = { number: '', date: '' };
    load(false);
    numberRef.current?.focus();
  };

  const { items, nextCursor, loading, error } = list;
  const first = loading && items.length === 0;
  const filtered = !!(filter.current.number || filter.current.date);
  return (
    <>
      <PageHead
        title={t('bills.title')} business={session.business}
        button={owner && <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => setExporting(true)}>{t('bills.export')}</button>}
      />
      {exporting && <ExportDialog onClose={() => setExporting(false)} />}
      <search>
        <form className="nx-find" onSubmit={find}>
          <Field label={t('bills.number')}>
            {(a) => (
              <input
                {...a} ref={numberRef} className="nx-input nx-mono nx-latin" name="number" inputMode="numeric" maxLength={9} dir="ltr" autoComplete="off"
                enterKeyHint="search" value={number} onChange={(e) => setNumber(toLatinDigits(e.target.value).replace(/\D/g, ''))}
              />
            )}
          </Field>
          <Field label={t('bills.date')}>
            {(a) => <input {...a} className="nx-input" name="date" type="date" dir="ltr" max={new Date().toLocaleDateString('en-CA')} value={date} onChange={(e) => setDate(e.target.value)} />}
          </Field>
          <SubmitButton busy={loading}>{t('bills.find')}</SubmitButton>
          <button type="button" className="nx-btn nx-btn--outline" onClick={clear}>{t('bills.clear')}</button>
        </form>
      </search>
      {first && <LoadingCard />}
      {error && items.length === 0 && <ErrorCard error={error} onRetry={() => load(false)} />}
      {!first && !(error && items.length === 0) && (
        <div className="nx-card nx-card--flush" aria-busy={loading || undefined}>
          {items.length === 0 ? (
            filtered ? (
              <div className="nx-stack nx-gap-8 nx-pad-22" role="status">
                <p className="nx-display nx-fs-18">{t('bills.noMatch')}</p>
                <p className="nx-fs-13 nx-muted">{t(owner ? 'bills.noMatchHelp' : 'bills.noMatchCashier')}</p>
              </div>
            ) : (
              <div className="nx-stack nx-gap-8 nx-pad-22">
                <p className="nx-display nx-fs-18">{t('bills.empty')}</p>
                <p className="nx-fs-13 nx-muted">{t('bills.emptyHelp')}</p>
                <div><Link to="/pos/sell" className="nx-btn nx-btn--outline nx-btn--compact">{t('bills.goSell')}</Link></div>
              </div>
            )
          ) : (
            <table className="nx-table">
              <thead>
                <tr className="nx-label">
                  <th scope="col">{t('bills.colNo')}</th>
                  <th scope="col">{t('bills.colTime')}</th>
                  {owner && <th scope="col">{t('bills.colCashier')}</th>}
                  <th scope="col" className="nx-end">{t('bills.colTotal')}</th>
                  <th scope="col">{t('bills.colPayment')}</th>
                  <th scope="col">{t('bills.colStatus')}</th>
                  <td aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                {items.map((b) => (
                  <tr key={b.id} className="nx-row-link">
                    <td className="nx-nowrap"><Link to={`/pos/bills/${b.id}`} className="nx-w600"><Ltr className="nx-mono nx-latin">#{b.number}</Ltr></Link></td>
                    <td className="nx-nowrap"><span className="nx-mono nx-latin nx-fs-13">{formatWhen(b.createdAt)}</span></td>
                    {owner && <td className="nx-fs-14"><Sent>{b.staffName}</Sent></td>}
                    <td className="nx-end nx-nowrap">
                      <Ltr className="nx-mono nx-latin">{formatFils(b.totalFils)}</Ltr>
                      {b.refundedFils > 0 && <p className="nx-mono nx-latin nx-fs-13 nx-muted">{t('bills.refundedLine', { amount: `\u2066${formatFils(-b.refundedFils)}\u2069` })}</p>}
                    </td>
                    <td className="nx-fs-14">{methodText(b.paymentMethod)}</td>
                    <td><Badges b={b} /></td>
                    <td className="nx-muted"><Icon name="chevron" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {error && items.length > 0 && <ErrorCard error={error} onRetry={() => load(true)} />}
      {nextCursor && !error && (
        <div className="nx-center nx-row">
          <button type="button" className="nx-btn nx-btn--outline" aria-disabled={loading || undefined} onClick={() => !loading && load(true)}>
            {loading && <Spinner small />}{t('catalogue.loadMore')}
          </button>
        </div>
      )}
    </>
  );
}

// What happened to the receipt: shared by Sell's Paid state and Bill detail.
export function ReceiptStatus({ bill, businessStatus, detail }) {
  if (bill.status === 'cancelled') return null;
  if (bill.receiptSent) {
    return <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14"><Icon name="check" /><Sent>{t('paid.sent', { name: bill.customer?.firstName ?? '', n: bill.pointsEarned ?? 0 })}</Sent></p>;
  }
  if (bill.claimed) return <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14"><Icon name="check" />{t('bill.claimed')}</p>;
  if (bill.claimCode) {
    if (!detail) return <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14"><Icon name="check" />{t('paid.claimQr')}</p>;
    return (
      <div className="nx-stack nx-gap-6">
        <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14"><Icon name="clock" />{t('bill.notClaimed')}</p>
        <p className="nx-label nx-muted">{t('bill.claimCode')}</p>
        <Ltr className="nx-mono nx-latin nx-fs-18 nx-select-all">{bill.claimCode}</Ltr>
        {bill.claimUntil && <p className="nx-fs-13 nx-muted">{t('bill.claimUntil', { date: formatWhen(bill.claimUntil) })}</p>}
        <p className="nx-fs-13 nx-muted">{t('bill.claimHelp')}</p>
      </div>
    );
  }
  const pending = businessStatus !== 'active';
  return (
    <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14">
      <Icon name="clock" />{detail ? t(pending ? 'bill.noReceipt' : 'bill.notClaimable') : t('msg.pending')}
    </p>
  );
}

const openLine = { pending: 'bill.waitingLine', expired: 'bill.expiredLine', approved: 'bill.approvedLine' };
const openIcon = { pending: 'clock', expired: 'alert', approved: 'check' };

function CancelOpen({ id, onKeep, onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { bill } = await api(`/api/pos/bills/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      toast(t('bill.cancelled', { n: bill.number }));
      onDone(bill);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('cancel.title')} onClose={onKeep} busy={busy}>
      <div className="nx-stack nx-gap-16">
        <p>{t('bill.cancelBody')}</p>
        {error && <p className="nx-error"><Icon name="alert" size={18} />{error}</p>}
        <div className="nx-dialog-foot">
          <button type="button" className="nx-btn nx-btn--outline" data-autofocus disabled={busy} onClick={(e) => e.currentTarget.closest('dialog').close()}>{t('cancel.keep')}</button>
          <button type="button" className="nx-btn nx-btn--danger" aria-disabled={busy || undefined} onClick={go}>{busy && <Spinner small />}{t('sell.cancelBill')}</button>
        </div>
      </div>
    </Dialog>
  );
}

export function BillDetail({ id, session }) {
  const owner = session.staff.role === 'owner';
  const [bill, setBill] = useState(null);
  const [error, setError] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const load = () => {
    setError(null);
    api(`/api/pos/bills/${encodeURIComponent(id)}`).then((d) => setBill(d.bill), setError);
  };
  useEffect(load, [id]);
  useEffect(() => {
    if (bill) document.title = `${t('bill.title', { n: bill.number })} · ${session.business.name} · ${t('app.title')}`;
  }, [bill]);

  const back = <Link to="/pos/bills" className="nx-link nx-fs-14"><Icon name="back" />{t('bills.title')}</Link>;
  if (error) return <>{back}<ErrorCard error={error} onRetry={load} /></>;
  if (!bill) return <>{back}<LoadingCard /></>;

  const cancelled = bill.status === 'cancelled';
  const open = bill.status === 'open';
  const paid = PAID.includes(bill.status);
  const canRefund = owner && (bill.status === 'paid' || bill.status === 'partly_refunded');
  const cash = bill.paymentMethod === 'cash';
  const name = bill.customer?.firstName ?? '';
  return (
    <>
      {back}
      <div className="nx-stack nx-gap-6">
        <h1 className="nx-display nx-fs-36">
          {t('bill.title', { n: bill.number })} <Badges b={{ status: bill.status, approval: bill.approval, reward: bill.reward, customerAttached: bill.receiptSent, claimed: bill.claimed, claimable: !!bill.claimCode }} />
        </h1>
        <p className="nx-mono nx-fs-13 nx-muted">{formatWhen(bill.createdAt)}</p>
      </div>
      {open && <div><button type="button" className="nx-btn nx-btn--outline" onClick={() => setConfirm(true)}>{t('sell.cancelBill')}</button></div>}
      {paid && (
        <div className="nx-row nx-gap-12">
          <button type="button" className="nx-btn" onClick={printNow}><Icon name="printer" />{t('bill.reprint')}</button>
          {canRefund && <button type="button" className="nx-btn nx-btn--outline" onClick={() => setRefunding(true)}>{t('bill.refund')}</button>}
        </div>
      )}
      <div className="nx-two">
        <section className="nx-card nx-card--flush" aria-labelledby="bill-items">
          <p id="bill-items" className="nx-label nx-pad-22">{t('bill.items')}</p>
          <table className="nx-table">
            <thead>
              <tr className="nx-label">
                <th scope="col">{t('bill.colItem')}</th>
                <th scope="col" className="nx-end">{t('bill.colQty')}</th>
                <th scope="col" className="nx-end">{t('bill.colPrice')}</th>
                <th scope="col" className="nx-end">{t('bills.colTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {bill.lines.map((l) => (
                <tr key={l.position} className={l.voided ? 'nx-voided' : undefined}>
                  <td>
                    {l.kind === 'credit'
                      ? <span className="nx-w600">{t('reward.creditLine')}</span>
                      : <span className="nx-w600"><Sent>{l.name}</Sent></span>}
                    {l.voided && <> <span className="nx-badge">{t('sell.voided')}</span></>}
                    {l.serial && <p className="nx-mono nx-latin nx-fs-13"><Ltr>{l.serial}</Ltr></p>}
                    {l.itemDiscountFils > 0 && <p className="nx-mono nx-fs-13 nx-muted">{t('bill.lineDiscount', { amount: `\u2066${formatFils(-l.itemDiscountFils)}\u2069` })}</p>}
                  </td>
                  <td className="nx-end nx-nowrap">
                    <Ltr className="nx-mono nx-latin">{l.kind === 'credit' ? 1 : l.qty}</Ltr>
                    {owner && l.kind !== 'credit' && l.maxQty > l.qty && <p className="nx-mono nx-fs-13 nx-muted">{t('sell.wasQty', { n: l.maxQty })}</p>}
                    {l.kind !== 'credit' && l.refundedQty > 0 && <p className="nx-mono nx-latin nx-fs-13 nx-muted"><Ltr>{t('bill.refundedQty', { n: l.refundedQty })}</Ltr></p>}
                  </td>
                  <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatFils(l.unitPriceFils)}</Ltr></td>
                  <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatFils(l.lineTotalFils)}</Ltr></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="nx-card nx-stack nx-gap-12" aria-label={t('bill.payment')}>
          {cancelled ? (
            <>
              <p className="nx-w600">{t('bills.cancelled')}</p>
              {bill.approval === 'declined' && <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14"><Icon name="alert" />{t('bill.declinedLine', { name })}</p>}
            </>
          ) : (
            <>
              <dl className="nx-dl">
                {(bill.saleDiscountFils > 0 || (!bill.pricesIncludeTax && bill.taxFils > 0)) && (
                  <div><dt>{t('sell.subtotal')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(bill.subtotalFils)}</Ltr></dd></div>
                )}
                {bill.saleDiscountFils > 0 && <div><dt>{t('sell.discount')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(-bill.saleDiscountFils)}</Ltr></dd></div>}
                {bill.taxFils > 0 && <div><dt>{t(bill.pricesIncludeTax ? 'sell.taxIncluded' : 'sell.tax')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(bill.taxFils)}</Ltr></dd></div>}
                {bill.discountFils > 0 && <div><dt>{t('reward.creditLine')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(-bill.discountFils)}</Ltr></dd></div>}
                <div><dt>{t('bills.colTotal')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(bill.totalFils)}</Ltr></dd></div>
                {bill.refundedFils > 0 && <>
                  <div><dt>{t('bill.refundedRow')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(-bill.refundedFils)}</Ltr></dd></div>
                  <div><dt>{t('bill.netPaid')}</dt><dd><Ltr className="nx-mono nx-latin nx-w700">{formatFils(bill.totalFils - bill.refundedFils)}</Ltr></dd></div>
                </>}
                {bill.reward && <div><dt>{t('bill.reward')}</dt><dd><Sent>{rewardLabel(bill.reward)}</Sent></dd></div>}
                {bill.loyaltySpent > 0 && <div><dt>{t('bill.pointsUsed')}</dt><dd><Ltr className="nx-mono nx-latin">{formatSigned(-bill.loyaltySpent)}</Ltr></dd></div>}
                {paid && bill.loyaltyEarned > 0 && <div><dt>{t(bill.customer ? 'bill.pointsEarned' : 'bill.pointsClaim')}</dt><dd><Ltr className="nx-mono nx-latin">{formatSigned(bill.loyaltyEarned)}</Ltr></dd></div>}
                {paid && <div><dt>{t('bill.payment')}</dt><dd>{methodText(bill.paymentMethod)}</dd></div>}
                {cash && <div><dt>{t('bill.received')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(bill.tenderedFils)}</Ltr></dd></div>}
                {cash && <div><dt>{t('bill.change')}</dt><dd><Ltr className="nx-mono nx-latin">{formatFils(bill.changeFils)}</Ltr></dd></div>}
                {owner && <div><dt>{t('bill.cashier')}</dt><dd><Sent>{bill.staffName}</Sent></dd></div>}
                <div><dt>{t('sell.customer')}</dt><dd>{bill.customer ? <Sent>{bill.customer.firstName}</Sent> : t('sell.noCustomer')}</dd></div>
              </dl>
              {paid && <><hr className="nx-rule" /><ReceiptStatus bill={bill} businessStatus={session.business.status} detail /></>}
              {open && (
                <>
                  <hr className="nx-rule" />
                  <p className="nx-row nx-gap-8 nx-no-wrap nx-fs-14">
                    <Icon name={openIcon[bill.approval] ?? 'clock'} />
                    <span>{t(openLine[bill.approval] ?? 'bill.waitingLine', { name, time: formatWhen(bill.approvalUntil) })}</span>
                  </p>
                </>
              )}
            </>
          )}
        </section>
      </div>
      {bill.refunds.length > 0 && (
        <section className="nx-card nx-card--flush" role="region" tabIndex={0} aria-labelledby="bill-refunds">
          <h2 id="bill-refunds" className="nx-label nx-pad-22">{t('refunds.title')}</h2>
          <table className="nx-table">
            <thead>
              <tr className="nx-label">
                <th scope="col">{t('refunds.colDate')}</th>
                {owner && <th scope="col">{t('refunds.colBy')}</th>}
                <th scope="col">{t('refunds.colItems')}</th>
                <th scope="col">{t('refund.reason')}</th>
                {owner && <th scope="col" className="nx-end">{t('refunds.colPoints')}</th>}
                <th scope="col" className="nx-end">{t('refunds.colAmount')}</th>
              </tr>
            </thead>
            <tbody>
              {bill.refunds.map((r) => (
                <tr key={r.id}>
                  <td className="nx-nowrap"><span className="nx-mono nx-latin nx-fs-13">{formatWhen(r.createdAt)}</span></td>
                  {owner && <td className="nx-fs-14"><Sent>{r.staffName}</Sent></td>}
                  <td className="nx-fs-14">
                    {r.lines.map((l) => <p key={l.position}><Sent>{l.name}</Sent> × <Ltr className="nx-mono nx-latin">{l.qty}</Ltr></p>)}
                  </td>
                  <td className="nx-fs-14">{REASONS.includes(r.reason) ? t(`refund.reason.${r.reason}`) : <span className="nx-muted">—</span>}</td>
                  {owner && (
                    <td className="nx-end nx-nowrap">
                      {bill.receiptSent || bill.claimed ? <Ltr className="nx-mono nx-latin">{formatSigned(r.loyaltyDelta)}</Ltr> : <span className="nx-muted">—</span>}
                    </td>
                  )}
                  <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatFils(-r.amountFils)}</Ltr></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {paid && <PrintBill business={session.business} bill={bill} />}
      {refunding && <Refund bill={bill} onClose={() => setRefunding(false)} onDone={(b) => { setBill(b); setRefunding(false); }} />}
      {confirm && <CancelOpen id={bill.id} onKeep={() => setConfirm(false)} onDone={(b) => { setBill(b); setConfirm(false); }} />}
    </>
  );
}
