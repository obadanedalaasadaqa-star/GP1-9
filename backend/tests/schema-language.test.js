// T-B7 (Phase 14, A4): the language column is additive and guarded.
const prisma = require('../src/lib/prisma');
const { ensureSchema } = require('../src/lib/schema');
const { registerUser, cleanup } = require('./helpers');

// ensureSchema runs twice over the remote pooler, which can be slow
// (security review: two runs hit 120 s), so this test gets 5 minutes.
const SLOW = 300_000;
afterAll(cleanup, SLOW);

test('ensureSchema twice changes nothing; the CHECK rejects other values; rows read en', async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await ensureSchema();
  await ensureSchema();
  console.log.mockRestore();
  const checks = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS n FROM pg_constraint
     WHERE conname = 'nexus_users_language_check' AND conrelid = 'nexus_users'::regclass`;
  expect(checks[0].n).toBe(1);
  const u = await registerUser();
  const row = await prisma.user.findUnique({ where: { id: u.user.id } });
  expect(row.language).toBe('en');
  await expect(prisma.$executeRaw`UPDATE nexus_users SET language = 'xx' WHERE id = ${u.user.id}`)
    .rejects.toThrow();
}, SLOW);
