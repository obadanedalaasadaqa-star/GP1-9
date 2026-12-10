import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCsv, parseCsv, toItems } from '../src/lib/csv.js';

const items = (text) => toItems(parseCsv(text));

test('quoted comma, doubled quote, newline in quotes, CRLF', () => {
  const { rows } = parseCsv('name,price\r\n"Milk, 1L","He said ""hi"""\r\n"two\nlines",3\r\n');
  assert.deepEqual(rows.map((r) => r.cells), [['name', 'price'], ['Milk, 1L', 'He said "hi"'], ['two\nlines', '3']]);
  assert.deepEqual(rows.map((r) => r.line), [1, 2, 3]);
});

test('a ; header makes ; the separator, and a comma is then the decimal mark', () => {
  const r = items('Name;Price;Tax\nMilk;0,85;7,5\n');
  assert.equal(r.items[0].priceFils, 850);
  assert.equal(r.items[0].taxRateBp, 750);
});

test('a BOM is dropped; header case, spaces and unknown columns do not matter', () => {
  const r = items('﻿ Name , PRICE ,color,Barcode,Group,tax\nMilk,0.85,red,628,Dairy,16\n');
  assert.deepEqual(r.items, [{ name: 'Milk', category: 'Dairy', priceFils: 850, taxRateBp: 1600, barcode: '628' }]);
  assert.deepEqual(r.lines, [2]);
});

test('blank barcode, group and tax become null; blank lines and ,,, rows are skipped', () => {
  const r = items('name,price,barcode,group,tax\n\nMilk,1,, ,\n,,,,\nTea,2\n');
  assert.deepEqual(r.items.map((i) => [i.name, i.category, i.taxRateBp, i.barcode]), [['Milk', null, null, null], ['Tea', null, null, null]]);
  assert.deepEqual(r.lines, [3, 5]);
});

test('Arabic digits in the price and barcode', () => {
  const r = items('name,price,barcode\nحليب,٠٫٨٥,٦٢٨١٠٠٧\n');
  assert.equal(r.items[0].priceFils, 850);
  assert.equal(r.items[0].barcode, '6281007');
});

test('the error line counts a quoted multi-line field', () => {
  assert.deepEqual(items('name,price\n"a\nb",1\nMilk,abc\n').error, { key: 'import.badPrice', line: 4 });
  assert.deepEqual(items('name,price,tax\nMilk,1,x\n').error, { key: 'import.badTax', line: 2 });
});

test('no price column, no rows, an empty file', () => {
  assert.equal(items('name,barcode\nMilk,1\n').error.key, 'import.noHeader');
  assert.equal(items('name,price\n').error.key, 'import.empty');
  assert.equal(items('').error.key, 'import.empty');
});

test('over 5,000 rows', () => {
  const body = Array.from({ length: 5001 }, (_, i) => `Item ${i},1`).join('\n');
  assert.equal(items(`name,price\n${body}`).error.key, 'import.tooMany');
  assert.equal(items(`name,price\n${body.split('\n').slice(1).join('\n')}`).items.length, 5000);
});

test('decodeCsv: UTF-8 (BOM too), and windows-1256 when the bytes are not UTF-8', () => {
  assert.equal(decodeCsv(new TextEncoder().encode('﻿حليب')), 'حليب');
  assert.equal(decodeCsv(Uint8Array.from([0xCD, 0xE1, 0xED, 0xC8])), 'حليب');
});
