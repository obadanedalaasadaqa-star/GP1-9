// The signed-in frame: sidebar, banners, suspended state (design §2, §3.4).
import { useEffect, useState } from 'react';
import { signOut } from '../api.js';
import { t } from '../i18n/index.js';
import { Link } from '../nav.jsx';
import { Icon } from '../icons.jsx';
import { followOtherTabs, getTheme, setTheme } from '../theme.js';
import { LangSwitch, Sent } from '../ui.jsx';

function ThemeControl() {
  const [theme, setChoice] = useState(getTheme);
  useEffect(() => followOtherTabs(setChoice), []);
  const pick = (v) => {
    setTheme(v);
    setChoice(v);
  };
  return (
    <fieldset className="nx-stack nx-gap-6">
      <legend className="nx-label nx-side-one">{t('theme.legend')}</legend>
      <div className="nx-segment">
        {['light', 'dark', 'system'].map((v) => (
          <label key={v}>
            <input className="nx-visually-hidden" type="radio" name="theme" value={v} checked={theme === v} onChange={() => pick(v)} />
            {t(`theme.${v}`)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    addEventListener('online', on);
    addEventListener('offline', off);
    return () => {
      removeEventListener('online', on);
      removeEventListener('offline', off);
    };
  }, []);
  return online;
}

const NAV = [
  ['dashboard', '/pos/dashboard', 'chart'],
  ['ai', '/pos/ai', 'chat'],
  ['sell', '/pos/sell', 'cart'],
  ['bills', '/pos/bills', 'receipt'],
  ['catalogue', '/pos', 'box'],
  ['loyalty', '/pos/loyalty', 'star'],
  ['staff', '/pos/staff', 'people'],
  ['settings', '/pos/settings', 'gear'],
];

export function Shell({ session, active, onLang, fill, children }) {
  const { staff, business } = session;
  const online = useOnline();
  const suspended = business.status === 'suspended';
  const owner = staff.role === 'owner';
  const name = `${staff.firstName} ${staff.lastName}`;
  return (
    <>
      <a className="nx-skip nx-btn" href="#content">{t('common.skip')}</a>
      <div className="nx-shell">
        <header className="nx-side">
          <p className="nx-hero-brand" dir="ltr"><span className="nx-wordmark nx-fs-24">Nexus</span><span className="nx-label nx-side-pos">POS</span></p>
          <p className="nx-side-name nx-mt-16" title={business.name}><Sent>{business.name}</Sent></p>
          {business.specialty && <p className="nx-side-one nx-mt-2" title={business.specialty}><Sent>{business.specialty}</Sent></p>}
          {!suspended && (
            <nav className="nx-nav" aria-label={t('nav.label')}>
              {NAV.filter(([k]) => owner || !['dashboard', 'ai', 'loyalty', 'staff', 'settings'].includes(k)).map(([k, to, icon]) => (
                <Link key={k} to={to} aria-current={active === k ? 'page' : undefined}><Icon name={icon} />{t(`nav.${k}`)}</Link>
              ))}
            </nav>
          )}
          <div className="nx-side-foot">
            <div>
              <p className="nx-w600 nx-fs-14"><Sent>{name}</Sent></p>
              <p className="nx-side-one">{t(owner ? 'role.owner' : 'role.cashier')}</p>
            </div>
            <LangSwitch onChange={onLang} />
            <ThemeControl />
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => signOut()}><Icon name="signOut" />{t('common.signOut')}</button>
          </div>
        </header>
        <main id="content" className={fill ? 'nx-main nx-main--fill' : 'nx-main'} tabIndex={-1}>
          <div className="nx-main-inner">
            {business.status === 'pending' && <p className="nx-banner"><Icon name="clock" />{t('banner.pending')}</p>}
            {!online && <p className="nx-banner"><Icon name="alert" />{t('banner.offline')}</p>}
            {suspended ? <Suspended /> : children}
          </div>
        </main>
      </div>
    </>
  );
}

function Suspended() {
  useEffect(() => { document.title = `${t('suspended.title')} · ${t('app.title')}`; });
  return (
    <section className="nx-card nx-card--feature nx-stack nx-gap-16 nx-w-560">
      <span className="nx-suspended-mark"><Icon name="alert" size={24} /></span>
      <h1 className="nx-display nx-fs-22">{t('suspended.title')}</h1>
      <p className="nx-muted">{t('suspended.body')}</p>
      <div><button type="button" className="nx-btn" onClick={() => signOut()}>{t('common.signOut')}</button></div>
    </section>
  );
}

// The page header row: h1, the count under it, the page's one solid button at the end.
export function PageHead({ title, count, button, business }) {
  useEffect(() => { document.title = `${title} · ${business.name} · ${t('app.title')}`; });
  return (
    <div className="nx-page-head">
      <div className="nx-stack nx-gap-6">
        <h1 className="nx-display nx-fs-36">{title}</h1>
        {count != null && <p className="nx-mono nx-fs-13 nx-muted">{count}</p>}
      </div>
      {button}
    </div>
  );
}
