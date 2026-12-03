// S25: theme.js writes only 'light', 'dark' or 'light dark' to the <meta>.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let meta;
let storage;
let listeners;
beforeEach(() => {
  meta = { content: 'light dark', setAttribute(k, v) { this[k] = v; } };
  const m = new Map();
  storage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m };
  listeners = [];
  globalThis.document = { querySelector: () => meta };
  globalThis.localStorage = storage;
  globalThis.addEventListener = (type, fn) => listeners.push([type, fn]);
  globalThis.removeEventListener = () => {};
});

const { getTheme, setTheme, followOtherTabs } = await import('../src/theme.js');

test('Light and Dark are stored and set the meta', () => {
  setTheme('dark');
  assert.equal(storage.getItem('nx-pos-theme'), 'dark');
  assert.equal(meta.content, 'dark');
  assert.equal(getTheme(), 'dark');
  setTheme('light');
  assert.equal(storage.getItem('nx-pos-theme'), 'light');
  assert.equal(meta.content, 'light');
});

test('System removes the key and sets light dark', () => {
  setTheme('dark');
  setTheme('system');
  assert.equal(storage.getItem('nx-pos-theme'), null);
  assert.equal(meta.content, 'light dark');
  assert.equal(getTheme(), 'system');
});

test('a storage event only applies light or dark', () => {
  let seen = null;
  followOtherTabs((v) => { seen = v; });
  const [[type, fire]] = listeners;
  assert.equal(type, 'storage');
  fire({ key: 'nx-pos-theme', newValue: 'x' });
  assert.equal(meta.content, 'light dark');
  assert.equal(seen, 'system');
  fire({ key: 'nx-pos-theme', newValue: 'dark' });
  assert.equal(meta.content, 'dark');
  assert.equal(seen, 'dark');
  fire({ key: 'other', newValue: 'light' });
  assert.equal(meta.content, 'dark');
});

test('a stored junk value reads as System', () => {
  storage.setItem('nx-pos-theme', '" onload="x');
  assert.equal(getTheme(), 'system');
});
