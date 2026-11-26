// Arabic emails (Phase 14, Q1b). One builder per email kind, each returning
// { subject, text, html }. The English emails stay in mailer.js, byte for
// byte as before. Rules:
// - D1: the caller picks the language from the recipient's stored row.
// - D2: codes are 6 ASCII digits, in <span dir="ltr"> in HTML; code-email
//   subjects hold only the code and fixed words, never a name.
// - D3: every value from a user, a store or the AI goes through stripBidi;
//   in HTML it is also escaped and wrapped in <bdi>.
// - D4: the security notices keep "if this wasn't you" and add no link.
// - Dates are rebuilt from the machine fields with months.js (Gregorian
//   names, Q11), never translated from the English labels.
const { escapeHtml } = require('../html');
const { formatAmount } = require('../aiFormat');
const { localDateOf } = require('../aiDates');
const { stripBidi } = require('../bidi');
const {
  MONTHS_AR, categoryAr, monthLabelAr, rangeLabelAr, dateTimeAr,
} = require('./months');

const jd = (n) => `${formatAmount(n)} د.أ`;
// A user/store/AI value: stripped for text, stripped + escaped + isolated for HTML.
const t = (v) => stripBidi(String(v ?? ''));
const h = (v) => `<bdi>${escapeHtml(stripBidi(String(v ?? '')))}</bdi>`;
const code = (c) => `<span dir="ltr">${escapeHtml(c)}</span>`;
const muted = 'color:#8A9BB4;font-size:13px';

/** The dark Nexus card, right to left. [body] is already-escaped HTML. */
function card(body) {
  return `<html dir="rtl" lang="ar"><body>
      <div dir="rtl" style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;
                  background:#08111E;color:#E8EEF7;border-radius:16px;text-align:right">
        <h2 style="margin:0 0 4px;color:#D6A046;letter-spacing:-0.5px" dir="ltr">NEXUS</h2>
        <p style="margin:0 0 24px;color:#8A9BB4;font-size:13px">تتبّع الإنفاق والولاء</p>
        ${body}
      </div></body></html>`;
}

const codeBlock = (c) =>
  `<p style="font-size:34px;font-weight:bold;letter-spacing:10px;color:#63D0C3;margin:16px 0">${code(c)}</p>`;

/** «+12%», «-8%», «جديد» or «—» for a report comparison (signed number LTR in HTML). */
function reportChangeAr(c) {
  if (c.changePercent === null || c.changePercent === undefined) return c.isNew ? 'جديد' : '—';
  return c.changePercent > 0 ? `+${c.changePercent}%` : `${c.changePercent}%`;
}

const receiptsAr = (n) => (n === 1 ? 'إيصال واحد' : n === 2 ? 'إيصالان'
  : n % 100 >= 3 && n % 100 <= 10 ? `${n} إيصالات` : `${n} إيصال`);

const ar = {
  verification({ firstName, code: c }) {
    return {
      subject: `${c} رمز التأكيد في Nexus`,
      text: `مرحبا ${t(firstName)}،\n\nرمز التأكيد في Nexus: ${c}\n\n` +
        'صالح لمدة 10 دقائق. إن لم يكن الحساب في Nexus حسابك، يمكن تجاهل هذه الرسالة.',
      html: card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p>رمز التأكيد:</p>
        ${codeBlock(c)}
        <p style="${muted}">صالح لمدة 10 دقائق. إن لم يكن الحساب في Nexus حسابك، يمكن تجاهل هذه الرسالة.</p>`),
    };
  },

  loginCode({ firstName, code: c }) {
    const warn = 'صالح لمدة 10 دقائق. إن لم يكن هذا أنت، يلزم تغيير كلمة المرور من تطبيق Nexus.';
    return {
      subject: `${c} رمز الدخول إلى Nexus`,
      text: `مرحبا ${t(firstName)}،\n\nهناك محاولة دخول إلى Nexus (نرجو أنها منك). رمز الدخول: ${c}\n\n${warn}`,
      html: card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p>هناك محاولة دخول إلى Nexus (نرجو أنها منك). رمز الدخول:</p>
        ${codeBlock(c)}
        <p style="${muted}">${warn}</p>`),
    };
  },

  passwordReset({ firstName, code: c }) {
    const note = 'صالح لمدة 10 دقائق. إن لم يكن طلب إعادة التعيين منك، يمكن تجاهل هذه الرسالة، وتبقى كلمة المرور كما هي.';
    return {
      subject: `${c} رمز إعادة تعيين كلمة المرور في Nexus`,
      text: `مرحبا ${t(firstName)}،\n\nرمز إعادة تعيين كلمة المرور في Nexus: ${c}\n\n${note}`,
      html: card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p>رمز إعادة تعيين كلمة المرور:</p>
        ${codeBlock(c)}
        <p style="${muted}">${note}</p>`),
    };
  },

  passwordChanged({ firstName }) {
    const warn = 'إن لم يكن هذا أنت، يلزم إعادة تعيين كلمة المرور الآن من شاشة الدخول في Nexus.';
    return {
      subject: 'تم تغيير كلمة المرور في Nexus',
      text: `مرحبا ${t(firstName)}،\n\nتم للتو تغيير كلمة المرور في Nexus باستخدام رمز إعادة التعيين.\n\n${warn}`,
      html: card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p>تم للتو تغيير كلمة المرور في Nexus باستخدام رمز إعادة التعيين.</p>
        <p style="${muted}">${warn}</p>`),
    };
  },

  providerLinked({ firstName, providerLabel }) {
    const p = t(providerLabel);
    const warn = 'إن لم يكن هذا أنت، يلزم الضغط على «نسيت كلمة المرور» في شاشة الدخول في Nexus لتعيين كلمة مرور جديدة، ' +
      'ثم استخدام «الخروج من كل الأجهزة» في «حسابي».';
    return {
      subject: `تم ربط ${p} بـ Nexus`,
      text: `مرحبا ${t(firstName)}، تم للتو ربط ${p} بحسابك في Nexus، ` +
        `فيمكنك الدخول باستخدام «المتابعة باستخدام ${p}».\n\n${warn}`,
      html: card(`
        <p>مرحبا ${h(firstName)}، تم للتو ربط ${h(providerLabel)} بحسابك في Nexus،
          فيمكنك الدخول باستخدام «المتابعة باستخدام ${h(providerLabel)}».</p>
        <p style="${muted}">${warn}</p>`),
    };
  },

  receipt({ firstName, storeName, items, totalAmount, pointsEarned, createdAt }) {
    const total = `${Number(totalAmount).toFixed(2)} د.أ`;
    const date = dateTimeAr(createdAt ?? Date.now());
    const lines = (items ?? []).map((item) => String(item));
    return {
      subject: `إيصالك من ${t(storeName)}: ${total}`,
      text: `مرحبا ${t(firstName)}،\n\n` +
        `إيصالك من ${t(storeName)} (${date}):\n` +
        lines.map((l) => `- ${t(l)}`).join('\n') + '\n\n' +
        `المجموع: ${total}\nالنقاط المكتسبة: +${pointsEarned} نقطة\n\n` +
        'وهو محفوظ أيضًا في أرشيف Nexus.',
      html: card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p>إيصالك من <strong>${h(storeName)}</strong></p>
        <p style="color:#8A9BB4;font-size:12px;margin-top:-8px">${escapeHtml(date)}</p>
        <ul style="padding-right:18px;padding-left:0;margin:16px 0">
          ${lines.map((l) => `<li>${h(l)}</li>`).join('\n          ')}
        </ul>
        <p style="font-size:26px;font-weight:bold;color:#E8EEF7;margin:16px 0 4px">${escapeHtml(total)}</p>
        <p style="color:#63D0C3;font-weight:bold;margin:0 0 16px"><span dir="ltr">+${escapeHtml(pointsEarned)}</span> نقطة</p>
        <p style="${muted}">وهو محفوظ أيضًا في أرشيف Nexus.</p>`),
    };
  },

  // attached: the app's PDF goes with it; adds one line after the range.
  report({ firstName, report, tz = 0, attached = false }) {
    const { range, previous, totals, comparison, ai } = report;
    const aiReady = ai?.status === 'ready';
    const rangeLabel = rangeLabelAr(range.from, range.to);
    const prevLabel = rangeLabelAr(previous.from, previous.to);
    const day = (iso) => localDateOf(iso, tz);
    const diff = `${comparison.difference > 0 ? '+' : ''}${formatAmount(comparison.difference)}`;
    const change = reportChangeAr(comparison);
    const aiMissing = 'الملخص الذكي غير متاح لهذا التقرير.';
    const footer = 'الأرقام يحسبها Nexus من إيصالاتك. والملخص من الذكاء الاصطناعي.';
    const pdfLine = 'أرفقنا التقرير بصيغة PDF، بالرسوم نفسها التي في التطبيق.';
    const monthName = (m) => `${monthLabelAr(m.month)}${m.partial ? ' (حتى الآن)' : ''}`;
    const cat = (c) => categoryAr(c);

    const textLines = [
      `مرحبا ${t(firstName)}،`, '',
      `تقرير إنفاقك في Nexus: ${rangeLabel}`, '',
      ...(attached ? [pdfLine, ''] : []),
      ...(aiReady ? [t(ai.headline), '', t(ai.narrative), ''] : [aiMissing, '']),
      `المجموع: ${jd(totals.total)}`, `الإيصالات: ${totals.receipts}`, `متوسط الإيصال: ${jd(totals.average)}`, '',
      `مقارنة بـ ${prevLabel}: ${jd(comparison.previousTotal)} (${diff} د.أ، ${change})`, '',
      'حسب الفئة:',
      ...report.byCategory.map((c) => `- ${t(cat(c.category))}: ${jd(c.total)} (${c.sharePercent}%، ${receiptsAr(c.receipts)})`),
      '', 'حسب الشهر:',
      ...report.byMonth.map((m) => `- ${monthName(m)}: ${jd(m.total)} (${receiptsAr(m.receipts)})`),
      '', 'أكبر المتاجر:',
      ...report.topStores.map((s) => `- ${t(s.storeName)}: ${jd(s.total)} (${receiptsAr(s.receipts)})`),
      '', 'أكبر الإيصالات:',
      ...report.biggestReceipts.map((b) => `- ${day(b.date)} ${t(b.storeName)} (${t(cat(b.category))}): ${jd(b.total)}`),
      ...(aiReady ? ['', 'نصائح:', ...ai.tips.map((tip) => `- ${t(tip)}`)] : []),
      '', footer,
    ];

    const h3 = (x) => `<h3 style="margin:20px 0 8px;color:#D6A046;font-size:15px">${escapeHtml(x)}</h3>`;
    const rows = (items) => `<table dir="rtl" style="width:100%;border-collapse:collapse;font-size:13px">${items.map(([a, b]) =>
      `<tr><td style="padding:4px 0;color:#E8EEF7;text-align:right">${a}</td><td style="padding:4px 0;text-align:left;color:#E8EEF7">${b}</td></tr>`).join('')}</table>`;

    const html = card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p style="margin:0 0 4px">تقرير إنفاقك</p>
        <p style="${muted};margin-top:0">${escapeHtml(rangeLabel)}</p>${attached ? `
        <p style="${muted}">${escapeHtml(pdfLine)}</p>` : ''}
        ${aiReady
    ? `<p dir="auto" style="font-size:17px;font-weight:bold;margin:16px 0 8px">${h(ai.headline)}</p>
        <p dir="auto" style="line-height:1.5">${h(ai.narrative)}</p>`
    : `<p style="${muted}">${escapeHtml(aiMissing)}</p>`}
        <p style="font-size:26px;font-weight:bold;margin:16px 0 4px">${escapeHtml(jd(totals.total))}</p>
        <p style="${muted};margin:0">${escapeHtml(receiptsAr(totals.receipts))} · المتوسط ${escapeHtml(jd(totals.average))}</p>
        ${h3(`مقارنة بـ ${prevLabel}`)}
        <p style="margin:0">${escapeHtml(jd(comparison.previousTotal))} · <span dir="ltr">${escapeHtml(diff)}</span> د.أ · <span dir="ltr">${escapeHtml(change)}</span></p>
        ${h3('حسب الفئة')}
        ${rows(report.byCategory.map((c) => [h(cat(c.category)), `${escapeHtml(jd(c.total))} · ${escapeHtml(c.sharePercent)}%`]))}
        ${h3('حسب الشهر')}
        ${rows(report.byMonth.map((m) => [escapeHtml(monthName(m)), escapeHtml(jd(m.total))]))}
        ${h3('أكبر المتاجر')}
        ${rows(report.topStores.map((s) => [h(s.storeName), escapeHtml(jd(s.total))]))}
        ${h3('أكبر الإيصالات')}
        ${rows(report.biggestReceipts.map((b) => [`${escapeHtml(day(b.date))} · ${h(b.storeName)} · ${h(cat(b.category))}`, escapeHtml(jd(b.total))]))}
        ${aiReady ? `${h3('نصائح')}<ul style="padding-right:18px;padding-left:0;margin:0">${ai.tips.map((tip) => `<li>${h(tip)}</li>`).join('')}</ul>` : ''}
        <p style="${muted};margin-top:24px">${escapeHtml(footer)}</p>`);

    return { subject: `تقرير إنفاقك في Nexus: ${rangeLabel}`, text: textLines.join('\n'), html };
  },

  budgetAlert({ firstName, alert }) {
    const { category, level, percent, spent, limit, remaining, overBy, month, monthLabel } = alert;
    const monthText = month ? monthLabelAr(month) : t(monthLabel);
    const name = t(categoryAr(category));
    const subject = level >= 100
      ? `تجاوزت ميزانية ${name} لشهر ${monthText}`
      : `استُخدم ${percent}% من ميزانية ${name}`;
    const used = `استُخدم ${jd(spent)} من ${jd(limit)} (${percent}%)`;
    const left = overBy > 0 ? `تجاوز بمقدار ${jd(overBy)}` : `المتبقي ${jd(remaining)}`;
    const footer = 'تغيير الميزانيات أو إيقاف هذه الرسائل من Nexus ← حسابي ← الميزانيات والتنبيهات.';
    const color = level >= 100 ? '#F06A63' : '#D6A046';
    return {
      subject,
      text: `مرحبا ${t(firstName)}،\n\nميزانية ${name}، ${monthText}:\n${used}\n${left}\n\n${footer}`,
      html: card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p style="margin:0 0 4px">ميزانية <strong>${h(categoryAr(category))}</strong></p>
        <p style="${muted};margin-top:0">${escapeHtml(monthText)}</p>
        <p style="font-size:26px;font-weight:bold;color:${color};margin:16px 0 4px">${escapeHtml(percent)}%</p>
        <p style="margin:0 0 4px">${escapeHtml(used)}</p>
        <p style="font-weight:bold;color:${color};margin:0 0 16px">${escapeHtml(left)}</p>
        <p style="${muted}">${escapeHtml(footer)}</p>`),
    };
  },

  weeklySummary({ firstName, summary }) {
    const label = rangeLabelAr(summary.from, summary.to);
    const monthText = summary.monthKey ? monthLabelAr(summary.monthKey) : t(summary.month);
    const diff = `${summary.difference > 0 ? '+' : ''}${formatAmount(summary.difference)}`;
    const pct = summary.changePercent === null ? '—' : summary.changePercent > 0 ? `+${summary.changePercent}%` : `${summary.changePercent}%`;
    const change = `${diff} د.أ (${pct}) مقارنة بالأسبوع السابق (${jd(summary.previousTotal)})`;
    const footer = 'تصلك هذه الرسالة لأن «الملخص الأسبوعي» مفعّل في Nexus ← حسابي.';
    const budgetLine = (b) => `${t(categoryAr(b.category))} ${formatAmount(b.spent)} / ${formatAmount(b.limit)} د.أ (${b.percent}%)`;
    const textLines = [
      `مرحبا ${t(firstName)}،`, '',
      `أسبوعك في Nexus: ${label}`, '',
      `المجموع: ${jd(summary.total)}`,
      `الإيصالات: ${summary.receipts} (المتوسط ${jd(summary.average)})`,
      `التغيّر: ${change}`, '',
      'أعلى الفئات:',
      ...summary.topCategories.map((c) => `- ${t(categoryAr(c.category))}: ${jd(c.total)}`),
      ...(summary.topStore ? ['', `أكبر متجر: ${t(summary.topStore.storeName)} (${jd(summary.topStore.total)})`] : []),
      ...(summary.budgets.length ? ['', `ميزانيات هذا الشهر (${monthText}):`, ...summary.budgets.map((b) => `- ${budgetLine(b)}`)] : []),
      '', footer,
    ];
    const h3 = (x) => `<h3 style="margin:20px 0 8px;color:#D6A046;font-size:15px">${escapeHtml(x)}</h3>`;
    const rows = (items) => `<table dir="rtl" style="width:100%;border-collapse:collapse;font-size:13px">${items.map(([a, b]) =>
      `<tr><td style="padding:4px 0;color:#E8EEF7;text-align:right">${a}</td><td style="padding:4px 0;text-align:left;color:#E8EEF7">${b}</td></tr>`).join('')}</table>`;
    const budgetColor = (b) => (b.level === 'over' ? '#F06A63' : b.level === 'warning' ? '#D6A046' : '#E8EEF7');
    const html = card(`
        <p>مرحبا ${h(firstName)}،</p>
        <p style="margin:0 0 4px">أسبوعك</p>
        <p style="${muted};margin-top:0">${escapeHtml(label)}</p>
        <p style="font-size:26px;font-weight:bold;margin:16px 0 4px">${escapeHtml(jd(summary.total))}</p>
        <p style="${muted};margin:0">${escapeHtml(receiptsAr(summary.receipts))} · المتوسط ${escapeHtml(jd(summary.average))}</p>
        <p style="margin:8px 0 0">${escapeHtml(change)}</p>
        ${h3('أعلى الفئات')}
        ${rows(summary.topCategories.map((c) => [h(categoryAr(c.category)), escapeHtml(jd(c.total))]))}
        ${summary.topStore ? `${h3('أكبر متجر')}${rows([[h(summary.topStore.storeName), escapeHtml(jd(summary.topStore.total))]])}` : ''}
        ${summary.budgets.length ? `${h3(`ميزانيات هذا الشهر (${monthText})`)}${rows(summary.budgets.map((b) => [
    h(categoryAr(b.category)),
    `<span style="color:${budgetColor(b)}">${escapeHtml(`${formatAmount(b.spent)} / ${formatAmount(b.limit)} د.أ (${b.percent}%)`)}</span>`]))}` : ''}
        <p style="${muted};margin-top:24px">${escapeHtml(footer)}</p>`);
    return { subject: `أسبوعك في Nexus: ${label}`, text: textLines.join('\n'), html };
  },
};

module.exports = { ar, MONTHS_AR };
