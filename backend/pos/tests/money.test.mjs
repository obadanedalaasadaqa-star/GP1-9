import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBp, formatFils, formatFilsSigned, formatInt, formatSigned, parseBp, parseFils } from '../src/lib/money.js';

test('fils format with 3 decimals and thousands commas', () => {
  assert.equal(formatFils(1250), '1.250');
  assert.equal(formatFils(0), '0.000');
  assert.equal(formatFils(5), '0.005');
  assert.equal(formatFils(100_000_000), '100,000.000');
  assert.equal(formatFils(-1500), '−1.500');
});

test('typed prices parse to fils without float maths', () => {
  assert.equal(parseFils('1.25'), 1250);
  assert.equal(parseFils('1.250'), 1250);
  assert.equal(parseFils('0.1'), 100);
  assert.equal(parseFils('.5'), 500);
  assert.equal(parseFils('12'), 12000);
  assert.equal(parseFils('1,250.5'), 1250500);
  assert.equal(parseFils('١٫٢٥'), 1250);
  assert.equal(parseFils(' 3 '), 3000);
  for (const bad of ['', '.', '1.2345', 'abc', '-1', '1.2.3', '1e3']) assert.equal(parseFils(bad), null, bad);
});

test('percent ↔ basis points', () => {
  assert.equal(parseBp('16'), 1600);
  assert.equal(parseBp('7.5'), 750);
  assert.equal(parseBp('0.01'), 1);
  assert.equal(parseBp('1.234'), null);
  assert.equal(formatBp(1600), '16');
  assert.equal(formatBp(750), '7.5');
});

test('integers and signed changes', () => {
  assert.equal(formatInt(1250), '1,250');
  assert.equal(formatInt(-3), '−3');
  assert.equal(formatSigned(5), '+5');
  assert.equal(formatSigned(-2), '−2');
  assert.equal(formatSigned(0), '0');
  assert.equal(formatSigned(-0), '0');
  assert.equal(formatInt(-0), '0');
});

test('quick cash buttons round-trip through the cash box (extra 1)', () => {
  for (const x of [0, 5, 8000, 1_250_000]) assert.equal(parseFils(formatFils(x)), x);
  assert.equal(formatFils(20000), '20.000');
});

test('formatFilsSigned puts a plus on a gain and keeps the real minus', () => {
  assert.equal(formatFilsSigned(250), '+0.250');
  assert.equal(formatFilsSigned(-750), '−0.750');
  assert.equal(formatFilsSigned(0), '0.000');
});
