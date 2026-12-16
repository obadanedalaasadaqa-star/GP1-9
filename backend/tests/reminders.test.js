// Extra 4: receipt reminder dates (S169, S170): PATCH /api/user/receipts/:id/reminders and GET /api/user/receipts?reminders=1.
jest.mock('../src/lib/mailer', () => require('./mailerMock'));
const request = require('supertest');
const prisma = require('../src/lib/prisma');
const { registerUser, makeApp, createTestStore, cleanup } = require('./helpers');

jest.setTimeout(120_000);
const GONE = 'This receipt is gone. It may have been deleted on another device.';
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
let app, a, b, store;
const put = (u, id, body) => request(app).patch(`/api/user/receipts/${id}/reminders`).set(auth(u.token)).send(body);
const list = (u, q = '?reminders=1') => request(app).get(`/api/user/receipts${q}`).set(auth(u.token));
const mk = (u, extra = {}) => prisma.receipt.create({
  data: { userId: u.user.id, source: 'user', storeName: 'Shop', category: 'Food', totalAmount: 5, items: [], pointsEarned: 0, ...extra },
});

beforeAll(async () => {
  app = makeApp();
  a = await registerUser(app);
  b = await registerUser(app);
  store = (await createTestStore('Food')).store;
});
afterAll(cleanup);

test('set, change and clear on an own receipt; the reply has the same shape and both dates', async () => {
  const r = await mk(a);
  let res = await put(a, r.id, { returnBy: day(3), warrantyUntil: day(60) });
  expect(res.status).toBe(200);
  expect(res.body.receipt).toMatchObject({ id: r.id, totalAmount: 5, source: 'user' });
  expect(res.body.receipt.returnBy.slice(0, 10)).toBe(day(3));
  expect(res.body.receipt.warrantyUntil.slice(0, 10)).toBe(day(60));
  res = await put(a, r.id, { returnBy: null, warrantyUntil: day(61) });
  expect(res.body.receipt.returnBy).toBeNull();
  expect(res.body.receipt.warrantyUntil.slice(0, 10)).toBe(day(61));
  res = await put(a, r.id, { returnBy: null, warrantyUntil: null });
  expect(res.body.receipt).toMatchObject({ returnBy: null, warrantyUntil: null });
});

test('S169: on a store receipt every column but the two dates stays; extra keys are 400 and change nothing', async () => {
  const r = await mk(a, { source: 'store', storeId: store.id, pointsEarned: 7, totalAmount: 12 });
  const before = await prisma.receipt.findUnique({ where: { id: r.id } });
  const bad = await put(a, r.id, { returnBy: day(1), warrantyUntil: null, totalAmount: 1, pointsEarned: 999 });
  expect(bad.status).toBe(400);
  expect(await prisma.receipt.findUnique({ where: { id: r.id } })).toEqual(before);
  expect((await put(a, r.id, { returnBy: day(1), warrantyUntil: day(2) })).status).toBe(200);
  const after = await prisma.receipt.findUnique({ where: { id: r.id } });
  expect({ ...after, returnBy: null, warrantyUntil: null }).toEqual({ ...before, returnBy: null, warrantyUntil: null });
  expect(after.returnBy).not.toBeNull();
});

test('S169: another user\'s, unknown and malformed ids are the same 404 and nothing changes', async () => {
  const r = await mk(a);
  const bodies = [];
  for (const id of [r.id, '00000000-0000-4000-8000-000000000000', 'abc', '%00']) {
    const res = await put(b, id, { returnBy: day(1), warrantyUntil: null });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe(GONE);
    bodies.push(res.text);
  }
  expect(new Set(bodies).size).toBe(1);
  expect((await prisma.receipt.findUnique({ where: { id: r.id } })).returnBy).toBeNull();
});

test('bad bodies and dates are 400', async () => {
  const r = await mk(a);
  const bad = [
    undefined, {}, [], { returnBy: day(1) }, { warrantyUntil: null }, { returnBy: day(1), warrantyUntil: null, x: 1 },
    { returnBy: '2026-02-30', warrantyUntil: null }, { returnBy: '2026-2-3', warrantyUntil: null },
    { returnBy: 5, warrantyUntil: null }, { returnBy: [day(1)], warrantyUntil: null },
    { returnBy: `${day(1)}T10:00:00Z`, warrantyUntil: null }, { returnBy: '', warrantyUntil: null },
    { returnBy: day(-3), warrantyUntil: null }, // more than a day before the receipt
    { returnBy: null, warrantyUntil: day(366 * 10 + 3) }, // more than 10 years and a day after it
  ];
  for (const body of bad) {
    const res = await request(app).patch(`/api/user/receipts/${r.id}/reminders`).set(auth(a.token)).send(body ?? undefined);
    expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 400]);
  }
  expect((await prisma.receipt.findUnique({ where: { id: r.id } })).returnBy).toBeNull();
  // the time-zone slack: one day before the receipt day, and ten years and a day after, are fine
  expect((await put(a, r.id, { returnBy: day(-1), warrantyUntil: null })).status).toBe(200);
});

describe('GET ?reminders=1 (S170)', () => {
  test('lists only this user\'s receipts with a date from yesterday on, soonest first, and finds one older than the latest 50', async () => {
    const c = await registerUser(app);
    const old = await mk(c, { createdAt: new Date(Date.now() - 200 * 86400000), warrantyUntil: new Date(day(9)) });
    for (let i = 0; i < 55; i += 1) await mk(c, { createdAt: new Date(Date.now() - i * 60000) });
    const soon = await mk(c, { returnBy: new Date(day(1)) });
    await mk(c, { returnBy: new Date(day(-5)) }); // passed
    await mk(c, { returnBy: new Date(day(-5)), warrantyUntil: new Date(day(20)) }); // one date passed, one coming
    await mk(b, { returnBy: new Date(day(1)) }); // somebody else's
    const res = await list(c);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3); // the one whose only date passed is left out
    expect(res.body[0].id).toBe(soon.id);
    expect(res.body[1].id).toBe(old.id);
    expect(res.body.every((r) => r.storePoints === null)).toBe(true);
    const plain = await list(c, '');
    expect(plain.body).toHaveLength(50); // the old route is unchanged
  });

  test('51 reminders return 50, and bad modes are 400', async () => {
    const c = await registerUser(app);
    await prisma.$executeRaw`INSERT INTO nexus_receipts (id, "userId", "storeName", category, "totalAmount", items, source, "returnBy")
      SELECT gen_random_uuid()::text, ${c.user.id}, 'S', 'Food', 1, '[]'::jsonb, 'user', CURRENT_DATE + 3 FROM generate_series(1, 51)`;
    expect((await list(c)).body).toHaveLength(50);
    for (const q of ['?reminders=1&reminders=1', '?reminders=2', '?reminders=', '?reminders=1&from=2026-01-01', '?reminders=1&to=2026-01-01']) {
      expect([q, (await list(c, q)).status]).toEqual([q, 400]);
    }
  });
});
