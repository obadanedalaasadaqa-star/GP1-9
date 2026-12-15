// Settings (owner, design §3.9).
import { useEffect, useRef, useState } from 'react';
import { api, store, TOKEN_KEY } from '../api.js';
import { t } from '../i18n/index.js';
import { formatBp, parseBp } from '../lib/money.js';
import { Icon } from '../icons.jsx';
import {
  BusinessCode, CancelButton, Dialog, Field, FormError, Ltr, NewPasswordField, PasswordInput, SubmitButton, errorText, useToast,
} from '../ui.jsx';
import { PageHead } from './Shell.jsx';

const GUIDE_URL = 'https://github.com/obadanedalaasadaqa-star/GP1-9/blob/main/docs/receipt-api.md';

// Confirm, then make a store key (Phase 24). The key goes to the parent's state only (S108).
function StoreKeyConfirm({ onClose, onCreated }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { storeKey } = await api('/api/pos/business/store-key', { method: 'POST' });
      onCreated(storeKey);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('api.confirmTitle')} onClose={onClose} busy={busy}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <p>{t('api.confirmBody')}</p>
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <CancelButton />
          <SubmitButton busy={busy}>{t('api.create')}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

// The receipt API card: the shown-once key lives in this component's state and nowhere else (S108).
function ReceiptApi({ business }) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [key, setKey] = useState(null);
  const copyRef = useRef(null);
  useEffect(() => { if (key) copyRef.current?.focus(); }, [key]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(key);
      toast(t('api.copied'));
    } catch {
      toast(t('api.copyFailed'), false);
    }
  };
  return (
    <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-640" aria-labelledby="api-h">
      <h2 id="api-h" className="nx-display nx-fs-18">{t('api.title')}</h2>
      <p>{t('api.intro')}</p>
      <dl className="nx-dl">
        <div><dt>{t('api.address')}</dt><dd><Ltr className="nx-mono nx-latin nx-fs-13">POST {location.origin}/api/store/receipts</Ltr></dd></div>
        <div><dt>{t('api.header')}</dt><dd><Ltr className="nx-mono nx-latin nx-fs-13">X-Store-Key</Ltr></dd></div>
      </dl>
      <a className="nx-link" href={GUIDE_URL} target="_blank" rel="noopener noreferrer">
        {t('api.guide')}<span className="nx-visually-hidden"> {t('common.newTab')}</span>
      </a>
      {business.status === 'pending' && <p className="nx-help">{t('api.pending')}</p>}
      <p className="nx-help">{t('api.replaceHint')}</p>
      <div><button type="button" className="nx-btn nx-btn--outline" onClick={() => setConfirming(true)}>{t('api.create')}</button></div>
      {key && (
        <div className="nx-stack nx-gap-6">
          <p className="nx-label nx-muted">{t('api.keyLabel')}</p>
          <div className="nx-slip nx-slip--wrap"><Ltr className="nx-mono nx-latin nx-fs-14 nx-select-all">{key}</Ltr></div>
          <div>
            <button ref={copyRef} type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-label={t('api.copyLabel')} onClick={copy}>
              <Icon name="copy" />{t('api.copy')}
            </button>
          </div>
          <p className="nx-banner"><Icon name="alert" size={18} />{t('api.warn')}</p>
        </div>
      )}
      {confirming && (
        <StoreKeyConfirm
          onClose={() => setConfirming(false)}
          onCreated={(k) => { setKey(k); setConfirming(false); toast(t('api.created')); }}
        />
      )}
    </section>
  );
}

// Change the owner's password (Extra 2). The new token replaces this till's; other tills are signed out by the server.
function ChangePassword() {
  const toast = useToast();
  const formRef = useRef(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [currentError, setCurrentError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setCurrentError(null);
    try {
      const data = await api('/api/pos/auth/password', { method: 'PATCH', body: { currentPassword: current, newPassword: next } });
      store(localStorage, TOKEN_KEY, data.token);
      setCurrent('');
      setNext('');
      toast(t('pw.change.done'));
    } catch (err) {
      if (err.body?.code === 'wrong_password') {
        setCurrentError(err.message);
        formRef.current?.elements.currentPassword?.focus();
      } else setError(errorText(err));
    }
    setBusy(false);
  };
  return (
    <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-640" aria-labelledby="pw-h">
      <h2 id="pw-h" className="nx-display nx-fs-18">{t('pw.change.title')}</h2>
      <p className="nx-help">{t('pw.change.help')}</p>
      <form ref={formRef} className="nx-stack nx-gap-16" onSubmit={submit}>
        <Field label={t('pw.change.current')} error={currentError}>
          {(a) => <PasswordInput {...a} name="currentPassword" required value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />}
        </Field>
        <NewPasswordField label={t('forgot.newPassword')} name="newPassword" value={next} onChange={setNext} />
        <FormError text={error} />
        <div><SubmitButton busy={busy} className="nx-btn nx-btn--outline">{t('pw.change.button')}</SubmitButton></div>
      </form>
    </section>
  );
}

export function Settings({ session, onSaved }) {
  const { business } = session;
  const toast = useToast();
  const [f, setF] = useState({
    name: business.name, specialty: business.specialty ?? '', rate: formatBp(business.taxRateBp), pricesIncludeTax: business.pricesIncludeTax,
    cashierMax: formatBp(business.cashierDiscountMaxBp ?? 0),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const on = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = { name: f.name, specialty: f.specialty.trim() || null, taxRateBp: parseBp(f.rate) ?? f.rate, pricesIncludeTax: f.pricesIncludeTax,
        cashierDiscountMaxBp: parseBp(f.cashierMax) ?? f.cashierMax };
      const data = await api('/api/pos/business', { method: 'PATCH', body });
      toast(t('common.saved'));
      onSaved(data.business);
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };

  return (
    <>
      <PageHead title={t('settings.title')} business={business} />
      <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-640">
        <BusinessCode code={business.code} help={t('settings.codeHelp')} />
        <hr className="nx-rule" />
        <form className="nx-stack nx-gap-16" onSubmit={submit}>
          <Field label={t('settings.name')}>
            {(a) => <input {...a} className="nx-input" name="name" required maxLength={60} dir="auto" autoComplete="organization" value={f.name} onChange={on('name')} />}
          </Field>
          <Field label={t('signUp.specialty')} help={t('signUp.specialtyHelp')} optional>
            {(a) => <input {...a} className="nx-input" name="specialty" maxLength={40} dir="auto" autoComplete="off" value={f.specialty} onChange={on('specialty')} />}
          </Field>
          <Field label={t('settings.tax')} help={t('settings.taxHelp')}>
            {(a) => (
              <div className="nx-affix" dir="ltr">
                <input {...a} className="nx-input nx-mono nx-latin" name="rate" required inputMode="decimal" dir="ltr" autoComplete="off" value={f.rate} onChange={on('rate')} />
                <span className="nx-affix-end">%</span>
              </div>
            )}
          </Field>
          <div className="nx-stack">
            <label className="nx-check-row">
              <input type="checkbox" name="pricesIncludeTax" checked={f.pricesIncludeTax} onChange={on('pricesIncludeTax')} aria-describedby="pit-help" />
              {t('settings.pricesIncludeTax')}
            </label>
            <p id="pit-help" className="nx-help">{t('settings.pricesIncludeTaxHelp')}</p>
          </div>
          <Field label={t('settings.cashierDiscount')} help={t('settings.cashierDiscountHelp')}>
            {(a) => (
              <div className="nx-affix" dir="ltr">
                <input {...a} className="nx-input nx-mono nx-latin" name="cashierDiscountMaxBp" required inputMode="decimal" dir="ltr" autoComplete="off" value={f.cashierMax} onChange={on('cashierMax')} />
                <span className="nx-affix-end">%</span>
              </div>
            )}
          </Field>
          <hr className="nx-rule" />
          <dl className="nx-dl">
            <div><dt>{t('signUp.type')}</dt><dd>{t(`type.${business.type}`)}</dd></div>
            <div>
              <dt>{t('signUp.category')}</dt>
              <dd className="nx-row nx-gap-8"><span className={`nx-dot nx-dot--${business.category}`} />{t(`category.${business.category}`)}</dd>
            </div>
          </dl>
          <p className="nx-help">{t('settings.readOnlyHelp')}</p>
          <FormError text={error} />
          <div><SubmitButton busy={busy}>{t('settings.save')}</SubmitButton></div>
        </form>
      </section>
      <ChangePassword />
      <ReceiptApi business={business} />
    </>
  );
}
