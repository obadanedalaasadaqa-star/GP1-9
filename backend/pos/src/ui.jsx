// Shared pieces with behaviour (design §0.6). Everything else is plain
// elements with the nx.css classes.
import { Fragment, createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { t } from './i18n/index.js';
import { ApiError } from './api.js';

export const Ltr = ({ children, className }) => <bdi dir="ltr" className={className}>{children}</bdi>;
export const Sent = ({ children }) => <bdi>{children}</bdi>;

// t() with React nodes for placeholders: rich('verify.body', { email: <b>..</b> }).
export function rich(key, vars) {
  const marks = {};
  for (const [k, v] of Object.entries(vars)) marks[k] = k === 'n' ? v : `\u0000${k}\u0000`;
  return t(key, marks).split('\u0000').map((part, i) => (i % 2 ? <Fragment key={i}>{vars[part]}</Fragment> : part));
}

// The text for a failed request: the server's (already localized) or the network line.
export const errorText = (err) => (err instanceof ApiError && err.status && err.message ? err.message : t('error.network'));

export const Spinner = ({ small }) => <span className={small ? 'nx-spin nx-spin--sm' : 'nx-spin'} aria-hidden="true" />;

export function FormError({ text, id }) {
  if (!text) return null;
  return <p id={id} className="nx-error" role="alert"><Icon name="alert" size={18} /><Sent>{text}</Sent></p>;
}

// Solid (or outline) submit pill with the saving state from design §5.
export function SubmitButton({ busy, children, className = 'nx-btn', ...rest }) {
  return (
    <button type="submit" className={className} aria-disabled={busy || undefined} {...rest}>
      {busy && <Spinner small />}{children}
    </button>
  );
}

// Label above, help above the control, error below (design §0.6, guide
// validate-input-after-interaction: aria-invalid only after blur or submit).
export function Field({ label, help, error, optional, children, helpLive }) {
  const id = useId();
  const helpId = help ? `${id}-help` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const control = typeof children === 'function'
    ? children({ id, 'aria-describedby': [helpId, errId].filter(Boolean).join(' ') || undefined, 'aria-invalid': error ? true : undefined })
    : children;
  return (
    <div className="nx-field">
      <label htmlFor={id} className="nx-field-label">{label}{optional && <span className="nx-muted"> {t('common.optional')}</span>}</label>
      {help && <p id={helpId} className="nx-help" aria-live={helpLive ? 'polite' : undefined}>{help}</p>}
      {control}
      {error && <p id={errId} className="nx-error"><Icon name="alert" size={18} /><Sent>{error}</Sent></p>}
    </div>
  );
}

// Radio chips in a fieldset (Sign up, Refund reason).
export function ChipGroup({ legend, help, name, options, value, onChange, label, dot, describedBy }) {
  return (
    <fieldset className="nx-stack nx-gap-6" aria-describedby={describedBy}>
      <legend className="nx-field-label">{legend}</legend>
      {help && <p className="nx-help">{help}</p>}
      <div className="nx-chips">
        {options.map((o) => (
          <label key={o} className="nx-chip">
            <input className="nx-visually-hidden" type="radio" name={name} value={o} required checked={value === o} onChange={() => onChange(o)} />
            {dot && <span className={`nx-dot nx-dot--${o}`} />}{label(o)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PasswordInput({ autoComplete, ...props }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="nx-affix" dir="ltr">
      <input {...props} className="nx-input" type={shown ? 'text' : 'password'} autoComplete={autoComplete} dir="ltr" spellCheck="false" autoCapitalize="none" />
      <span className="nx-affix-end">
        <button type="button" className="nx-icon-btn" aria-pressed={shown} aria-label={t(shown ? 'common.hidePassword' : 'common.showPassword')} onClick={() => setShown(!shown)}>
          <Icon name={shown ? 'eyeOff' : 'eye'} />
        </button>
      </span>
    </div>
  );
}

// The server's five rules (backend/src/lib/password.js), shown above the field.
export const PW_RULES = [
  ['pw.length', (p) => p.length >= 8],
  ['pw.upper', (p) => /[A-Z]/.test(p)],
  ['pw.lower', (p) => /[a-z]/.test(p)],
  ['pw.number', (p) => /[0-9]/.test(p)],
  ['pw.special', (p) => /[^A-Za-z0-9]/.test(p)],
];

export function NewPasswordField({ label, value, onChange, error, name = 'password' }) {
  const rulesId = useId();
  return (
    <Field label={label} error={error}>
      {(a) => (
        <>
          <ul id={rulesId} className="nx-rules nx-stack nx-gap-6">
            {PW_RULES.map(([key, ok]) => {
              const met = ok(value);
              return (
                <li key={key} className={`nx-row nx-gap-6 nx-fs-13${met ? '' : ' nx-muted'}`}>
                  <Icon name={met ? 'check' : 'dot'} size={18} />{t(key)}
                </li>
              );
            })}
          </ul>
          <PasswordInput {...a} aria-describedby={[rulesId, a['aria-describedby']].filter(Boolean).join(' ')} name={name} required value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" />
        </>
      )}
    </Field>
  );
}

// Native modal dialog (guide: dialog). Open while mounted; Esc and Cancel close, unless busy (a request is running).
export function Dialog({ title, onClose, busy, children }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    // React's autoFocus runs while the dialog is still closed and is lost, so opt in with data-autofocus.
    d.querySelector('[data-autofocus]')?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className="nx-dialog" aria-labelledby={titleId} onClose={onClose} onCancel={busy ? (e) => e.preventDefault() : undefined}>
      <div className="nx-stack nx-gap-16">
        <div className="nx-row nx-spread nx-gap-12 nx-no-wrap">
          <h2 id={titleId} className="nx-display nx-fs-22"><Sent>{title}</Sent></h2>
          <form method="dialog"><button className="nx-icon-btn" disabled={busy} aria-label={t('common.close')}><Icon name="close" /></button></form>
        </div>
        {children}
      </div>
    </dialog>
  );
}

// Cancel inside a dialog's own form closes it without submitting.
export const CancelButton = (props) => (
  <button type="button" className="nx-btn nx-btn--outline" onClick={(e) => e.currentTarget.closest('dialog').close()} {...props}>
    {t('common.cancel')}
  </button>
);

// Toast: one role=status region, 4 s.
const ToastContext = createContext(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const show = (content, success = true) => {
    clearTimeout(timer.current);
    setToast({ content, success });
    timer.current = setTimeout(() => setToast(null), 4000);
  };
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="nx-toast" role="status">
        {toast && <>{toast.success && <Icon name="check" />}<span>{toast.content}</span></>}
      </div>
    </ToastContext.Provider>
  );
}

export function BusinessCode({ code, help }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast(t('businessCode.copied'));
    } catch {
      toast(t('businessCode.copyFailed'), false);
    }
  };
  return (
    <div className="nx-stack nx-gap-6">
      <p className="nx-label nx-muted">{t('businessCode.label')}</p>
      <div className="nx-row nx-gap-12">
        <Ltr className="nx-mono nx-latin nx-fs-24 nx-select-all">{code}</Ltr>
        <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-label={t('businessCode.copyLabel')} onClick={copy}>
          <Icon name="copy" />{t('businessCode.copy')}
        </button>
      </div>
      <p className="nx-help">{help}</p>
    </div>
  );
}

export function LoadingCard() {
  return (
    <div className="nx-card nx-row nx-gap-12" aria-busy="true">
      <Spinner /><span className="nx-fs-14 nx-muted">{t('common.loading')}</span>
    </div>
  );
}

export function ErrorCard({ error, onRetry }) {
  return (
    <div className="nx-card nx-stack nx-gap-12">
      <p className="nx-error nx-fs-15"><Icon name="alert" /><Sent>{errorText(error)}</Sent></p>
      <div><button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={onRetry}>{t('common.tryAgain')}</button></div>
    </div>
  );
}

// Shows the other language in that language (design §2.1).
export function LangSwitch({ onChange, className = 'nx-lang' }) {
  const other = document.documentElement.lang === 'ar' ? 'en' : 'ar';
  return <button type="button" className={className} lang={other} onClick={() => onChange(other)}>{t('lang.other')}</button>;
}

// Enter that isn't part of an IME composition (guide: ime-safe-enter-submit).
export const isPlainEnter = (e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229;
