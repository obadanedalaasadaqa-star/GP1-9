import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScan } from '../src/lib/scan.js';

test('a customer QR and a bare serial in any case', () => {
  const uuid = '6f1c1c1e-1111-4222-8333-444455556666';
  assert.deepEqual(parseScan(`NEXUS:NXS-ABCDE-12345:${uuid}`), { kind: 'customer', code: `NEXUS:NXS-ABCDE-12345:${uuid}` });
  assert.equal(parseScan('nxs-abcde-12345').kind, 'customer');
  assert.notEqual(parseScan('NXS-ABCDE-1234').kind, 'customer', 'too short is not a serial');
});

test('barcodes, with Arabic digits mapped and spaces trimmed', () => {
  assert.deepEqual(parseScan(' 6291003000123 '), { kind: 'barcode', code: '6291003000123' });
  assert.deepEqual(parseScan('٦٢٩١٠٠٣٠٠٠١٢٣'), { kind: 'barcode', code: '6291003000123' });
  assert.equal(parseScan('CODE-39A1').kind, 'barcode');
});

test('a multiplier needs a whole number 1 to 9999 and a star', () => {
  assert.deepEqual(parseScan('3*'), { kind: 'multiplier', qty: 3 });
  assert.deepEqual(parseScan('12 ×'), { kind: 'multiplier', qty: 12 });
  assert.equal(parseScan('0*').kind, 'empty');
  assert.notEqual(parseScan('10000*').kind, 'multiplier');
});

test('a claim code means nothing at the till', () => {
  assert.equal(parseScan('NXC-ABCDE-FGHJK').kind, 'claim');
});

test('Arabic letters, names and empty text', () => {
  assert.equal(parseScan('حليب').kind, 'arabic');
  assert.deepEqual(parseScan('milk'), { kind: 'text', text: 'milk' });
  assert.deepEqual(parseScan('green tea 2'), { kind: 'text', text: 'green tea 2' });
  assert.equal(parseScan('   ').kind, 'empty');
});
