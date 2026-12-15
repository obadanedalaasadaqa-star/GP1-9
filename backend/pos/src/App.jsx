import { useEffect, useState } from 'react';
import { api, onApi, read, store, TOKEN_KEY } from './api.js';
import { setLang } from './i18n/index.js';
import { navigate, usePath } from './nav.jsx';
import { ErrorCard, LoadingCard, ToastProvider } from './ui.jsx';
import { Forgot, SignIn, SignUp, Verify } from './screens/Auth.jsx';
import { Shell } from './screens/Shell.jsx';
import { Catalogue } from './screens/Catalogue.jsx';
import { Item } from './screens/Item.jsx';
import { Sell } from './screens/Sell.jsx';
import { BillDetail, Bills } from './screens/Bills.jsx';
import { Cash } from './screens/Cash.jsx';
import { Dashboard } from './screens/Dashboard.jsx';
import { Ask } from './screens/Ask.jsx';
import { Staff } from './screens/Staff.jsx';
import { Loyalty } from './screens/Loyalty.jsx';
import { Settings } from './screens/Settings.jsx';
import { Admin } from './screens/Admin.jsx';

const PUBLIC = new Set(['/pos/login', '/pos/signup', '/pos/forgot']);

export default function App() {
  const path = usePath();
  const [, rerender] = useState(0);
  // undefined = not loaded yet, null = no session.
  const [session, setSession] = useState(undefined);
  const [loadError, setLoadError] = useState(null);

  const changeLang = (l) => {
    setLang(l);
    rerender((n) => n + 1);
  };

  const signedIn = ({ token, staff, business }) => {
    if (token) store(localStorage, TOKEN_KEY, token);
    setSession({ staff, business });
    const verify = staff.role === 'owner' && !staff.emailVerified;
    navigate(verify ? '/pos/verify' : staff.role === 'owner' ? '/pos/dashboard' : '/pos/sell', true);
  };

  useEffect(() => {
    onApi({
      suspended: () => setSession((s) => s && { ...s, business: { ...s.business, status: 'suspended' } }),
      unverified: () => navigate('/pos/verify', true),
    });
  }, []);

  const isAdmin = path === '/pos/admin' || path.startsWith('/pos/admin/');
  const needsSession = !PUBLIC.has(path) && !isAdmin;
  const loadMe = () => {
    setLoadError(null);
    api('/api/pos/me').then(setSession, setLoadError);
  };
  useEffect(() => {
    if (!needsSession || session) return;
    if (!read(localStorage, TOKEN_KEY)) navigate('/pos/login', true);
    else loadMe();
  }, [needsSession, session]);

  const owner = session?.staff.role === 'owner';
  const verifying = owner && !session.staff.emailVerified;
  let redirect = null;
  if (session && needsSession) {
    if (verifying && path !== '/pos/verify') redirect = '/pos/verify';
    else if (!verifying && path === '/pos/verify') redirect = '/pos/dashboard';
  }
  useEffect(() => {
    if (redirect) navigate(redirect, true);
  }, [redirect]);

  let page;
  if (isAdmin) page = <Admin path={path} onLang={changeLang} />;
  else if (path === '/pos/login') page = <SignIn onSignedIn={signedIn} onLang={changeLang} />;
  else if (path === '/pos/forgot') page = <Forgot onSignedIn={signedIn} onLang={changeLang} />;
  else if (path === '/pos/signup') page = <SignUp onSignedIn={signedIn} onLang={changeLang} />;
  else if (loadError) page = <main className="nx-main"><ErrorCard error={loadError} onRetry={loadMe} /></main>;
  else if (!session || redirect) page = <main className="nx-main"><LoadingCard /></main>;
  else if (verifying) {
    page = <Verify session={session} onVerified={(staff) => setSession({ ...session, staff })} onLang={changeLang} />;
  } else {
    const itemId = /^\/pos\/items\/([^/]+)$/.exec(path)?.[1];
    const billId = /^\/pos\/bills\/([^/]+)$/.exec(path)?.[1];
    let body;
    let active = 'catalogue';
    let fill = false;
    if (path === '/pos/sell') { active = 'sell'; fill = true; body = <Sell session={session} />; }
    else if (billId) { active = 'bills'; body = <BillDetail key={billId} id={billId} session={session} />; }
    else if (path === '/pos/bills') { active = 'bills'; body = <Bills session={session} />; }
    else if (itemId) body = <Item key={itemId} id={itemId} session={session} />;
    else if (owner && path === '/pos/dashboard') { active = 'dashboard'; body = <Dashboard session={session} />; }
    else if (owner && path === '/pos/cash') { active = 'dashboard'; body = <Cash session={session} />; }
    else if (owner && path === '/pos/ai') { active = 'ai'; body = <Ask session={session} />; }
    else if (owner && path === '/pos/loyalty') { active = 'loyalty'; body = <Loyalty session={session} onSaved={(business) => setSession({ ...session, business })} />; }
    else if (owner && path === '/pos/staff') { active = 'staff'; body = <Staff session={session} />; }
    else if (owner && path === '/pos/settings') {
      active = 'settings';
      body = <Settings session={session} onSaved={(business) => setSession({ ...session, business })} />;
    } else body = <Catalogue session={session} />;
    page = <Shell session={session} active={active} fill={fill} onLang={changeLang}>{body}</Shell>;
  }
  return <ToastProvider>{page}</ToastProvider>;
}
