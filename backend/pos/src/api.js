// The one fetch wrapper (S19). The staff token goes only to /api/pos/*, the
// admin key only to /api/admin/*, both same-origin relative URLs.
import { clearStoredBills } from './lib/bill.js';

export const TOKEN_KEY = 'nx-pos-token';
export const ADMIN_KEY = 'nx-pos-admin-key';
export const CODE_KEY = 'nx-pos-code';
export const LANG_KEY = 'nx-pos-lang';

const handlers = { suspended() {}, unverified() {}, adminLocked() {} };
export const onApi = (h) => Object.assign(handlers, h);

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error ?? '');
    this.status = status; // 0 = network
    this.body = body ?? {};
  }
}

export function store(storage, key, value) {
  try {
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch { /* storage blocked */ }
}
export function read(storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}

// Sign out (or a 401): forget the token and reload into Sign in, which also
// drops everything loaded in memory.
// An explicit Sign out also drops the open bills kept on this till; a 401 keeps them (S43).
export function signOut(ended = false) {
  store(localStorage, TOKEN_KEY, null);
  if (!ended) clearStoredBills(localStorage);
  location.replace(ended ? '/pos/login?ended=1' : '/pos/login');
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const staff = path.startsWith('/api/pos/');
  const admin = path.startsWith('/api/admin/');
  const headers = { 'Accept-Language': globalThis.document?.documentElement.lang === 'ar' ? 'ar' : 'en' };
  let token = null; // the token this request used, so a late 401 of an old one can't end a newer session (S137)
  if (staff) {
    token = read(localStorage, TOKEN_KEY);
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  if (admin) {
    const key = read(sessionStorage, ADMIN_KEY);
    if (key) headers['X-Admin-Key'] = key;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError(0, null);
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  // A wrong sign-in is a 401 too, but it isn't an ended session.
  if (res.status === 401 && staff && path !== '/api/pos/auth/login' && read(localStorage, TOKEN_KEY) === token) signOut(true);
  if (res.status === 401 && admin) {
    store(sessionStorage, ADMIN_KEY, null);
    handlers.adminLocked();
  }
  if (res.status === 403 && data.code === 'suspended') handlers.suspended();
  if (res.status === 403 && data.code === 'unverified') handlers.unverified();
  throw new ApiError(res.status, data);
}
