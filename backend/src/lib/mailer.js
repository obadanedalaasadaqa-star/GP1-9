const nodemailer = require('nodemailer');
const { escapeHtml } = require('./html');
const { formatAmount } = require('./aiFormat');
const { localDateOf } = require('./aiDates');
const { stripBidi } = require('./bidi');
const emailText = require('./i18n/emailText');

// Every send… function takes the recipient's language as a last, optional
// argument ('en' by default). The caller passes the STORED user.language
// (D1), never the request header; only the report email uses the request
// language (Q-S2). English output is byte-identical to before for any input
// without bidi controls; values from users, stores and the AI are stripped of
// them in both languages (D3).
const isAr = (lang) => lang === 'ar';

// Dev mode (no mail provider): one log line. Arabic adds its subject, so a
// manual check can see the language without sending anything.
function devLog(line, lang, built) {
  console.log(isAr(lang) && built ? `${line} [ar] ${built.subject}` : line);
}

// Email providers, picked on every send (so tests can change the env):
//   1. Brevo HTTPS API (BREVO_API_KEY + MAIL_FROM). Works on Render.
//   2. Gmail SMTP with an App Password (GMAIL_USER + GMAIL_APP_PASSWORD).
//      Local only: Render blocks outgoing SMTP.
//   3. Nothing set: dev mode. Emails are not sent; the code (or a one-line
//      receipt summary) is printed to the server log instead.
function mailProvider() {
  if (process.env.BREVO_API_KEY && process.env.MAIL_FROM) return 'brevo';
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) return 'gmail';
  return null;
}

function isMailConfigured() {
  return mailProvider() !== null;
}

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';

// attachment: { name, content: Buffer } (the checked report PDF) or none.
// Brevo gets the server's own base64 of the checked bytes.
async function sendViaBrevo({ to, toName, subject, text, html, attachment }) {
  const res = await fetch(BREVO_URL, {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: process.env.MAIL_FROM_NAME || 'Nexus', email: process.env.MAIL_FROM },
      // Brevo answers 400 to an empty name, so leave it out when there is none.
      to: [{ email: to, ...(toName ? { name: toName } : {}) }],
      subject,
      textContent: text,
      htmlContent: html,
      ...(attachment ? { attachment: [{ content: attachment.content.toString('base64'), name: attachment.name }] } : {}),
    }),
    // A 3 MB upload from Render can take longer than a plain email.
    signal: AbortSignal.timeout(attachment ? 30000 : 10000),
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = await res.json();
      if (body?.message) message = body.message;
    } catch { /* non-JSON error body */ }
    throw new Error(`Brevo ${res.status}: ${message}`);
  }
}

let transporter = null;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD.replace(/\s/g, ''),
      },
    });
  }
  return transporter;
}

async function sendViaGmail({ to, subject, text, html, attachment }) {
  await getTransporter().sendMail({
    from: `"Nexus" <${process.env.GMAIL_USER}>`,
    to,
    subject,
    text,
    html,
    ...(attachment
      ? { attachments: [{ filename: attachment.name, content: attachment.content, contentType: 'application/pdf' }] }
      : {}),
  });
}

// Send through the configured provider. Callers handle dev mode first.
async function sendMail(message) {
  if (mailProvider() === 'brevo') return sendViaBrevo(message);
  return sendViaGmail(message);
}

// Shared dark Nexus card around the email body (body is already escaped HTML).
function card(body) {
  return `
      <div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;
                  background:#08111E;color:#E8EEF7;border-radius:16px">
        <h2 style="margin:0 0 4px;color:#D6A046;letter-spacing:-0.5px">NEXUS</h2>
        <p style="margin:0 0 24px;color:#8A9BB4;font-size:13px">Smart Expense Tracking &amp; Loyalty</p>
        ${body}
      </div>`;
}

async function sendVerificationEmail(to, firstName, code, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.verification({ firstName, code });
    if (!isMailConfigured()) return devLog(`[mail:dev] Verification code for ${to}: ${code}`, lang, built);
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Verification code for ${to}: ${code}`);
    return;
  }

  await sendMail({
    to,
    toName: firstName,
    subject: `${code} is your Nexus verification code`,
    text:
      `Hi ${firstName},\n\n` +
      `Your Nexus verification code is: ${code}\n\n` +
      `It expires in 10 minutes. If you didn't create a Nexus account, ignore this email.`,
    html: card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p>Your verification code is:</p>
        <p style="font-size:34px;font-weight:bold;letter-spacing:10px;color:#63D0C3;margin:16px 0">${escapeHtml(code)}</p>
        <p style="color:#8A9BB4;font-size:13px">It expires in 10 minutes.
          If you didn't create a Nexus account, you can ignore this email.</p>`),
  });
}

// Two-step sign-in code (routes/auth.js /login/send-code). Same fields as the
// verification email; every dynamic value is escaped.
async function sendLoginCodeEmail(to, firstName, code, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.loginCode({ firstName, code });
    if (!isMailConfigured()) return devLog(`[mail:dev] Sign-in code for ${to}: ${code}`, lang, built);
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Sign-in code for ${to}: ${code}`);
    return;
  }

  await sendMail({
    to,
    toName: firstName,
    subject: `${code} is your Nexus sign-in code`,
    text:
      `Hi ${firstName},\n\n` +
      `Someone (hopefully you) is signing in to Nexus. Your sign-in code is: ${code}\n\n` +
      `It expires in 10 minutes. If this wasn't you, change your password in the Nexus app.`,
    html: card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p>Someone (hopefully you) is signing in to Nexus. Your sign-in code is:</p>
        <p style="font-size:34px;font-weight:bold;letter-spacing:10px;color:#63D0C3;margin:16px 0">${escapeHtml(code)}</p>
        <p style="color:#8A9BB4;font-size:13px">It expires in 10 minutes.
          If this wasn't you, change your password in the Nexus app.</p>`),
  });
}

// Password reset code (routes/auth.js /forgot-password). Always sent to the
// stored address. The subject holds only the code, never the name.
async function sendPasswordResetEmail(to, firstName, code, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.passwordReset({ firstName, code });
    if (!isMailConfigured()) return devLog(`[mail:dev] Password reset code for ${to}: ${code}`, lang, built);
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Password reset code for ${to}: ${code}`);
    return;
  }

  await sendMail({
    to,
    toName: firstName,
    subject: `${code} is your Nexus password reset code`,
    text:
      `Hi ${firstName},\n\n` +
      `Your Nexus password reset code is: ${code}\n\n` +
      `It expires in 10 minutes. If you didn't ask to reset your password, ignore this email. ` +
      `Your password stays the same.`,
    html: card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p>Your password reset code is:</p>
        <p style="font-size:34px;font-weight:bold;letter-spacing:10px;color:#63D0C3;margin:16px 0">${escapeHtml(code)}</p>
        <p style="color:#8A9BB4;font-size:13px">It expires in 10 minutes.
          If you didn't ask to reset your password, ignore this email. Your password stays the same.</p>`),
  });
}

// Notice after a successful reset (routes/auth.js /reset-password). No code
// and no link, so it is safe even if someone else reads it.
async function sendPasswordChangedEmail(to, firstName, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.passwordChanged({ firstName });
    if (!isMailConfigured()) return devLog(`[mail:dev] Password changed notice for ${to}`, lang, built);
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Password changed notice for ${to}`);
    return;
  }

  await sendMail({
    to,
    toName: firstName,
    subject: 'Your Nexus password was changed',
    text:
      `Hi ${firstName},\n\n` +
      `Your Nexus password was just changed with a reset code.\n\n` +
      `If this wasn't you, reset your password again now from the Nexus sign-in screen.`,
    html: card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p>Your Nexus password was just changed with a reset code.</p>
        <p style="color:#8A9BB4;font-size:13px">If this wasn't you, reset your password again now
          from the Nexus sign-in screen.</p>`),
  });
}

// "Google is now connected" notice (Continue with Google linked to an
// existing account). Sent to the account's stored address, never the
// provider's. No code, no link. The advice names Forgot password because only
// a reset removes the link.
async function sendProviderLinkedEmail(to, firstName, providerLabel, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.providerLinked({ firstName, providerLabel });
    if (!isMailConfigured()) return devLog(`[mail:dev] ${providerLabel} connected notice for ${to}`, lang, built);
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  if (!isMailConfigured()) {
    console.log(`[mail:dev] ${providerLabel} connected notice for ${to}`);
    return;
  }

  const advice = 'If this wasn\'t you, tap Forgot password on the Nexus sign-in screen to set a new ' +
    'password, then use Sign out of all devices in Profile.';
  await sendMail({
    to,
    toName: firstName,
    subject: `${providerLabel} is now connected to Nexus`,
    text:
      `Marhaba ${firstName}, ${providerLabel} was just connected to your Nexus account, ` +
      `so you can sign in with Continue with ${providerLabel}.\n\n${advice}`,
    html: card(`
        <p>Marhaba ${escapeHtml(firstName)}, ${escapeHtml(providerLabel)} was just connected to your
          Nexus account, so you can sign in with Continue with ${escapeHtml(providerLabel)}.</p>
        <p style="color:#8A9BB4;font-size:13px">${advice}</p>`),
  });
}

// Copy of a receipt a store sent. items are the saved strings ("Milk x2").
async function sendReceiptEmail(to, firstName, receipt, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.receipt({ firstName, ...receipt });
    if (!isMailConfigured()) {
      return devLog(`[mail:dev] Receipt copy for ${to}: ${stripBidi(receipt.storeName)}, ` +
        `${Number(receipt.totalAmount).toFixed(2)} JD, +${receipt.pointsEarned} pts`, lang, built);
    }
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  const { totalAmount, pointsEarned, createdAt } = receipt;
  const storeName = stripBidi(receipt.storeName);
  const items = (receipt.items ?? []).map((item) => stripBidi(String(item)));
  const total = `${Number(totalAmount).toFixed(2)} JD`;
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Receipt copy for ${to}: ${storeName}, ${total}, +${pointsEarned} pts`);
    return;
  }

  const date = new Date(createdAt ?? Date.now()).toUTCString();
  const lines = (items ?? []).map((item) => String(item));
  await sendMail({
    to,
    toName: firstName,
    subject: `Your receipt from ${storeName}: ${total}`,
    text:
      `Hi ${firstName},\n\n` +
      `Your receipt from ${storeName} (${date}):\n` +
      lines.map((l) => `- ${l}`).join('\n') + '\n\n' +
      `Total: ${total}\nPoints earned: +${pointsEarned} pts\n\n` +
      `It is also saved in your Nexus Archive.`,
    html: card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p>Your receipt from <strong>${escapeHtml(storeName)}</strong></p>
        <p style="color:#8A9BB4;font-size:12px;margin-top:-8px">${escapeHtml(date)}</p>
        <ul style="padding-left:18px;margin:16px 0">
          ${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('\n          ')}
        </ul>
        <p style="font-size:26px;font-weight:bold;color:#E8EEF7;margin:16px 0 4px">${escapeHtml(total)}</p>
        <p style="color:#63D0C3;font-weight:bold;margin:0 0 16px">+${escapeHtml(pointsEarned)} pts</p>
        <p style="color:#8A9BB4;font-size:13px">It is also saved in your Nexus Archive.</p>`),
  });
}

const AI_MISSING = 'The AI summary is not available for this report.';
const REPORT_FOOTER = 'The numbers are calculated by Nexus from your receipts. The summary is written by AI.';
const REPORT_PDF_LINE = 'Your report is attached as a PDF, with the same charts as in the app.';

// "New", "—" or "+12%" for the comparison line.
function reportChange(c) {
  if (c.changePercent === null) return c.isNew ? 'New' : '—';
  return c.changePercent > 0 ? `+${c.changePercent}%` : `${c.changePercent}%`;
}

// A copy of [report] with the store names, categories and AI text stripped of
// bidi controls (D3). The input is never changed (it can be shared).
function stripReport(report) {
  const ai = report.ai?.status === 'ready'
    ? { ...report.ai, headline: stripBidi(report.ai.headline), narrative: stripBidi(report.ai.narrative),
      tips: (report.ai.tips ?? []).map(stripBidi) }
    : report.ai;
  return {
    ...report,
    ai,
    byCategory: report.byCategory.map((c) => ({ ...c, category: stripBidi(c.category) })),
    topStores: report.topStores.map((x) => ({ ...x, storeName: stripBidi(x.storeName) })),
    biggestReceipts: report.biggestReceipts.map((b) => ({
      ...b, storeName: stripBidi(b.storeName), category: stripBidi(b.category) })),
  };
}

// Spending report (routes/ai.js buildReport). Every dynamic string is escaped.
// tz: the user's offset in minutes, so receipt dates are their local dates.
// attachment: { name, content: Buffer }, the checked PDF the app made, or
// null. With it, one line says it is attached; without it the email is
// exactly as before. Dev mode drops it and logs only its size.
async function sendReportEmail(to, firstName, report, tz = 0, lang = 'en', attachment = null) {
  const pdfNote = attachment ? ` pdf=${attachment.content.length}` : '';
  if (isAr(lang)) {
    const built = emailText.ar.report({ firstName, report, tz, attached: !!attachment });
    if (!isMailConfigured()) {
      return devLog(`[mail:dev] Report for ${to}: ${report.range.label}, ${formatAmount(report.totals.total)} JD, ` +
        `AI ${report.ai?.status ?? 'none'}${pdfNote}`, lang, built);
    }
    return sendMail({ to, toName: stripBidi(firstName), ...built, ...(attachment ? { attachment } : {}) });
  }
  firstName = stripBidi(firstName);
  report = stripReport(report);
  const { range, previous, totals, comparison, ai } = report;
  const jd = (n) => `${formatAmount(n)} JD`;
  const aiReady = ai?.status === 'ready';
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Report for ${to}: ${range.label}, ${formatAmount(totals.total)} JD, AI ${ai?.status ?? 'none'}${pdfNote}`);
    return;
  }

  const day = (iso) => localDateOf(iso, tz);
  const diff = `${comparison.difference > 0 ? '+' : ''}${jd(comparison.difference)}`;

  // Plain-text version with the same content.
  const textLines = [
    `Hi ${firstName},`, '',
    `Your Nexus spending report: ${range.label}`, '',
    ...(attachment ? [REPORT_PDF_LINE, ''] : []),
    ...(aiReady ? [ai.headline, '', ai.narrative, ''] : [AI_MISSING, '']),
    `Total: ${jd(totals.total)}`, `Receipts: ${totals.receipts}`, `Average receipt: ${jd(totals.average)}`, '',
    `Compared with ${previous.label}: ${jd(comparison.previousTotal)} (${diff}, ${reportChange(comparison)})`, '',
    'By category:',
    ...report.byCategory.map((c) => `- ${c.category}: ${jd(c.total)} (${c.sharePercent}%, ${c.receipts} receipts)`),
    '', 'By month:',
    ...report.byMonth.map((m) => `- ${m.label}${m.partial ? ' (so far)' : ''}: ${jd(m.total)} (${m.receipts} receipts)`),
    '', 'Top stores:',
    ...report.topStores.map((s) => `- ${s.storeName}: ${jd(s.total)} (${s.receipts} receipts)`),
    '', 'Biggest receipts:',
    ...report.biggestReceipts.map((b) => `- ${day(b.date)} ${b.storeName} (${b.category}): ${jd(b.total)}`),
    ...(aiReady ? ['', 'Tips:', ...ai.tips.map((t) => `- ${t}`)] : []),
    '', REPORT_FOOTER,
  ];

  const muted = 'color:#8A9BB4;font-size:13px';
  const h3 = (t) => `<h3 style="margin:20px 0 8px;color:#D6A046;font-size:15px">${escapeHtml(t)}</h3>`;
  const rows = (items) => `<table style="width:100%;border-collapse:collapse;font-size:13px">${items.map(([a, b]) =>
    `<tr><td style="padding:4px 0;color:#E8EEF7">${a}</td><td style="padding:4px 0;text-align:right;color:#E8EEF7">${b}</td></tr>`).join('')}</table>`;

  const html = card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p style="margin:0 0 4px">Your spending report</p>
        <p style="${muted};margin-top:0">${escapeHtml(range.label)}</p>${attachment ? `
        <p style="${muted}">${escapeHtml(REPORT_PDF_LINE)}</p>` : ''}
        ${aiReady
    ? `<p style="font-size:17px;font-weight:bold;margin:16px 0 8px">${escapeHtml(ai.headline)}</p>
        <p style="line-height:1.5">${escapeHtml(ai.narrative)}</p>`
    : `<p style="${muted}">${escapeHtml(AI_MISSING)}</p>`}
        <p style="font-size:26px;font-weight:bold;margin:16px 0 4px">${escapeHtml(jd(totals.total))}</p>
        <p style="${muted};margin:0">${escapeHtml(totals.receipts)} receipts · average ${escapeHtml(jd(totals.average))}</p>
        ${h3(`Compared with ${previous.label}`)}
        <p style="margin:0">${escapeHtml(jd(comparison.previousTotal))} · ${escapeHtml(diff)} · ${escapeHtml(reportChange(comparison))}</p>
        ${h3('By category')}
        ${rows(report.byCategory.map((c) => [escapeHtml(c.category), `${escapeHtml(jd(c.total))} · ${escapeHtml(c.sharePercent)}%`]))}
        ${h3('By month')}
        ${rows(report.byMonth.map((m) => [`${escapeHtml(m.label)}${m.partial ? ' (so far)' : ''}`, escapeHtml(jd(m.total))]))}
        ${h3('Top stores')}
        ${rows(report.topStores.map((s) => [escapeHtml(s.storeName), escapeHtml(jd(s.total))]))}
        ${h3('Biggest receipts')}
        ${rows(report.biggestReceipts.map((b) => [`${escapeHtml(day(b.date))} · ${escapeHtml(b.storeName)} · ${escapeHtml(b.category)}`, escapeHtml(jd(b.total))]))}
        ${aiReady ? `${h3('Tips')}<ul style="padding-left:18px;margin:0">${ai.tips.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>` : ''}
        <p style="${muted};margin-top:24px">${escapeHtml(REPORT_FOOTER)}</p>`);

  await sendMail({
    to,
    toName: firstName,
    subject: `Your Nexus spending report: ${range.label}`,
    text: textLines.join('\n'),
    html,
    ...(attachment ? { attachment } : {}),
  });
}

const BUDGET_FOOTER = 'Change your budgets or turn these emails off in Nexus → Profile → Budgets & alerts.';

// Budget alert at 80% or 100% (lib/budgetAlerts.js). Every dynamic value is escaped.
async function sendBudgetAlertEmail(to, firstName, alert, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.budgetAlert({ firstName, alert });
    if (!isMailConfigured()) {
      return devLog(`[mail:dev] Budget alert for ${to}: ${stripBidi(alert.category)} ${alert.level}% ` +
        `(${formatAmount(alert.spent)} / ${formatAmount(alert.limit)} JD)`, lang, built);
    }
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  const { level, percent, spent, limit, remaining, overBy, monthLabel } = alert;
  const category = stripBidi(alert.category);
  const jd = (n) => `${formatAmount(n)} JD`;
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Budget alert for ${to}: ${category} ${level}% (${formatAmount(spent)} / ${formatAmount(limit)} JD)`);
    return;
  }

  const subject = level >= 100
    ? `You're over your ${category} budget for ${monthLabel}`
    : `You've used ${percent}% of your ${category} budget`;
  const used = `${jd(spent)} of ${jd(limit)} used (${percent}%)`;
  const left = overBy > 0 ? `Over by ${jd(overBy)}` : `${jd(remaining)} left`;
  const color = level >= 100 ? '#F06A63' : '#D6A046';
  await sendMail({
    to,
    toName: firstName,
    subject,
    text:
      `Hi ${firstName},\n\n` +
      `${category} budget, ${monthLabel}:\n${used}\n${left}\n\n${BUDGET_FOOTER}`,
    html: card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p style="margin:0 0 4px">Your <strong>${escapeHtml(category)}</strong> budget</p>
        <p style="color:#8A9BB4;font-size:13px;margin-top:0">${escapeHtml(monthLabel)}</p>
        <p style="font-size:26px;font-weight:bold;color:${color};margin:16px 0 4px">${escapeHtml(percent)}%</p>
        <p style="margin:0 0 4px">${escapeHtml(used)}</p>
        <p style="font-weight:bold;color:${color};margin:0 0 16px">${escapeHtml(left)}</p>
        <p style="color:#8A9BB4;font-size:13px">${escapeHtml(BUDGET_FOOTER)}</p>`),
  });
}

const WEEKLY_FOOTER = 'You get this because Weekly summary is on in Nexus → Profile.';

// "+12%", "-8%", "0%" or "—" (nothing the week before).
const weeklyChange = (p) => (p === null ? '—' : p > 0 ? `+${p}%` : `${p}%`);

// Weekly summary (lib/weeklyJob.js): numbers only, no AI text. Every dynamic
// value is escaped.
async function sendWeeklySummaryEmail(to, firstName, summary, lang = 'en') {
  if (isAr(lang)) {
    const built = emailText.ar.weeklySummary({ firstName, summary });
    if (!isMailConfigured()) {
      return devLog(`[mail:dev] Weekly summary for ${to}: ${summary.label}, ${formatAmount(summary.total)} JD`, lang, built);
    }
    return sendMail({ to, toName: stripBidi(firstName), ...built });
  }
  firstName = stripBidi(firstName);
  summary = {
    ...summary,
    topCategories: summary.topCategories.map((c) => ({ ...c, category: stripBidi(c.category) })),
    topStore: summary.topStore ? { ...summary.topStore, storeName: stripBidi(summary.topStore.storeName) } : summary.topStore,
    budgets: summary.budgets.map((b) => ({ ...b, category: stripBidi(b.category) })),
  };
  const jd = (n) => `${formatAmount(n)} JD`;
  if (!isMailConfigured()) {
    console.log(`[mail:dev] Weekly summary for ${to}: ${summary.label}, ${formatAmount(summary.total)} JD`);
    return;
  }

  const diff = `${summary.difference > 0 ? '+' : ''}${jd(summary.difference)}`;
  const change = `${diff} (${weeklyChange(summary.changePercent)}) vs the week before (${jd(summary.previousTotal)})`;
  const budgetLine = (b) => `${b.category} ${formatAmount(b.spent)} / ${formatAmount(b.limit)} JD (${b.percent}%)`;
  const textLines = [
    `Hi ${firstName},`, '',
    `Your Nexus week: ${summary.label}`, '',
    `Total: ${jd(summary.total)}`,
    `Receipts: ${summary.receipts} (average ${jd(summary.average)})`,
    `Change: ${change}`, '',
    'Top categories:',
    ...summary.topCategories.map((c) => `- ${c.category}: ${jd(c.total)}`),
    ...(summary.topStore ? ['', `Top store: ${summary.topStore.storeName} (${jd(summary.topStore.total)})`] : []),
    ...(summary.budgets.length ? ['', `Budgets this month (${summary.month}):`, ...summary.budgets.map((b) => `- ${budgetLine(b)}`)] : []),
    '', WEEKLY_FOOTER,
  ];

  const muted = 'color:#8A9BB4;font-size:13px';
  const h3 = (t) => `<h3 style="margin:20px 0 8px;color:#D6A046;font-size:15px">${escapeHtml(t)}</h3>`;
  const rows = (items) => `<table style="width:100%;border-collapse:collapse;font-size:13px">${items.map(([a, b]) =>
    `<tr><td style="padding:4px 0;color:#E8EEF7">${a}</td><td style="padding:4px 0;text-align:right;color:#E8EEF7">${b}</td></tr>`).join('')}</table>`;
  const budgetColor = (b) => (b.level === 'over' ? '#F06A63' : b.level === 'warning' ? '#D6A046' : '#E8EEF7');

  const html = card(`
        <p>Hi ${escapeHtml(firstName)},</p>
        <p style="margin:0 0 4px">Your week</p>
        <p style="${muted};margin-top:0">${escapeHtml(summary.label)}</p>
        <p style="font-size:26px;font-weight:bold;margin:16px 0 4px">${escapeHtml(jd(summary.total))}</p>
        <p style="${muted};margin:0">${escapeHtml(summary.receipts)} receipts · average ${escapeHtml(jd(summary.average))}</p>
        <p style="margin:8px 0 0">${escapeHtml(change)}</p>
        ${h3('Top categories')}
        ${rows(summary.topCategories.map((c) => [escapeHtml(c.category), escapeHtml(jd(c.total))]))}
        ${summary.topStore ? `${h3('Top store')}${rows([[escapeHtml(summary.topStore.storeName), escapeHtml(jd(summary.topStore.total))]])}` : ''}
        ${summary.budgets.length ? `${h3(`Budgets this month (${summary.month})`)}${rows(summary.budgets.map((b) => [
    escapeHtml(b.category),
    `<span style="color:${budgetColor(b)}">${escapeHtml(`${formatAmount(b.spent)} / ${formatAmount(b.limit)} JD (${b.percent}%)`)}</span>`]))}` : ''}
        <p style="${muted};margin-top:24px">${escapeHtml(WEEKLY_FOOTER)}</p>`);

  await sendMail({
    to,
    toName: firstName,
    subject: `Your Nexus week: ${summary.label}`,
    text: textLines.join('\n'),
    html,
  });
}

module.exports = {
  mailProvider, isMailConfigured, sendVerificationEmail, sendLoginCodeEmail, sendPasswordResetEmail,
  sendPasswordChangedEmail, sendProviderLinkedEmail, sendReceiptEmail, sendReportEmail, sendBudgetAlertEmail,
  sendWeeklySummaryEmail,
};
