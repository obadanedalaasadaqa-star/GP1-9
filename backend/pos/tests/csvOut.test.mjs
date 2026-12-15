import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filsCell, raw, toCsv } from '../src/lib/csvOut.js';

const lines = (csv) => csv.slice(1).split('\r\n');

test('a BOM, commas and CRLF', () => {
  const csv = toCsv([['a', 'b'], ['1', '2']]);
  assert.equal(csv[0], '﻿');
  assert.equal(csv, '﻿a,b\r\n1,2\r\n');
});

test('a name with a quote and a comma is quoted and doubled', () => {
  assert.equal(lines(toCsv([['Lina "Li", Co']]))[0], '"Lina ""Li"", Co"');
});

test('formula starters are neutralised: = + - @ tab CR LF', () => {
  const out = lines(toCsv([['=HYPERLINK("http://x")'], ['@SUM(A1)'], ['+1'], ['-1'], ['\tx']]));
  assert.equal(out[0], `"'=HYPERLINK(""http://x"")"`);
  assert.equal(out[1], "'@SUM(A1)");
  assert.equal(out[2], "'+1");
  assert.equal(out[3], "'-1");
  assert.equal(out[4], "'\tx");
  assert.equal(toCsv([['\nboss']]), "\uFEFF\"'\nboss\"\r\n"); // quoted too, since it holds a line break
});

test('an amount is plain: -1.250 is never escaped and has no thousands comma', () => {
  assert.equal(filsCell(-1250).raw, '-1.250');
  assert.equal(filsCell(1234567).raw, '1234.567');
  assert.equal(filsCell(0).raw, '0.000');
  assert.equal(lines(toCsv([[filsCell(-1250), raw('3.000')]]))[0], '-1.250,3.000');
});

test('Arabic and empty cells', () => {
  assert.equal(lines(toCsv([['أحمد', null, undefined, '']]))[0], 'أحمد,,,');
});
