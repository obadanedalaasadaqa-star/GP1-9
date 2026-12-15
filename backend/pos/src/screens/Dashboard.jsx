// The owner's dashboard (design 2): sales, loyalty, low stock, payments, cashiers and top items for a period.
// Plain tables and figures, no chart. The browser sends its own local day, week and month bounds (Q5, R7).
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { formatFils, formatInt, formatSigned } from '../lib/money.js';
import { periodStart } from '../lib/period.js';
import { formatWhen } from '../lib/when.js';
import { ErrorCard, LoadingCard, Ltr, Sent, Spinner } from '../ui.jsx';
import { PageHead } from './Shell.jsx';

const Fils = ({ v }) => <Ltr className="nx-mono nx-latin">{formatFils(v)}</Ltr>;

// A flush table card with a heading; [region] makes it a focusable scroll region.
const TableCard = ({ id, title, children }) => (
  <section className="nx-card nx-card--flush" id={id} role="region" tabIndex={0} aria-labelledby={`${id}-h`}>
    <h2 id={`${id}-h`} className="nx-label nx-pad-22">{title}</h2>
    {children}
  </section>
);

// readOnly (the admin's view of a business): no PageHead, no links to items, no Sell button.
// url(bounds) builds the API path; onData(d) gets every reply that is still wanted.
export function Dashboard({ session, readOnly = false, url = (b) => `/api/pos/dashboard?bounds=${b}`, onData }) {
  const [period, setPeriod] = useState('today');
  const [since, setSince] = useState(() => periodStart('today'));
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const reqRef = useRef(0);

  // Every call asks for [period start, now]; a late reply of an older call is dropped.
  const load = (p = period) => {
    const req = ++reqRef.current;
    const from = periodStart(p);
    setLoading(true);
    setError(null);
    api(url(encodeURIComponent(`${from.toISOString()},${new Date().toISOString()}`))).then(
      (d) => { if (req === reqRef.current) { setData(d); setSince(from); setLoading(false); onData?.(d); } },
      (err) => { if (req === reqRef.current) { setError(err); setLoading(false); } },
    );
  };
  useEffect(() => { load(period); }, []);

  const pick = (p) => {
    setPeriod(p);
    setData(null);
    load(p);
  };
  const refreshing = loading && data;
  const sales = data?.sales;
  const empty = sales && sales.bills === 0 && sales.refunds === 0;
  const loyaltyEmpty = data && Object.values(data.loyalty).every((n) => n === 0);
  // 10+ characters would overflow the card at 1024: a smaller display size.
  const net = sales ? formatFils(sales.netFils) : '';
  const lowShown = data?.lowStock.items.length ?? 0;

  const sinceText = t('dash.since', { when: formatWhen(since) });
  const refresh = (
    <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-disabled={loading || undefined} onClick={() => !loading && load()}>
      {refreshing && <Spinner small />}{t('dash.refresh')}
    </button>
  );
  const itemName = (id, name) => (readOnly
    ? <span className="nx-w600 nx-clip" title={name}><Sent>{name}</Sent></span>
    : <Link to={`/pos/items/${id}`} className="nx-w600 nx-clip" title={name}><Sent>{name}</Sent></Link>);
  const rowClass = readOnly ? undefined : 'nx-row-link';

  return (
    <>
      {!readOnly && (
        <PageHead
          title={t('dash.title')} business={session.business} count={sinceText}
          button={<div className="nx-row nx-gap-8"><Link to="/pos/cash" className="nx-btn nx-btn--outline nx-btn--compact">{t('dash.countCash')}</Link>{refresh}</div>}
        />
      )}
      <fieldset className="nx-stack nx-gap-6">
        <legend className="nx-visually-hidden">{t('dash.period')}</legend>
        <div className="nx-segment nx-w-440">
          {['today', 'week', 'month'].map((p) => (
            <label key={p}>
              <input className="nx-visually-hidden" type="radio" name="period" value={p} checked={period === p} onChange={() => pick(p)} />
              {t(`dash.${p}`)}
            </label>
          ))}
        </div>
      </fieldset>
      {readOnly && (
        <div className="nx-page-head">
          <p className="nx-mono nx-fs-13 nx-muted">{sinceText}</p>
          {refresh}
        </div>
      )}
      {!data && loading && <LoadingCard />}
      {error && <ErrorCard error={error} onRetry={() => load()} />}
      {data && (
        <div className="nx-stack nx-gap-16" aria-busy={refreshing || undefined}>
          {empty ? (
            <div className="nx-card nx-stack nx-gap-8 nx-pad-22">
              <p className="nx-display nx-fs-18">{t('dash.empty')}</p>
              <p className="nx-fs-13 nx-muted">{t('bills.emptyHelp')}</p>
              {!readOnly && <div><Link to="/pos/sell" className="nx-btn nx-btn--outline nx-btn--compact">{t('bills.goSell')}</Link></div>}
            </div>
          ) : (
            <div className="nx-pair">
              <section className="nx-card nx-card--feature nx-stack nx-gap-12" aria-labelledby="dash-net">
                <h2 id="dash-net" className="nx-label nx-muted">{t('dash.net')}</h2>
                <p className={net.length > 10 ? 'nx-display nx-fs-36 nx-latin nx-nowrap' : 'nx-big nx-latin'}><Ltr>{net}</Ltr></p>
                <dl className="nx-dl">
                  <div><dt>{t('dash.sales')}</dt><dd><Fils v={sales.grossFils} /></dd></div>
                  <div><dt>{t('dash.refunds')}</dt><dd><Fils v={-sales.refundFils} /></dd></div>
                  <div><dt>{t('dash.bills')}</dt><dd><Ltr className="nx-mono nx-latin">{formatInt(sales.bills)}</Ltr></dd></div>
                  <div><dt>{t('dash.average')}</dt><dd><Fils v={sales.averageFils} /></dd></div>
                  {sales.discountFils > 0 && <div><dt>{t('dash.discounts')}</dt><dd><Fils v={sales.discountFils} /></dd></div>}
                </dl>
              </section>
              <section className="nx-card nx-stack nx-gap-12" aria-labelledby="dash-loyalty">
                <h2 id="dash-loyalty" className="nx-label nx-muted">{t('dash.loyalty')}</h2>
                {loyaltyEmpty ? <p className="nx-fs-14 nx-muted">{t('dash.loyaltyEmpty')}</p> : (
                  <dl className="nx-dl">
                    <div><dt>{t('dash.earned')}</dt><dd><Ltr className="nx-mono nx-latin">{formatSigned(data.loyalty.earned)}</Ltr></dd></div>
                    <div><dt>{t('dash.redeemed')}</dt><dd><Ltr className="nx-mono nx-latin">{formatSigned(-data.loyalty.redeemed)}</Ltr></dd></div>
                    <div><dt>{t('dash.rewardsUsed')}</dt><dd><Ltr className="nx-mono nx-latin">{formatInt(data.loyalty.redemptions)}</Ltr></dd></div>
                    <div><dt>{t('dash.refundPoints')}</dt><dd><Ltr className="nx-mono nx-latin">{formatSigned(data.loyalty.refunded)}</Ltr></dd></div>
                    <div><dt>{t('dash.customers')}</dt><dd><Ltr className="nx-mono nx-latin">{formatInt(data.loyalty.customers)}</Ltr></dd></div>
                  </dl>
                )}
              </section>
            </div>
          )}
          <TableCard id="low-stock" title={t('dash.low')}>
            {lowShown === 0 ? (
              <div className="nx-stack nx-gap-8 nx-pad-22">
                <p className="nx-display nx-fs-18">{t('dash.lowEmpty')}</p>
                <p className="nx-fs-13 nx-muted">{t('dash.lowEmptyHelp')}</p>
              </div>
            ) : (
              <>
                <table className="nx-table">
                  <thead>
                    <tr className="nx-label">
                      <th scope="col">{t('catalogue.colItem')}</th>
                      <th scope="col" className="nx-end">{t('dash.colStock')}</th>
                      <th scope="col" className="nx-end">{t('dash.colAlert')}</th>
                      {!readOnly && <td aria-hidden="true" />}
                    </tr>
                  </thead>
                  <tbody>
                    {data.lowStock.items.map((i) => (
                      <tr key={i.id} className={rowClass}>
                        <td>{itemName(i.id, i.name)}</td>
                        <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatInt(i.stockQty)}</Ltr></td>
                        <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatInt(i.lowStockQty)}</Ltr></td>
                        {!readOnly && <td className="nx-muted"><Icon name="chevron" /></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.lowStock.total > lowShown && <p className="nx-fs-13 nx-muted nx-pad-22">{t('dash.lowMore', { n: data.lowStock.total - lowShown })}</p>}
              </>
            )}
          </TableCard>
          {!empty && (
            <>
              <div className="nx-pair">
                <TableCard id="dash-payments" title={t('dash.payments')}>
                  <table className="nx-table">
                    <thead>
                      <tr className="nx-label">
                        <th scope="col">{t('bills.colPayment')}</th>
                        <th scope="col" className="nx-end">{t('dash.bills')}</th>
                        <th scope="col" className="nx-end">{t('dash.colSales')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.payments.map((p) => (
                        <tr key={p.method}>
                          <td className="nx-fs-14">{t(p.method === 'cash' ? 'pay.cash' : 'pay.card')}</td>
                          <td className="nx-end"><Ltr className="nx-mono nx-latin">{formatInt(p.bills)}</Ltr></td>
                          <td className="nx-end nx-nowrap">
                            <Fils v={p.grossFils} />
                            {p.refundFils > 0 && <p className="nx-mono nx-latin nx-fs-13 nx-muted">{t('dash.refundedSub', { amount: `\u2066${formatFils(-p.refundFils)}\u2069` })}</p>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableCard>
                <TableCard id="dash-cashiers" title={t('dash.cashiers')}>
                  <table className="nx-table">
                    <thead>
                      <tr className="nx-label">
                        <th scope="col">{t('bills.colCashier')}</th>
                        <th scope="col" className="nx-end">{t('dash.bills')}</th>
                        <th scope="col" className="nx-end">{t('dash.colSales')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.cashiers.map((c, i) => (
                        <tr key={i}>
                          <td className="nx-fs-14"><span className="nx-clip" title={c.name}><Sent>{c.name}</Sent></span></td>
                          <td className="nx-end"><Ltr className="nx-mono nx-latin">{formatInt(c.bills)}</Ltr></td>
                          <td className="nx-end nx-nowrap"><Fils v={c.grossFils} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableCard>
              </div>
              {data.topItems.length > 0 && (
                <TableCard id="dash-top" title={t('dash.top')}>
                  <table className="nx-table">
                    <thead>
                      <tr className="nx-label">
                        <th scope="col">{t('catalogue.colItem')}</th>
                        <th scope="col" className="nx-end">{t('dash.colQty')}</th>
                        <th scope="col" className="nx-end">{t('dash.colSales')}</th>
                        {!readOnly && <td aria-hidden="true" />}
                      </tr>
                    </thead>
                    <tbody>
                      {data.topItems.map((i) => (
                        <tr key={i.itemId} className={rowClass}>
                          <td>{itemName(i.itemId, i.name)}</td>
                          <td className="nx-end nx-nowrap"><Ltr className="nx-mono nx-latin">{formatInt(i.qty)}</Ltr></td>
                          <td className="nx-end nx-nowrap"><Fils v={i.salesFils} /></td>
                          {!readOnly && <td className="nx-muted"><Icon name="chevron" /></td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableCard>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
