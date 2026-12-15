// Phase 17: the shared receipt helpers.
jest.mock('../../src/lib/realtime', () => ({ emitToUser: jest.fn() }));
jest.mock('../../src/lib/mailer', () => ({ sendReceiptEmail: jest.fn() }));
jest.mock('../../src/lib/budgetAlerts', () => ({ checkBudgetAfterReceipt: jest.fn() }));

const { emitToUser } = require('../../src/lib/realtime');
const { sendReceiptEmail } = require('../../src/lib/mailer');
const { checkBudgetAfterReceipt } = require('../../src/lib/budgetAlerts');
const { toReceipt, afterReceipt } = require('../../src/lib/receiptInsert');

const row = {
  id: 'r1', userId: 'u1', storeId: 's1', storeName: 'Mart', storeSpecialty: 'Pets', category: 'Food', totalAmount: 2.5,
  items: ['Milk x2'], lineItems: [{ name: 'Milk', qty: 2, unitPrice: 1.25 }], pointsEarned: 2, createdAt: new Date(),
  customerFirstName: 'Lina', customerEmail: 'a@nexus.test', customerEmailVerified: true, customerLoyaltyPoints: 10, customerLanguage: 'en',
};
const tick = () => new Promise((r) => setImmediate(r));

beforeEach(() => { jest.clearAllMocks(); jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => jest.restoreAllMocks());

test('toReceipt has the app shape plus storeSpecialty (null when missing)', () => {
  expect(toReceipt(row)).toMatchObject({ id: 'r1', storeSpecialty: 'Pets', pointsEarned: 2 });
  expect(toReceipt({ ...row, storeSpecialty: undefined }).storeSpecialty).toBeNull();
  expect(Object.keys(toReceipt(row)).sort()).toEqual(['category', 'createdAt', 'id', 'items', 'lineItems', 'pointsEarned',
    'refundedAmount', 'storeId', 'storeName', 'storePoints', 'storeSpecialty', 'totalAmount', 'userId'].sort());
  expect(toReceipt(row).storePoints).toBeNull();
  const withPts = toReceipt({ ...row, loyaltyEarned: 12, loyaltySpent: 0, storeBalance: 140 }).storePoints;
  expect(withPts).toEqual({ earned: 12, spent: 0, refunded: 0, balance: 140 });
});

test('afterReceipt pushes live now, emails only when asked and verified, then checks the budget', async () => {
  afterReceipt(row, { emailCopy: false, tag: 'pos/bills' });
  expect(emitToUser).toHaveBeenCalledWith('u1', 'receipt:new', expect.objectContaining({ pointsEarned: 2, loyaltyPoints: 10 }));
  await tick();
  expect(sendReceiptEmail).not.toHaveBeenCalled();
  expect(checkBudgetAfterReceipt).toHaveBeenCalledTimes(1);
  afterReceipt(row, { emailCopy: true, tag: 'pos/bills' });
  afterReceipt({ ...row, customerEmailVerified: false }, { emailCopy: true, tag: 'pos/bills' });
  await tick();
  expect(sendReceiptEmail).toHaveBeenCalledTimes(1);
});

test('afterReceipt never throws when the push, the email or the budget check fails, and logs no email or name', async () => {
  emitToUser.mockImplementation(() => { throw new Error('socket down for a@nexus.test'); });
  sendReceiptEmail.mockRejectedValue(Object.assign(new Error('mail failed Lina a@nexus.test'), { code: 'EMAIL' }));
  checkBudgetAfterReceipt.mockRejectedValue(new Error('db'));
  expect(() => afterReceipt(row, { emailCopy: true, tag: 'pos/bills' })).not.toThrow();
  await tick();
  const logged = JSON.stringify(console.error.mock.calls);
  expect(console.error).toHaveBeenCalledTimes(3);
  expect(logged).not.toMatch(/a@nexus\.test|Lina/);
});
