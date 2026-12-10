// Phase 22: the per-business daily AI cap and token record (S91).
const prisma = require('../src/lib/prisma');
const { KINDS, takeQuota, recordTokens, takeBusinessQuota, recordBusinessTokens } = require('../src/lib/aiUsage');
const { cleanup } = require('./helpers');
const P = require('./posHelpers');
const { createApp } = require('../src/app');

jest.setTimeout(60_000);
let bid;
beforeAll(async () => {
  const biz = await P.registerBusiness(createApp({ rateLimit: false }));
  bid = biz.business.id;
});
afterAll(async () => { await P.cleanupPos(); await cleanup(); });
const row = (kind) => prisma.$queryRaw`SELECT count, "inputTokens", "outputTokens" FROM nexus_business_ai_usage WHERE "businessId" = ${bid} AND kind = ${kind}`;

test('parallel calls at the last slot give it to exactly one', async () => {
  const res = await Promise.all(Array.from({ length: 5 }, () => takeBusinessQuota(bid, KINDS.bizChat, 2)));
  expect(res.filter((r) => r === null)).toHaveLength(3);
  expect(res.filter((r) => r !== null).sort()).toEqual([0, 1]);
  expect(await takeBusinessQuota(bid, KINDS.bizChat, 2)).toBeNull();
});

test('tokens are added without using a slot, and kinds count separately', async () => {
  await recordBusinessTokens(bid, KINDS.bizReport, { input: 100, output: 40 });
  await recordBusinessTokens(bid, KINDS.bizReport, { input: 5, output: 1 });
  expect(Number((await row('biz_report'))[0].count)).toBe(0);
  expect((await row('biz_report'))[0]).toMatchObject({ inputTokens: 105, outputTokens: 41 });
  expect(await takeBusinessQuota(bid, KINDS.bizReport, 1)).toBe(0);
});

test('S91: a business kind never lands in the user table, nor the reverse', async () => {
  await expect(takeBusinessQuota(bid, 'chat', 5)).rejects.toThrow('bad usage kind');
  await expect(takeQuota('u', 'biz_chat', 5)).rejects.toThrow('bad usage kind');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await recordTokens('u', 'biz_chat', { input: 1, output: 1 }); // best effort: logged, never thrown
  await recordBusinessTokens(bid, 'chat', { input: 1, output: 1 });
  expect(console.error).toHaveBeenCalledTimes(2);
  console.error.mockRestore();
  expect((await prisma.$queryRaw`SELECT 1 FROM nexus_ai_usage WHERE kind = 'biz_chat'`)).toHaveLength(0);
});
