// Helpers for the Nexus POS tests (Phase 16). Every business made here is
// deleted by cleanupPos(): the business first (staff, items, serials and the
// ledger cascade), then its store row (storeId is ON DELETE RESTRICT).
const crypto = require('crypto');
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { hashStoreKey } = require('../src/lib/storeKeys');
const { PASSWORD } = require('./helpers');

const businesses = new Set();
const admins = new Set();
const uniq = () => `${Date.now().toString(36)}${crypto.randomInt(0, 1_000_000)}`;
const posEmail = () => `pos_${uniq()}@nexus.test`;

function trackBusiness(id) {
  if (id) businesses.add(id);
}

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

// POST /api/pos/auth/register. Returns { token, staff, business, email, username, password, body }.
async function registerBusiness(app, overrides = {}) {
  const body = {
    businessName: 'Test Mart', type: 'retail', category: 'Supermarket',
    firstName: 'Lina', lastName: 'Haddad', username: 'owner', email: posEmail(), password: PASSWORD, language: 'en',
    ...overrides,
  };
  const res = await request(app).post('/api/pos/auth/register').send(body);
  if (res.status !== 201) throw new Error(`registerBusiness failed: ${res.status} ${JSON.stringify(res.body)}`);
  trackBusiness(res.body.business.id);
  return { ...res.body, email: body.email, username: body.username, password: body.password, body };
}

// Mark an owner's email verified without the code flow.
function verifyOwner(staffId) {
  return prisma.businessStaff.update({ where: { id: staffId }, data: { emailVerified: true } });
}

function setStatus(businessId, status) {
  return prisma.business.update({ where: { id: businessId }, data: { status } });
}

// A registered business with a verified owner. Returns registerBusiness's result.
async function ownerReady(app, overrides) {
  const owner = await registerBusiness(app, overrides);
  await verifyOwner(owner.staff.id);
  return owner;
}

function loginStaff(app, businessCode, username, password = PASSWORD) {
  return request(app).post('/api/pos/auth/login').send({ businessCode, username, password });
}

// The owner adds a cashier and the cashier signs in. Returns { staff, token, username, password }.
async function addCashier(app, owner, username = `cash${crypto.randomInt(0, 1_000_000)}`) {
  const res = await request(app).post('/api/pos/staff').set(bearer(owner.token))
    .send({ firstName: 'Sami', lastName: 'Odeh', username, password: PASSWORD });
  if (res.status !== 201) throw new Error(`addCashier failed: ${res.status} ${JSON.stringify(res.body)}`);
  const login = await loginStaff(app, owner.business.code, username);
  if (login.status !== 200) throw new Error(`cashier login failed: ${login.status}`);
  return { staff: res.body.staff, token: login.body.token, username, password: PASSWORD };
}

// POST /api/pos/items as [owner]. Returns the item.
async function addItem(app, owner, overrides = {}) {
  const res = await request(app).post('/api/pos/items').set(bearer(owner.token))
    .send({ name: `Item ${uniq()}`, priceFils: 1250, ...overrides });
  if (res.status !== 201) throw new Error(`addItem failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.item;
}

// An admin row straight in the DB, like scripts/create-admin.js. Returns { admin, key }.
async function createTestAdmin() {
  const key = `nxs_ak_${crypto.randomBytes(24).toString('hex')}`;
  const admin = await prisma.platformAdmin.create({ data: { name: `test_admin_${uniq()}`, keyHash: hashStoreKey(key) } });
  admins.add(admin.id);
  return { admin, key };
}

async function cleanupPos() {
  const ids = [...businesses];
  if (ids.length) {
    const rows = await prisma.business.findMany({ where: { id: { in: ids } }, select: { storeId: true } });
    await prisma.business.deleteMany({ where: { id: { in: ids } } });
    await prisma.store.deleteMany({ where: { id: { in: rows.map((r) => r.storeId) } } });
    businesses.clear();
  }
  if (admins.size) {
    await prisma.platformAdmin.deleteMany({ where: { id: { in: [...admins] } } });
    admins.clear();
  }
}

// Every key name anywhere in a JSON value (S15 secret walk).
function allKeys(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); allKeys(x, out); }
  return out;
}
const SECRET_KEYS = ['password', 'tokenVersion', 'codeHash', 'storeId', 'apiKeyHash'];

module.exports = {
  PASSWORD, uniq, posEmail, bearer, trackBusiness, registerBusiness, verifyOwner, setStatus, ownerReady,
  loginStaff, addCashier, addItem, createTestAdmin, cleanupPos, allKeys, SECRET_KEYS,
};
