// S25: boot.js (run in node:vm with fakes) only lets allow-listed values through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../public/boot.js', import.meta.url), 'utf8');

function run({ stored = {}, throws = false, language = 'en-US' } = {}) {
  const meta = { content: 'light dark', setAttribute(k, v) { this[k] = v; } };
  const root = { lang: '', dir: '' };
  const localStorage = {
    getItem(k) {
      if (throws) throw new Error('SecurityError');
      return stored[k] ?? null;
    },
  };
  vm.runInNewContext(code, {
    document: { documentElement: root, querySelector: () => meta }, localStorage, navigator: { language },
  });
  return { meta: meta.content, lang: root.lang, dir: root.dir };
}

test('a stored dark sets the meta to dark', () => {
  assert.equal(run({ stored: { 'nx-pos-theme': 'dark' } }).meta, 'dark');
  assert.equal(run({ stored: { 'nx-pos-theme': 'light' } }).meta, 'light');
});

test('any other stored value leaves light dark', () => {
  for (const v of ['x" onload="', 'DARK', 'light dark', '']) {
    assert.equal(run({ stored: { 'nx-pos-theme': v } }).meta, 'light dark', v);
  }
});

test('language from storage, else navigator; dir follows', () => {
  assert.deepEqual(run({ stored: { 'nx-pos-lang': 'ar' } }), { meta: 'light dark', lang: 'ar', dir: 'rtl' });
  assert.equal(run({ stored: { 'nx-pos-lang': '<x>' }, language: 'en-GB' }).lang, 'en');
  assert.equal(run({ language: 'ar-JO' }).dir, 'rtl');
});

test('a throwing localStorage still sets lang and dir from navigator.language', () => {
  assert.deepEqual(run({ throws: true, language: 'ar' }), { meta: 'light dark', lang: 'ar', dir: 'rtl' });
  assert.deepEqual(run({ throws: true, language: 'en' }), { meta: 'light dark', lang: 'en', dir: 'ltr' });
});
