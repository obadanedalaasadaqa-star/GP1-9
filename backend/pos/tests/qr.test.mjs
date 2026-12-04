import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrPath } from '../src/lib/qr.js';

test('a claim code makes a version-2 symbol (25 modules) plus the 4-module quiet zone', () => {
  const { size, d } = qrPath('NXC-ABCDE-FGHJK');
  assert.equal(size, 25 + 8);
  assert.match(d, /^(M\d+ \d+h\d+v1h-\d+z)+$/);
});

test('the finder pattern sits in the top-left corner after the quiet zone', () => {
  const { d } = qrPath('NXC-ABCDE-FGHJK');
  assert.ok(d.startsWith('M4 4h7v1h-7z'), d.slice(0, 20)); // 7 dark modules in the first row
});

test('the same text gives the same path', () => {
  assert.equal(qrPath('NXC-ABCDE-FGHJK').d, qrPath('NXC-ABCDE-FGHJK').d);
});
