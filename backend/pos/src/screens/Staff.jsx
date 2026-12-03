// Staff (owner, design §3.8).
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { Icon } from '../icons.jsx';
import {
  BusinessCode, CancelButton, Dialog, ErrorCard, Field, FormError, LoadingCard, Ltr, NewPasswordField, Sent, SubmitButton, errorText, useToast,
} from '../ui.jsx';
import { PageHead } from './Shell.jsx';

const fullName = (s) => `${s.firstName} ${s.lastName}`;

function useForm(run) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function AddCashier({ onClose, onAdded }) {
  const toast = useToast();
  const [f, setF] = useState({ firstName: '', lastName: '', username: '', password: '' });
  const on = (k) => (e) => setF((o) => ({ ...o, [k]: k === 'username' ? e.target.value.toLowerCase() : e.target.value }));
  const { busy, error, submit } = useForm(async () => {
    const { staff } = await api('/api/pos/staff', { method: 'POST', body: f });
    toast(t('staff.added', { name: fullName(staff) }));
    onAdded(staff);
  });
  return (
    <Dialog title={t('staff.add')} onClose={onClose}>
      <p className="nx-help">{t('staff.addHelp')}</p>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <div className="nx-pair">
          <Field label={t('signUp.firstName')}>
            {(a) => <input {...a} className="nx-input" name="firstName" required dir="auto" autoComplete="off" autoFocus value={f.firstName} onChange={on('firstName')} />}
          </Field>
          <Field label={t('signUp.lastName')}>
            {(a) => <input {...a} className="nx-input" name="lastName" required dir="auto" autoComplete="off" value={f.lastName} onChange={on('lastName')} />}
          </Field>
        </div>
        <Field label={t('staff.colUsername')} help={t('staff.usernameHelp')}>
          {(a) => (
            <input
              {...a} className="nx-input" name="username" required maxLength={30} dir="ltr" autoComplete="off" autoCapitalize="none"
              spellCheck="false" autoCorrect="off" value={f.username} onChange={on('username')}
            />
          )}
        </Field>
        <NewPasswordField label={t('signIn.password')} value={f.password} onChange={(password) => setF((o) => ({ ...o, password }))} />
        <FormError text={error} />
        <div className="nx-dialog-foot"><CancelButton /><SubmitButton busy={busy}>{t('staff.add')}</SubmitButton></div>
      </form>
    </Dialog>
  );
}

function SetPassword({ member, onClose, onDone }) {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useForm(async () => {
    const { staff } = await api(`/api/pos/staff/${member.id}`, { method: 'PATCH', body: { password } });
    toast(t('staff.pwDone', { name: fullName(member) }));
    onDone(staff);
  });
  return (
    <Dialog title={t('staff.pwTitle', { name: fullName(member) })} onClose={onClose}>
      <p className="nx-help">{t('staff.pwHelp')}</p>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <NewPasswordField label={t('signIn.password')} value={password} onChange={setPassword} />
        <FormError text={error} />
        <div className="nx-dialog-foot"><CancelButton /><SubmitButton busy={busy}>{t('staff.setPassword')}</SubmitButton></div>
      </form>
    </Dialog>
  );
}

function Deactivate({ member, onClose, onDone }) {
  const { busy, error, submit } = useForm(async () => {
    const { staff } = await api(`/api/pos/staff/${member.id}`, { method: 'PATCH', body: { active: false } });
    onDone(staff);
  });
  return (
    <Dialog title={t('staff.deactivateTitle', { name: fullName(member) })} onClose={onClose}>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <p>{t('staff.deactivateBody')}</p>
        <FormError text={error} />
        <div className="nx-dialog-foot"><CancelButton autoFocus /><SubmitButton busy={busy} className="nx-btn nx-btn--danger">{t('staff.deactivate')}</SubmitButton></div>
      </form>
    </Dialog>
  );
}

export function Staff({ session }) {
  const toast = useToast();
  const [staff, setStaff] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null); // { kind, member }
  const load = () => {
    setError(null);
    api('/api/pos/staff').then((d) => setStaff(d.staff), setError);
  };
  useEffect(load, []);
  const replace = (m) => setStaff((list) => list.map((s) => (s.id === m.id ? m : s)));
  const close = () => setDialog(null);
  const reactivate = async (member) => {
    try {
      replace((await api(`/api/pos/staff/${member.id}`, { method: 'PATCH', body: { active: true } })).staff);
      toast(t('staff.reactivated', { name: fullName(member) }));
    } catch (err) {
      toast(errorText(err), false);
    }
  };

  return (
    <>
      <PageHead
        title={t('staff.title')} business={session.business}
        count={staff && t('staff.count', { n: staff.length })}
        button={<button type="button" className="nx-btn" onClick={() => setDialog({ kind: 'add' })}><Icon name="plus" />{t('staff.add')}</button>}
      />
      <section className="nx-card"><BusinessCode code={session.business.code} help={t('staff.codeHelp')} /></section>
      {error && <ErrorCard error={error} onRetry={load} />}
      {!error && !staff && <LoadingCard />}
      {staff && (
        <div className="nx-card nx-card--flush">
          <table className="nx-table">
            <thead>
              <tr className="nx-label">
                <th scope="col">{t('staff.colName')}</th>
                <th scope="col">{t('staff.colUsername')}</th>
                <th scope="col">{t('staff.colRole')}</th>
                <th scope="col">{t('staff.colStatus')}</th>
                <th scope="col">{t('staff.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((m) => (
                <tr key={m.id}>
                  <td className="nx-w600">
                    <Sent>{fullName(m)}</Sent>
                    {m.id === session.staff.id && <> <span className="nx-badge">{t('staff.you')}</span></>}
                  </td>
                  <td className="nx-nowrap"><Ltr className="nx-mono nx-latin nx-fs-13">{m.username}</Ltr></td>
                  <td>{t(m.role === 'owner' ? 'role.owner' : 'role.cashier')}</td>
                  <td>
                    {m.active
                      ? <span className="nx-row nx-gap-6"><Icon name="check" size={18} />{t('staff.active')}</span>
                      : <span className="nx-row nx-gap-6 nx-muted"><Icon name="dot" size={18} />{t('staff.off')}</span>}
                  </td>
                  <td>
                    {m.role === 'cashier' && (
                      <div className="nx-row nx-gap-8">
                        <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => setDialog({ kind: 'password', member: m })}>{t('staff.setPassword')}</button>
                        {m.active
                          ? <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => setDialog({ kind: 'deactivate', member: m })}>{t('staff.deactivate')}</button>
                          : <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={() => reactivate(m)}>{t('staff.reactivate')}</button>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {staff.length === 1 && <tr><td colSpan={5} className="nx-muted">{t('staff.empty')}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {dialog?.kind === 'add' && <AddCashier onClose={close} onAdded={(m) => { setStaff((l) => [...l, m]); close(); }} />}
      {dialog?.kind === 'password' && <SetPassword member={dialog.member} onClose={close} onDone={(m) => { replace(m); close(); }} />}
      {dialog?.kind === 'deactivate' && <Deactivate member={dialog.member} onClose={close} onDone={(m) => { replace(m); close(); }} />}
    </>
  );
}
