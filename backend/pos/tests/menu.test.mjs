import { test } from 'node:test';
import assert from 'node:assert/strict';
import { menuSections } from '../src/lib/menu.js';

const it = (name, category, extra = {}) => ({ id: name, name, category, kind: 'menu_item', active: true, ...extra });

test('groups by section, sorts sections and items, and puts no-section items last under null', () => {
  const s = menuSections([it('Fries', 'Sides'), it('Cola', null), it('Burger', 'Burgers'), it('Ayran', 'Drinks'), it('Water', null), it('Wrap', 'Burgers')], 'en');
  assert.deepEqual(s.map((x) => x.name), ['Burgers', 'Drinks', 'Sides', null]);
  assert.deepEqual(s[0].items.map((x) => x.name), ['Burger', 'Wrap']);
  assert.deepEqual(s[3].items.map((x) => x.name), ['Cola', 'Water']);
});

test('drops products and inactive items; nothing left is an empty list', () => {
  const s = menuSections([it('A', 'X', { kind: 'product' }), it('B', 'X', { active: false }), { id: 'c', name: 'C', active: true }], 'en');
  assert.deepEqual(s, []);
});

test('kind service lists only active services, grouped; the default is menu items', () => {
  const list = [it('Labour', 'Labour', { kind: 'service' }), it('Wash', null, { kind: 'service' }), it('Gone', 'Labour', { kind: 'service', active: false }), it('Burger', 'Burgers')];
  const s = menuSections(list, 'en', 'service');
  assert.deepEqual(s.map((x) => [x.name, x.items.map((i) => i.name)]), [['Labour', ['Labour']], [null, ['Wash']]]);
  assert.deepEqual(menuSections(list, 'en').map((x) => x.name), ['Burgers']);
});
