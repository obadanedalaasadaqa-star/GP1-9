// The printed receipt (design §4): a print-only element, shown by the @media print
// rules in nx.css. Voided lines never print. The claim QR is SVG paths (S41).
import { t } from '../i18n/index.js';
import { formatFils } from '../lib/money.js';
import { qrPath } from '../lib/qr.js';
import { formatWhen } from '../lib/when.js';
import { Ltr, Sent } from '../ui.jsx';

// Wait for the fonts so the printout never uses a fallback (design 2.10).
export async function printNow() {
  try { await document.fonts?.ready; } catch { /* print anyway */ }
  window.print();
}

const Row = ({ label, children, strong }) => (
  <div className={strong ? 'nx-print-row nx-print-total' : 'nx-print-row'}>
    <span>{label}</span><Ltr className="nx-mono nx-latin">{children}</Ltr>
  </div>
);

export function PrintBill({ business, bill }) {
  const live = bill.lines.filter((l) => !l.voided && l.kind !== 'credit');
  const qr = bill.claimCode ? qrPath(bill.claimCode) : null;
  const cash = bill.paymentMethod === 'cash';
  return (
    <div className="nx-print" aria-hidden="true">
      <div className="nx-print-col">
        <h2 className="nx-display nx-fs-22 nx-center"><Sent>{business.name}</Sent></h2>
        {business.specialty && <p className="nx-fs-13 nx-center"><Sent>{business.specialty}</Sent></p>}
        <hr className="nx-print-rule" />
        <div className="nx-print-row">
          <span>{t('bill.title', { n: bill.number })}</span><span className="nx-mono nx-latin nx-fs-13">{formatWhen(bill.createdAt)}</span>
        </div>
        <p className="nx-fs-13">{t('print.cashier')}: <Sent>{bill.staffName.split(' ')[0]}</Sent></p>
        <hr className="nx-print-rule" />
        {live.map((l) => (
          <div key={l.position} className="nx-print-line">
            <p className="nx-w600"><Sent>{l.name}</Sent></p>
            {l.serial && <p className="nx-mono nx-latin nx-fs-13"><Ltr>{l.serial}</Ltr></p>}
            <div className="nx-print-row nx-fs-13">
              <Ltr className="nx-mono nx-latin">{l.qty} × {formatFils(l.unitPriceFils)}</Ltr>
              <Ltr className="nx-mono nx-latin">{formatFils(l.lineTotalFils)}</Ltr>
            </div>
            {l.itemDiscountFils > 0 && <p className="nx-fs-13">{t('bill.lineDiscount', { amount: `\u2066${formatFils(-l.itemDiscountFils)}\u2069` })}</p>}
          </div>
        ))}
        <hr className="nx-print-rule" />
        {(bill.saleDiscountFils > 0 || (!bill.pricesIncludeTax && bill.taxFils > 0)) && <Row label={t('sell.subtotal')}>{formatFils(bill.subtotalFils)}</Row>}
        {bill.saleDiscountFils > 0 && <Row label={t('sell.discount')}>{formatFils(-bill.saleDiscountFils)}</Row>}
        {bill.taxFils > 0 && <Row label={t(bill.pricesIncludeTax ? 'sell.taxIncluded' : 'sell.tax')}>{formatFils(bill.taxFils)}</Row>}
        {bill.discountFils > 0 && <Row label={t('reward.creditLine')}>{`-${formatFils(bill.discountFils)}`}</Row>}
        <Row label={t('sell.total')} strong>{formatFils(bill.totalFils)}</Row>
        <Row label={t(cash ? 'pay.cash' : 'pay.card')}>{formatFils(cash ? bill.tenderedFils : bill.totalFils)}</Row>
        {cash && <Row label={t('bill.change')}>{formatFils(bill.changeFils)}</Row>}
        {bill.refunds?.length > 0 && (
          <>
            <hr className="nx-print-rule" />
            <p className="nx-w600">{t('print.refunded')}</p>
            {bill.refunds.map((r) => (
              <div key={r.id} className="nx-print-line">
                <div className="nx-print-row">
                  <span className="nx-mono nx-latin nx-fs-13">{formatWhen(r.createdAt)}</span>
                  <Ltr className="nx-mono nx-latin">{`-${formatFils(r.amountFils)}`}</Ltr>
                </div>
                {r.lines.map((l) => <p key={l.position} className="nx-fs-13"><Sent>{l.name}</Sent> × <Ltr className="nx-mono nx-latin">{l.qty}</Ltr></p>)}
              </div>
            ))}
            <hr className="nx-print-rule" />
            <Row label={t('print.netPaid')} strong>{formatFils(bill.totalFils - bill.refundedFils)}</Row>
          </>
        )}
        {bill.receiptSent && bill.customer && (
          <>
            <hr className="nx-print-rule" />
            <p className="nx-fs-13">{t('print.customer')}: <Sent>{bill.customer.firstName}</Sent></p>
          </>
        )}
        {qr && (
          <div className="nx-stack nx-gap-6 nx-print-claim">
            <svg className="nx-print-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={t('print.qrLabel')} shapeRendering="crispEdges">
              <path d={qr.d} fill="CanvasText" />
            </svg>
            <Ltr className="nx-mono nx-latin nx-fs-15">{bill.claimCode}</Ltr>
            <p className="nx-fs-13 nx-center">{t('print.claim')}</p>
          </div>
        )}
        <p className="nx-fs-13 nx-center nx-print-thanks">{t('print.thanks')}</p>
      </div>
    </div>
  );
}
