// Stand-in for src/lib/mailer.js. Use at the top of a test file:
//   jest.mock('../src/lib/mailer', () => require('./mailerMock'));
// Records every code so tests can read the real 6-digit code, and every
// receipt copy in sentReceipts. Each record has the language the caller
// asked for (`lang`, Phase 14).
const sent = [];
const sentReceipts = [];
const sentReports = [];
const sentBudgetAlerts = [];
const sentWeekly = [];
const sentLogin = [];
const sentReset = [];
const sentPasswordChanged = [];
const sentLinked = [];

const sendVerificationEmail = jest.fn(async (to, firstName, code, lang = 'en') => {
  sent.push({ to, firstName, code, lang });
});

// Two-step sign-in codes (POST /api/auth/login/send-code).
const sendLoginCodeEmail = jest.fn(async (to, firstName, code, lang = 'en') => {
  sentLogin.push({ to, firstName, code, lang });
});

// Password reset codes (POST /api/auth/forgot-password). The route calls
// .catch() on the promise, like the store route.
const sendPasswordResetEmail = jest.fn(async (to, firstName, code, lang = 'en') => {
  sentReset.push({ to, firstName, code, lang });
});

// "Your password was changed" notices (POST /api/auth/reset-password).
const sendPasswordChangedEmail = jest.fn(async (to, firstName, lang = 'en') => {
  sentPasswordChanged.push({ to, firstName, lang });
});

// "Google is now connected" notices (POST /api/auth/google, on a link).
const sendProviderLinkedEmail = jest.fn(async (to, firstName, providerLabel, lang = 'en') => {
  sentLinked.push({ to, firstName, providerLabel, lang });
});

// Make the next reset-code send reject (like a Brevo error that repeats the
// address in its message). Nothing is recorded for that send.
function failResetSendOnce(message = 'send failed') {
  sendPasswordResetEmail.mockImplementationOnce(async () => {
    throw Object.assign(new Error(message), { code: 'MAIL_FAIL' });
  });
}

// Returns a promise like the real one: the store route calls .catch() on it.
const sendReceiptEmail = jest.fn(async (to, firstName, receipt, lang = 'en') => {
  sentReceipts.push({ to, firstName, receipt, lang });
});

// Spending report emails (POST /api/ai/report/email). `attachment` is the
// checked PDF ({ name, content: Buffer }) or null; nothing is ever sent.
const sendReportEmail = jest.fn(async (to, firstName, report, tz, lang = 'en', attachment = null) => {
  sentReports.push({ to, firstName, report, tz, lang, attachment });
});

// Budget alerts at 80% / 100% (lib/budgetAlerts.js).
const sendBudgetAlertEmail = jest.fn(async (to, firstName, alert, lang = 'en') => {
  sentBudgetAlerts.push({ to, firstName, alert, lang });
});

// Weekly summary emails (lib/weeklyJob.js).
const sendWeeklySummaryEmail = jest.fn(async (to, firstName, summary, lang = 'en') => {
  sentWeekly.push({ to, firstName, summary, lang });
});

// Last code sent to [email], or undefined.
function lastCodeFor(email) {
  for (let i = sent.length - 1; i >= 0; i--) {
    if (sent[i].to === email) return sent[i].code;
  }
  return undefined;
}

// Last sign-in code sent to [email], or undefined.
function lastLoginCodeFor(email) {
  for (let i = sentLogin.length - 1; i >= 0; i--) {
    if (sentLogin[i].to === email) return sentLogin[i].code;
  }
  return undefined;
}

// Last password reset code sent to [email], or undefined.
function lastResetCodeFor(email) {
  for (let i = sentReset.length - 1; i >= 0; i--) {
    if (sentReset[i].to === email) return sentReset[i].code;
  }
  return undefined;
}

// Last "connected" notice sent to [email], or undefined.
function lastLinkedFor(email) {
  for (let i = sentLinked.length - 1; i >= 0; i--) {
    if (sentLinked[i].to === email) return sentLinked[i];
  }
  return undefined;
}

module.exports = {
  mailProvider: () => null,
  isMailConfigured: () => false,
  sendVerificationEmail,
  sent,
  sendLoginCodeEmail,
  sentLogin,
  sendPasswordResetEmail,
  sentReset,
  failResetSendOnce,
  sendPasswordChangedEmail,
  sentPasswordChanged,
  sendProviderLinkedEmail,
  sentLinked,
  lastLinkedFor,
  sendReceiptEmail,
  sentReceipts,
  sendReportEmail,
  sentReports,
  sendBudgetAlertEmail,
  sentBudgetAlerts,
  sendWeeklySummaryEmail,
  sentWeekly,
  lastCodeFor,
  lastLoginCodeFor,
  lastResetCodeFor,
};
