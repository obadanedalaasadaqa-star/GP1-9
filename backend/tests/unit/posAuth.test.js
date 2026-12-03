// Phase 16, T15 (S2, S4): posAuth, ready and ownerOnly on fake req/res with a mocked Prisma.
jest.mock('../../src/lib/prisma', () => ({ $queryRaw: jest.fn() }));

const prisma = require('../../src/lib/prisma');
const { signStaffSession, signSession } = require('../../src/lib/token');
const { posAuth, ready, ownerOnly } = require('../../src/middleware/posAuth');

const ROW = {
  id: 'staff-1', businessId: 'biz-1', role: 'owner', username: 'lina', active: true, tokenVersion: 3,
  emailVerified: true, firstName: 'Lina', lastName: 'Haddad', email: 'l@nexus.test', language: 'en',
  code: 'K7M4QX', status: 'pending', businessName: 'Fresh Mart', type: 'retail', category: 'Food',
  specialty: null, taxRateBp: 1600, pricesIncludeTax: true, storeId: 'store-1',
};
const token = (over = {}) => signStaffSession({ id: 'staff-1', businessId: 'biz-1', tokenVersion: 3, ...over });

function run(mw, req) {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  const next = jest.fn();
  return Promise.resolve(mw(req, res, next)).then(() => ({ res, next }));
}
const reqWith = (t) => ({ headers: t === undefined ? {} : { authorization: `Bearer ${t}` } });

beforeEach(() => {
  prisma.$queryRaw.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('a live session sets req.staff and req.business and calls next', async () => {
  prisma.$queryRaw.mockResolvedValue([ROW]);
  const req = reqWith(token());
  const { res, next } = await run(posAuth, req);
  expect(next).toHaveBeenCalled();
  expect(res.statusCode).toBe(200);
  expect(req.staff).toMatchObject({ id: 'staff-1', businessId: 'biz-1', role: 'owner' });
  expect(req.staff.tokenVersion).toBeUndefined();
  expect(req.business).toMatchObject({ id: 'biz-1', name: 'Fresh Mart', status: 'pending', storeId: 'store-1' });
});

test.each([
  ['no token', undefined, [ROW]],
  ['a customer token', signSession('staff-1', 3), [ROW]],
  ['a stale sv', token({ tokenVersion: 2 }), [ROW]],
  ['a bid mismatch', token({ businessId: 'biz-2' }), [ROW]],
  ['an inactive row', token(), [{ ...ROW, active: false }]],
  ['a missing row', token(), []],
])('%s → 401', async (_label, t, rows) => {
  prisma.$queryRaw.mockResolvedValue(rows);
  const { res, next } = await run(posAuth, reqWith(t));
  expect(res.statusCode).toBe(401);
  expect(res.body.error).toBe('Your session has ended. Sign in again.');
  expect(next).not.toHaveBeenCalled();
});

test('a DB error → 503, never 401', async () => {
  prisma.$queryRaw.mockRejectedValue(new Error('db down'));
  const { res, next } = await run(posAuth, reqWith(token()));
  expect(res.statusCode).toBe(503);
  expect(next).not.toHaveBeenCalled();
});

test('ready: suspended → 403 suspended; unverified owner → 403 unverified; a cashier → next', async () => {
  const sus = await run(ready, { staff: { role: 'cashier', emailVerified: false }, business: { status: 'suspended' } });
  expect([sus.res.statusCode, sus.res.body.code]).toEqual([403, 'suspended']);
  const unv = await run(ready, { staff: { role: 'owner', emailVerified: false }, business: { status: 'active' } });
  expect([unv.res.statusCode, unv.res.body.code]).toEqual([403, 'unverified']);
  const cash = await run(ready, { staff: { role: 'cashier', emailVerified: false }, business: { status: 'pending' } });
  expect(cash.next).toHaveBeenCalled();
});

test('ownerOnly', async () => {
  const c = await run(ownerOnly, { staff: { role: 'cashier' } });
  expect([c.res.statusCode, c.res.body.code]).toEqual([403, 'owner_only']);
  const o = await run(ownerOnly, { staff: { role: 'owner' } });
  expect(o.next).toHaveBeenCalled();
});
