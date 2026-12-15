// S19: the staff token only on /api/pos/*, the admin key only on /api/admin/*.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

let calls;
let replies;
beforeEach(() => {
  calls = [];
  replies = [];
  globalThis.localStorage = fakeStorage({ 'nx-pos-token': 'staff-tok' });
  globalThis.sessionStorage = fakeStorage({ 'nx-pos-admin-key': 'nxs_ak_x' });
  globalThis.location = { replaced: null, replace(u) { this.replaced = u; } };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const r = replies.shift() ?? { status: 200, body: {} };
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  };
});

const { api, onApi } = await import('../src/api.js');

test('a staff call carries the Bearer token and no admin key', async () => {
  await api('/api/pos/me');
  assert.equal(calls[0].url, '/api/pos/me');
  assert.equal(calls[0].headers.Authorization, 'Bearer staff-tok');
  assert.equal(calls[0].headers['X-Admin-Key'], undefined);
  assert.ok(calls[0].headers['Accept-Language']);
});

test('an admin call carries X-Admin-Key from sessionStorage and no token', async () => {
  globalThis.localStorage.setItem('nx-pos-admin-key', 'from-local');
  await api('/api/admin/businesses?status=pending');
  assert.equal(calls[0].headers['X-Admin-Key'], 'nxs_ak_x');
  assert.equal(calls[0].headers.Authorization, undefined);
});

test('other URLs get neither', async () => {
  await api('/api/stores/x');
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[0].headers['X-Admin-Key'], undefined);
});

test('a staff 401 removes the token and goes to Sign in with ?ended=1', async () => {
  replies.push({ status: 401, body: { error: 'Your session has ended. Sign in again.' } });
  await assert.rejects(api('/api/pos/items'), { status: 401 });
  assert.equal(globalThis.localStorage.getItem('nx-pos-token'), null);
  assert.equal(globalThis.location.replaced, '/pos/login?ended=1');
});

test('a 401 for an old token does not sign out a newer one (S137)', async () => {
  replies.push({ status: 401, body: { error: 'Your session has ended. Sign in again.' } });
  const first = api('/api/pos/items');
  // the owner changed the password while the call was in flight: a new token is stored
  globalThis.localStorage.setItem('nx-pos-token', 'new-tok');
  await assert.rejects(first, { status: 401 });
  assert.equal(globalThis.localStorage.getItem('nx-pos-token'), 'new-tok');
  assert.equal(globalThis.location.replaced, null);
});

test('a wrong sign-in 401 is not an ended session', async () => {
  replies.push({ status: 401, body: { error: 'Invalid business code, username or password.' } });
  await assert.rejects(api('/api/pos/auth/login', { method: 'POST', body: {} }), { message: 'Invalid business code, username or password.' });
  assert.equal(globalThis.location.replaced, null);
  assert.equal(globalThis.localStorage.getItem('nx-pos-token'), 'staff-tok');
});

test('an admin 401 forgets the key and locks; 403 suspended is reported', async () => {
  let locked = 0;
  let suspended = 0;
  onApi({ adminLocked: () => { locked += 1; }, suspended: () => { suspended += 1; } });
  replies.push({ status: 401, body: { error: 'Invalid admin key.' } });
  await assert.rejects(api('/api/admin/me'));
  assert.equal(globalThis.sessionStorage.getItem('nx-pos-admin-key'), null);
  assert.equal(locked, 1);
  replies.push({ status: 403, body: { error: 'This business is suspended.', code: 'suspended' } });
  await assert.rejects(api('/api/pos/items'));
  assert.equal(suspended, 1);
});

test('a network failure is status 0', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(api('/api/pos/me'), { status: 0 });
});
