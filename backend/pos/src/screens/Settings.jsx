// Settings (owner, design §3.9).
import { useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { formatBp, parseBp } from '../lib/money.js';
import { BusinessCode, Field, FormError, SubmitButton, errorText, useToast } from '../ui.jsx';
import { PageHead } from './Shell.jsx';

export function Settings({ session, onSaved }) {
  const { business } = session;
  const toast = useToast();
  const [f, setF] = useState({
    name: business.name, specialty: business.specialty ?? '', rate: formatBp(business.taxRateBp), pricesIncludeTax: business.pricesIncludeTax,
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
      const body = { name: f.name, specialty: f.specialty.trim() || null, taxRateBp: parseBp(f.rate) ?? f.rate, pricesIncludeTax: f.pricesIncludeTax };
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
    </>
  );
}
