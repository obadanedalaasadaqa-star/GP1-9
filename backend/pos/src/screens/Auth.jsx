// Sign in, Sign up and Verify on the hero ground (design §3.1-3.3).
import { useEffect, useState } from 'react';
import { api, CODE_KEY, read, signOut, store } from '../api.js';
import { lang, t } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { toLatinDigits } from '../lib/digits.js';
import {
  BusinessCode, ChipGroup, errorText, Field, FormError, LangSwitch, Ltr, NewPasswordField, PasswordInput, SubmitButton, rich, useToast,
} from '../ui.jsx';

const TYPES = ['retail', 'restaurant', 'services'];
const CATEGORIES = ['Supermarket', 'Food', 'Pharmacy', 'Clothing', 'Electronics', 'Services', 'Other'];

function Hero({ title, onLang, wide, children }) {
  useEffect(() => { document.title = `${title} · ${t('app.title')}`; });
  return (
    <div className="nx-hero">
      <div className="nx-hero-top"><LangSwitch onChange={onLang} /></div>
      <p className="nx-hero-brand" dir="ltr">
        <span className="nx-wordmark nx-fs-36">Nexus</span><span className="nx-label nx-side-pos">POS</span>
      </p>
      <main className={`nx-card nx-card--feature nx-form-card${wide ? ' nx-card--wide' : ''}`}>
        <div className="nx-stack nx-gap-16">
          <h1 className="nx-display nx-fs-22">{title}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}

// Keeps the caret where it was while the value is rewritten (uppercase, digits).
function rewrite(e, fn) {
  const el = e.target;
  const pos = el.selectionStart;
  const v = fn(el.value);
  if (v !== el.value) {
    el.value = v;
    el.setSelectionRange(pos, pos);
  }
  return v;
}

function useSubmit(run) {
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

export function SignIn({ onSignedIn, onLang }) {
  const saved = read(localStorage, CODE_KEY) ?? '';
  const [code, setCode] = useState(saved);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const ended = new URLSearchParams(location.search).has('ended');
  const { busy, error, submit } = useSubmit(async () => {
    const data = await api('/api/pos/auth/login', { method: 'POST', body: { businessCode: code, username, password } });
    store(localStorage, CODE_KEY, data.business.code);
    onSignedIn(data);
  });
  return (
    <Hero title={t('signIn.title')} onLang={onLang}>
      {ended && <p className="nx-row nx-gap-8 nx-fs-13"><Icon name="clock" size={18} />{t('signIn.ended')}</p>}
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <Field label={t('signIn.code')} help={t('signIn.codeHelp')}>
          {(a) => (
            <input
              {...a} className="nx-input nx-mono nx-latin" name="businessCode" required value={code} maxLength={6} dir="ltr"
              autoComplete="off" autoCapitalize="characters" spellCheck="false" autoCorrect="off" autoFocus={!saved}
              onChange={(e) => setCode(rewrite(e, (v) => toLatinDigits(v).toUpperCase()))}
            />
          )}
        </Field>
        <Field label={t('signIn.username')}>
          {(a) => (
            <input
              {...a} className="nx-input" name="username" required value={username} dir="ltr" autoComplete="username"
              autoCapitalize="none" spellCheck="false" autoCorrect="off" autoFocus={!!saved} onChange={(e) => setUsername(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('signIn.password')}>
          {(a) => <PasswordInput {...a} name="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />}
        </Field>
        <Link className="nx-link" to="/pos/forgot">{t('forgot.link')}</Link>
        <FormError text={error} />
        <SubmitButton busy={busy} className="nx-btn nx-btn--block">{t('signIn.button')}</SubmitButton>
      </form>
      <p className="nx-row nx-center nx-gap-6 nx-fs-14">{t('signIn.toSignUp')} <Link className="nx-link" to="/pos/signup">{t('signIn.toSignUpLink')}</Link></p>
    </Hero>
  );
}

export function SignUp({ onSignedIn, onLang }) {
  const [f, setF] = useState({ businessName: '', type: '', category: '', specialty: '', firstName: '', lastName: '', username: '', email: '', password: '' });
  const set = (k) => (v) => setF((old) => ({ ...old, [k]: v }));
  const onText = (k) => (e) => set(k)(e.target.value);
  const { busy, error, submit } = useSubmit(async () => {
    const body = { ...f, language: lang() };
    if (!body.specialty.trim()) delete body.specialty;
    onSignedIn(await api('/api/pos/auth/register', { method: 'POST', body }));
  });
  return (
    <Hero title={t('signUp.title')} onLang={onLang} wide>
      <form className="nx-stack nx-gap-22" onSubmit={submit}>
        <fieldset className="nx-stack nx-gap-16">
          <legend className="nx-display nx-fs-18">{t('signUp.business')}</legend>
          <Field label={t('signUp.businessName')}>
            {(a) => <input {...a} className="nx-input" name="businessName" required maxLength={60} dir="auto" autoComplete="organization" value={f.businessName} onChange={onText('businessName')} />}
          </Field>
          <ChipGroup legend={t('signUp.type')} name="type" options={TYPES} value={f.type} onChange={set('type')} label={(o) => t(`type.${o}`)} />
          <ChipGroup
            legend={t('signUp.category')} help={t('signUp.categoryHelp')} name="category" options={CATEGORIES} value={f.category}
            onChange={set('category')} label={(o) => t(`category.${o}`)} dot
          />
          <Field label={t('signUp.specialty')} help={t('signUp.specialtyHelp')} optional>
            {(a) => <input {...a} className="nx-input" name="specialty" maxLength={40} dir="auto" autoComplete="off" value={f.specialty} onChange={onText('specialty')} />}
          </Field>
        </fieldset>
        <fieldset className="nx-stack nx-gap-16">
          <legend className="nx-display nx-fs-18">{t('signUp.owner')}</legend>
          <div className="nx-pair">
            <Field label={t('signUp.firstName')}>
              {(a) => <input {...a} className="nx-input" name="firstName" required dir="auto" autoComplete="given-name" value={f.firstName} onChange={onText('firstName')} />}
            </Field>
            <Field label={t('signUp.lastName')}>
              {(a) => <input {...a} className="nx-input" name="lastName" required dir="auto" autoComplete="family-name" value={f.lastName} onChange={onText('lastName')} />}
            </Field>
          </div>
          <Field label={t('signUp.username')} help={t('signUp.usernameHelp')}>
            {(a) => (
              <input
                {...a} className="nx-input" name="username" required maxLength={30} dir="ltr" autoComplete="username" autoCapitalize="none"
                spellCheck="false" autoCorrect="off" value={f.username} onChange={(e) => set('username')(rewrite(e, (v) => v.toLowerCase()))}
              />
            )}
          </Field>
          <Field label={t('signUp.email')} help={t('signUp.emailHelp')}>
            {(a) => <input {...a} className="nx-input" name="email" type="email" required dir="ltr" autoComplete="email" spellCheck="false" value={f.email} onChange={onText('email')} />}
          </Field>
          <NewPasswordField label={t('signUp.password')} value={f.password} onChange={set('password')} />
        </fieldset>
        <FormError text={error} />
        <SubmitButton busy={busy} className="nx-btn nx-btn--block">{t('signUp.button')}</SubmitButton>
      </form>
      <p className="nx-row nx-center nx-gap-6 nx-fs-14">{t('signUp.toSignIn')} <Link className="nx-link" to="/pos/login">{t('signUp.toSignInLink')}</Link></p>
    </Hero>
  );
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function Verify({ session, onVerified, onLang }) {
  const toast = useToast();
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(0);
  const [ready, setReady] = useState('');
  const [resendError, setResendError] = useState(null);
  const { busy, error, submit } = useSubmit(async () => {
    const data = await api('/api/pos/auth/verify-email', { method: 'POST', body: { code: toLatinDigits(code).trim() } });
    toast(t('verify.done'));
    onVerified(data.staff);
  });
  useEffect(() => {
    if (wait <= 0) return undefined;
    const id = setTimeout(() => {
      setWait(wait - 1);
      if (wait === 1) setReady(t('verify.resendReady'));
    }, 1000);
    return () => clearTimeout(id);
  }, [wait]);
  const resend = async () => {
    setResendError(null);
    setReady('');
    try {
      await api('/api/pos/auth/send-code', { method: 'POST' });
      toast(t('verify.sent'));
      setWait(60);
    } catch (err) {
      if (err.body?.waitSeconds) setWait(err.body.waitSeconds);
      else setResendError(errorText(err));
    }
  };
  return (
    <Hero title={t('verify.title')} onLang={onLang}>
      <p>{rich('verify.body', { email: <Ltr className="nx-w700">{session.staff.email}</Ltr> })}</p>
      <form className="nx-stack nx-gap-16" onSubmit={submit}>
        <Field label={t('verify.code')}>
          {(a) => (
            <input
              {...a} className="nx-input nx-input--code nx-mono nx-latin" name="code" required inputMode="numeric" autoComplete="one-time-code"
              maxLength={6} dir="ltr" autoFocus value={code} onChange={(e) => setCode(rewrite(e, toLatinDigits))}
            />
          )}
        </Field>
        <FormError text={error} />
        <SubmitButton busy={busy} className="nx-btn nx-btn--block">{t('verify.button')}</SubmitButton>
      </form>
      <div className="nx-stack nx-center">
        <button type="button" className="nx-text-btn" disabled={wait > 0} onClick={resend}>
          {wait > 0 ? rich('verify.resendIn', { time: <Ltr className="nx-mono nx-latin">{mmss(wait)}</Ltr> }) : t('verify.resend')}
        </button>
        <p className="nx-visually-hidden" aria-live="polite">{ready}</p>
        <FormError text={resendError} />
      </div>
      <hr className="nx-rule" />
      <BusinessCode code={session.business.code} help={t('verify.codeHelp')} />
      <div className="nx-stack nx-center">
        <button type="button" className="nx-text-btn" onClick={() => signOut()}>{t('common.signOut')}</button>
      </div>
    </Hero>
  );
}

// Owner forgot password: business code + email, then the emailed 6-digit code and a new password (Extra 2).
// The server answers the same whether or not the owner exists, so step 2 never says the account was found.
export function Forgot({ onSignedIn, onLang }) {
  const toast = useToast();
  const saved = read(localStorage, CODE_KEY) ?? '';
  const [step, setStep] = useState(1);
  const [code, setCode] = useState(saved);
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [wait, setWait] = useState(0);
  const [ready, setReady] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const id = setTimeout(() => {
      setWait(wait - 1);
      if (wait === 1) setReady(t('verify.resendReady'));
    }, 1000);
    return () => clearTimeout(id);
  }, [wait]);
  const send = async (e) => {
    e?.preventDefault();
    if (sending) return;
    setSending(true);
    setSendError(null);
    setReady('');
    try {
      await api('/api/pos/auth/forgot-password', { method: 'POST', body: { businessCode: code, email } });
      setStep(2);
      setWait(60);
    } catch (err) {
      setSendError(errorText(err));
    }
    setSending(false);
  };
  const { busy, error, submit } = useSubmit(async () => {
    const data = await api('/api/pos/auth/reset-password', {
      method: 'POST', body: { businessCode: code, email, code: toLatinDigits(otp).trim(), newPassword: password },
    });
    store(localStorage, CODE_KEY, data.business.code);
    toast(t('pw.change.done'));
    onSignedIn(data);
  });
  const back = <div className="nx-stack nx-center"><Link className="nx-link" to="/pos/login">{t('forgot.back')}</Link></div>;
  return (
    <Hero title={t('forgot.title')} onLang={onLang}>
      {step === 1 ? (
        <form className="nx-stack nx-gap-16" onSubmit={send}>
          <p>{t('forgot.intro')}</p>
          <Field label={t('signIn.code')} help={t('signIn.codeHelp')}>
            {(a) => (
              <input
                {...a} className="nx-input nx-mono nx-latin" name="businessCode" required value={code} maxLength={6} dir="ltr"
                autoComplete="off" autoCapitalize="characters" spellCheck="false" autoCorrect="off" autoFocus={!saved}
                onChange={(e) => setCode(rewrite(e, (v) => toLatinDigits(v).toUpperCase()))}
              />
            )}
          </Field>
          <Field label={t('forgot.email')}>
            {(a) => (
              <input
                {...a} className="nx-input" name="email" type="email" required dir="ltr" autoComplete="username" spellCheck="false"
                autoFocus={!!saved} value={email} onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </Field>
          <p className="nx-help">{t('forgot.cashierNote')}</p>
          <FormError text={sendError} />
          <SubmitButton busy={sending} className="nx-btn nx-btn--block">{t('forgot.send')}</SubmitButton>
        </form>
      ) : (
        <form className="nx-stack nx-gap-16" onSubmit={submit}>
          <Field label={t('verify.code')} help={rich('forgot.sent', { email: <Ltr className="nx-w700">{email.trim()}</Ltr> })}>
            {(a) => (
              <input
                {...a} className="nx-input nx-input--code nx-mono nx-latin" name="code" required inputMode="numeric" autoComplete="one-time-code"
                maxLength={6} dir="ltr" autoFocus value={otp} onChange={(e) => setOtp(rewrite(e, toLatinDigits))}
              />
            )}
          </Field>
          <NewPasswordField label={t('forgot.newPassword')} value={password} onChange={setPassword} />
          <FormError text={error} />
          <SubmitButton busy={busy} className="nx-btn nx-btn--block">{t('forgot.set')}</SubmitButton>
          <div className="nx-stack nx-center">
            <button type="button" className="nx-text-btn" disabled={wait > 0 || sending} onClick={send}>
              {wait > 0 ? rich('forgot.resendIn', { time: <Ltr className="nx-mono nx-latin">{mmss(wait)}</Ltr> }) : t('forgot.resend')}
            </button>
            <p className="nx-visually-hidden" aria-live="polite">{ready}</p>
            <FormError text={sendError} />
          </div>
        </form>
      )}
      {back}
    </Hero>
  );
}
