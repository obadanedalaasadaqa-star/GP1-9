import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasArabicLetters, toLatinDigits } from '../src/lib/digits.js';

test('Arabic-Indic and Persian digits become 0-9', () => {
  assert.equal(toLatinDigits('٤٥٦'), '456');
  assert.equal(toLatinDigits('۱۲۳'), '123');
  assert.equal(toLatinDigits('AB٠٩'), 'AB09');
  assert.equal(toLatinDigits('6281007031153'), '6281007031153');
});

test('Arabic letters are spotted', () => {
  assert.equal(hasArabicLetters('ضصثق'), true);
  assert.equal(hasArabicLetters('٤٥٦'), false);
  assert.equal(hasArabicLetters('6281007031153'), false);
});
