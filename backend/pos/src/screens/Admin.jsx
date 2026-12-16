// Admin (Nexus team, design §3.10). The key lives in sessionStorage only and
// goes only to /api/admin/* (S19); this page never sends the staff token.
import { useEffect, useRef, useState } from 'react';
import { ADMIN_KEY, api, onApi, read, store } from '../api.js';
import { t } from '../i18n/index.js';
import { Icon } from '../icons.jsx';
import { formatInt } from '../lib/money.js';
import {
  CancelButton, Dialog, ErrorCard, Field, FormError, LangSwitch, LoadingCard, Ltr, PasswordInput, Sent, SubmitButton, errorText, useToast,
} from '../ui.jsx';
import { Link } from '../nav.jsx';
import { Dashboard } from './Dashboard.jsx';
import { formatDate } from './Item.jsx';

const TABS = ['pending', 'active', 'suspended'];
const EMPTY = { pending: 'admin.emptyPending', active: 'admin.emptyActive', suspended: 'admin.emptySuspended' };
const CONFIRM = {
  active: { title: 'admin.approveTitle', body: 'admin.approveBody', button: 'admin.approve', toast: 'admin.approved' },
  suspended: { title: 'admin.suspendTitle', body: 'admin.suspendBody', button: 'admin.suspend', toast: 'admin.suspendedToast', danger: true },
  unsuspend: { title: 'admin.unsuspendTitle', body: 'admin.unsuspendBody', button: 'admin.unsuspend', toast: 'admin.unsuspended' },
};

function KeyPrompt({ onOpen }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    store(sessionStorage, ADMIN_KEY, key.trim());
    try {
      await api('/api/admin/me');
      onOpen();
    } catch (err) {
      store(sessionStorage, ADMIN_KEY, null);
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-440 nx-mx-auto">
      <h1 className="nx-display nx-fs-22">{t('admin.team')}</h1>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <Field label={t('admin.key')}>
          {(a) => <PasswordInput {...a} name="adminKey" required autoFocus autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />}
        </Field>
        <FormError text={error} />
        <SubmitButton busy={busy} className="nx-btn nx-btn--block">{t('admin.open')}</SubmitButton>
      </form>
    </section>
  );
}

function Confirm({ business, to, onClose, onDone }) {
  const toast = useToast();
  const c = CONFIRM[to === 'active' && business.status === 'suspended' ? 'unsuspend' : to];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await api(`/api/admin/businesses/${business.id}/status`, { method: 'POST', body: { status: to } });
      toast(t(c.toast, { business: business.name }));
      onDone();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t(c.title, { business: business.name })} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <p>{t(c.body)}</p>
        <FormError text={error} />
        <div className="nx-dialog-foot">
          <CancelButton autoFocus={c.danger} />
          <SubmitButton busy={busy} className={c.danger ? 'nx-btn nx-btn--danger' : 'nx-btn'}>{t(c.button)}</SubmitButton>
        </div>
      </form>
    </Dialog>
  );
}

function List() {
  const [tab, setTab] = useState('pending');
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const load = () => {
    setRows(null);
    setError(null);
    api(`/api/admin/businesses?status=${tab}`).then((d) => setRows(d.businesses), setError);
  };
  useEffect(load, [tab]);
  const action = (b, to, key, disabled) => (
    <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" disabled={disabled} onClick={() => setConfirm({ business: b, to })}>{t(key)}</button>
  );
  return (
    <>
      <h1 className="nx-display nx-fs-36">{t('admin.title')}</h1>
      <div className="nx-segment nx-w-440" role="group" aria-label={t('admin.title')}>
        {TABS.map((s) => <button key={s} type="button" aria-pressed={tab === s} onClick={() => setTab(s)}>{t(`admin.${s}`)}</button>)}
      </div>
      {error && <ErrorCard error={error} onRetry={load} />}
      {!error && !rows && <LoadingCard />}
      {rows && (
        <div className="nx-card nx-card--flush">
          {rows.length === 0 ? <p className="nx-muted nx-pad-22">{t(EMPTY[tab])}</p> : (
            <table className="nx-table">
              <thead>
                <tr className="nx-label">
                  <th scope="col">{t('admin.colBusiness')}</th>
                  <th scope="col">{t('admin.code')}</th>
                  <th scope="col">{t('admin.colCategory')}</th>
                  <th scope="col">{t('admin.colOwner')}</th>
                  <th scope="col" className="nx-end">{t('admin.colItems')}</th>
                  <th scope="col">{t('admin.colSigned')}</th>
                  <th scope="col">{t('admin.colAction')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <p className="nx-w600"><Link to={`/pos/admin/businesses/${b.id}`} className="nx-link"><Sent>{b.name}</Sent></Link></p>
                      <p className="nx-fs-13 nx-muted">{t(`type.${b.type}`)}</p>
                    </td>
                    <td className="nx-nowrap"><Ltr className="nx-mono nx-latin nx-fs-13 nx-select-all">{b.code}</Ltr></td>
                    <td>
                      <p className="nx-row nx-gap-8"><span className={`nx-dot nx-dot--${b.category}`} />{t(`category.${b.category}`)}</p>
                      {b.specialty && <p className="nx-fs-13 nx-muted"><Sent>{b.specialty}</Sent></p>}
                    </td>
                    <td>
                      <p><Sent>{b.ownerName}</Sent></p>
                      {b.ownerEmail && <p className="nx-nowrap"><Ltr className="nx-mono nx-latin nx-fs-13">{b.ownerEmail}</Ltr></p>}
                      <p className={`nx-row nx-gap-6 nx-fs-13${b.ownerVerified ? '' : ' nx-muted'}`}>
                        <Icon name={b.ownerVerified ? 'check' : 'alert'} size={18} />{t(b.ownerVerified ? 'admin.verified' : 'admin.notVerified')}
                      </p>
                    </td>
                    <td className="nx-end"><Ltr className="nx-mono nx-latin">{formatInt(b.itemCount)}</Ltr></td>
                    <td className="nx-nowrap"><span className="nx-mono nx-fs-13">{formatDate(b.createdAt, false)}</span></td>
                    <td>
                      <div className="nx-row nx-gap-8">
                        {b.status === 'pending' && action(b, 'active', 'admin.approve', !b.ownerVerified)}
                        {b.status !== 'suspended' && action(b, 'suspended', 'admin.suspend')}
                        {b.status === 'suspended' && action(b, 'active', 'admin.unsuspend')}
                      </div>
                      {b.status === 'pending' && !b.ownerVerified && <p className="nx-help">{t('admin.approveNote')}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {confirm && <Confirm {...confirm} onClose={() => setConfirm(null)} onDone={() => { setConfirm(null); load(); }} />}
    </>
  );
}

// One business: the owner's dashboard, read-only (GET only), plus the status actions.
function BusinessView({ id }) {
  const [business, setBusiness] = useState(null);
  const [reloads, setReloads] = useState(0);
  const [confirm, setConfirm] = useState(null);
  const h1 = useRef(null);
  const refocus = useRef(false);
  const named = !!business;
  useEffect(() => { h1.current?.focus(); }, [named]);
  // After Suspend/Unsuspend the pressed button is replaced when the fresh data arrives, so focus the heading then
  // (a timer would fire before the data and the button's removal would drop focus to the page).
  useEffect(() => {
    if (refocus.current && business) { refocus.current = false; h1.current?.focus(); }
  }, [business]);
  useEffect(() => {
    if (business) document.title = `${business.name} · ${t('admin.team')} · ${t('app.title')}`;
  }, [business?.name]);
  const action = (to, key) => (
    <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => setConfirm({ business, to })}>{t(key)}</button>
  );
  return (
    <>
      <div className="nx-stack nx-gap-12">
        <Link to="/pos/admin" className="nx-link nx-fs-14"><Icon name="back" />{t('admin.allBusinesses')}</Link>
        {business && (
          <div className="nx-page-head">
            <div className="nx-stack nx-gap-6">
              <h1 ref={h1} tabIndex={-1} className="nx-display nx-fs-36">
                <Sent>{business.name}</Sent> <span className="nx-badge">{t(`admin.${business.status}`)}</span>
              </h1>
              <p className="nx-fs-14 nx-muted nx-row nx-gap-8">
                <span>{t(`type.${business.type}`)} ·</span>
                <span className={`nx-dot nx-dot--${business.category}`} />
                <span>{t(`category.${business.category}`)}{business.specialty && <> · <Sent>{business.specialty}</Sent></>}</span>
              </p>
              <p className="nx-mono nx-fs-13 nx-muted">
                <Ltr className="nx-latin nx-select-all">{business.code}</Ltr> · {t('admin.signedUp', { date: formatDate(business.createdAt, false) })}
              </p>
            </div>
            <div className="nx-row nx-gap-8">
              {business.status === 'pending' && action('active', 'admin.approve')}
              {business.status !== 'suspended' && action('suspended', 'admin.suspend')}
              {business.status === 'suspended' && action('active', 'admin.unsuspend')}
            </div>
          </div>
        )}
      </div>
      <Dashboard
        key={reloads} readOnly onData={(d) => setBusiness(d.business)}
        url={(b) => `/api/admin/businesses/${encodeURIComponent(id)}/dashboard?bounds=${b}`}
      />
      {confirm && <Confirm {...confirm} onClose={() => setConfirm(null)} onDone={() => { setConfirm(null); refocus.current = true; setReloads((n) => n + 1); }} />}
    </>
  );
}

export function Admin({ onLang, path }) {
  const id = /^\/pos\/admin\/businesses\/([^/]+)$/.exec(path)?.[1];
  const [open, setOpen] = useState(() => !!read(sessionStorage, ADMIN_KEY));
  useEffect(() => {
    if (!id) document.title = `${t('admin.team')} · ${t('app.title')}`;
    onApi({ adminLocked: () => setOpen(false) });
  });
  const lock = () => {
    store(sessionStorage, ADMIN_KEY, null);
    setOpen(false);
  };
  return (
    <>
      <header className="nx-admin-bar">
        <p className="nx-hero-brand"><span className="nx-wordmark nx-fs-24" dir="ltr">Nexus</span><span className="nx-label nx-muted" dir="auto">{t('admin.team')}</span></p>
        <div className="nx-row nx-gap-8">
          <LangSwitch onChange={onLang} />
          {open && <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={lock}>{t('admin.lock')}</button>}
        </div>
      </header>
      <main className="nx-main"><div className="nx-main-inner">{open ? (id ? <BusinessView key={id} id={id} /> : <List />) : <KeyPrompt onOpen={() => setOpen(true)} />}</div></main>
    </>
  );
}
