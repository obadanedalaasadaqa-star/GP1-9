// Arabic for every user-facing error text the API sends (Phase 14, Q1).
// translateError() is pure (B1): its only input is the English text. EXACT is
// a fixed table; PATTERNS cover the texts with a number in them, each anchored
// ^…$ with digit-only captures. Digits stay 0-9 (Q2). A new English error
// text without an entry here fails tests/unit/errorsAr.test.js (T-B3).
const { MIN_LIMIT, MAX_LIMIT } = require('../budgets');
const { MAX_BOUNDS } = require('../stats');
const { MAX_NAME } = require('../names');
const { RULE_TEXTS } = require('../password');

/** «{n} ثانية» etc.: the Arabic counted noun for [n] (forms: one, two, few 3-10, many 11+). */
function counted(n, { one, two, few, many }) {
  if (n === 1) return one;
  if (n === 2) return two;
  const mod = n % 100;
  if (mod >= 3 && mod <= 10) return few.replace('{n}', String(n));
  return many.replace('{n}', String(n));
}

const EXACT = {
  // app.js (B5) and the auth middleware
  'Invalid JSON body.': 'نص الطلب ليس JSON صحيحًا.',
  'Invalid request.': 'الطلب غير صالح.',
  'Request body is too large.': 'نص الطلب كبير جدًا.',
  'Unsupported request body.': 'نص الطلب غير مدعوم.',
  'Internal server error': 'حدث خطأ في الخادم',
  'Unauthorized — no token': 'غير مصرّح — لا يوجد رمز دخول',
  'Unauthorized — invalid token': 'غير مصرّح — رمز الدخول غير صالح',
  'Could not check your session. Try again.': 'تعذّر التحقق من جلستك. يمكنك المحاولة مرة أخرى.',

  // routes/auth.js
  "Google sign-in didn't go through. Try again.": 'لم يكتمل الدخول باستخدام Google. يمكنك المحاولة مرة أخرى.',
  "Your Google email isn't verified yet. Verify it in your Google account, then try again.":
    'بريد Google غير مؤكَّد بعد. يلزم تأكيده من حساب Google ثم المحاولة مرة أخرى.',
  'This email already has a Nexus account. Enter its password once to connect Google.':
    'لهذا البريد حساب في Nexus. يلزم إدخال كلمة مروره مرة واحدة لربط Google.',
  "That password doesn't match. Try again, or tap Forgot password.":
    'كلمة المرور غير مطابقة. يمكنك المحاولة مرة أخرى، أو الضغط على «نسيت كلمة المرور».',
  'This Nexus account is connected to a different Google account. Use that one, or sign in with your password.':
    'حساب Nexus هذا مرتبط بحساب Google آخر. يمكنك استخدام ذلك الحساب، أو الدخول بكلمة المرور.',
  "Google sign-in isn't available right now. Try again soon, or use your email and password.":
    'الدخول باستخدام Google غير متاح الآن. يمكنك المحاولة قريبًا، أو الدخول بالبريد وكلمة المرور.',
  "Google sign-in can't be used with this email. Sign in with your email and password instead.":
    'لا يمكن استخدام الدخول باستخدام Google مع هذا البريد. يلزم الدخول بالبريد وكلمة المرور.',
  "Sign-in didn't go through. Try again.": 'لم يكتمل تسجيل الدخول. يمكنك المحاولة مرة أخرى.',
  'First name, last name, email, and password are required.': 'الاسم الأول واسم العائلة والبريد وكلمة المرور مطلوبة.',
  'Email already registered.': 'هذا البريد مسجّل من قبل.',
  'Registration failed. Please try again.': 'تعذّر إنشاء الحساب. يمكنك المحاولة مرة أخرى.',
  'Email and password are required.': 'البريد وكلمة المرور مطلوبان.',
  'Invalid email or password.': 'البريد أو كلمة المرور غير صحيحة.',
  'Login failed. Please try again.': 'تعذّر تسجيل الدخول. يمكنك المحاولة مرة أخرى.',
  'Failed to send code.': 'تعذّر إرسال الرمز.',
  'Enter the 6-digit code.': 'يلزم إدخال الرمز المكوّن من 6 أرقام.',
  'Reset failed. Please try again.': 'تعذّرت إعادة التعيين. يمكنك المحاولة مرة أخرى.',

  // routes/user.js
  'Failed to load profile.': 'تعذّر تحميل الحساب.',
  'Set a password before changing your email.': 'يلزم تعيين كلمة مرور قبل تغيير البريد.',
  'Current password is required to change your email.': 'كلمة المرور الحالية مطلوبة لتغيير البريد.',
  'Current password is incorrect.': 'كلمة المرور الحالية غير صحيحة.',
  'Failed to update profile.': 'تعذّر تحديث الحساب.',
  'You sign in with Google. Confirm with Google instead.': 'حسابك مرتبط بـ Google. يلزم التأكيد عبر Google بدلًا من كلمة المرور.',
  "That's a different Google account.": 'هذا حساب Google مختلف.',
  'Failed to delete the account.': 'تعذّر حذف الحساب.',
  'Failed to load prices.': 'تعذّر تحميل الأسعار.',
  'Email is already verified.': 'البريد مؤكَّد من قبل.',
  'This code is no longer valid. Tap "Resend code" for a new one.': 'هذا الرمز لم يعد صالحًا. يمكن طلب رمز جديد من «إعادة إرسال الرمز».',
  'This code was sent to a different address. Tap "Resend code" for a new one.': 'أُرسل هذا الرمز إلى بريد آخر. يمكن طلب رمز جديد من «إعادة إرسال الرمز».',
  'Failed to verify email.': 'تعذّر تأكيد البريد.',
  'Current and new password are required.': 'كلمة المرور الحالية والجديدة مطلوبتان.',
  'New password must be different from the current one.': 'يلزم أن تختلف كلمة المرور الجديدة عن الحالية.',
  'You sign in with Google. Use Set a password in Profile first.': 'دخولك باستخدام Google. يلزم أولًا «تعيين كلمة مرور» من «حسابي».',
  'Failed to update password.': 'تعذّر تحديث كلمة المرور.',
  'loginTwoFactor must be true or false.': 'قيمة loginTwoFactor يجب أن تكون true أو false.',
  'Set a password before turning on two-step sign-in.': 'يلزم تعيين كلمة مرور قبل تفعيل الدخول بخطوتين.',
  'Verify your email before turning on two-step sign-in.': 'يلزم تأكيد البريد قبل تفعيل الدخول بخطوتين.',
  'Current password is required to turn off two-step sign-in.': 'كلمة المرور الحالية مطلوبة لإيقاف الدخول بخطوتين.',
  'Failed to save settings.': 'تعذّر حفظ الإعدادات.',
  'Failed to sign out.': 'تعذّر تسجيل الخروج.',
  'Nothing to update.': 'لا شيء لتحديثه.',
  'budgetAlertEmails must be true or false.': 'قيمة budgetAlertEmails يجب أن تكون true أو false.',
  'weeklySummaryEmails must be true or false.': 'قيمة weeklySummaryEmails يجب أن تكون true أو false.',
  'from and to must be valid dates.': 'قيمتا from وto يجب أن تكونا تاريخين صحيحين.',
  'Failed to load receipts.': 'تعذّر تحميل الإيصالات.',
  'Failed to load stats.': 'تعذّر تحميل الإحصاءات.',
  'Pick English or Arabic.': 'يلزم اختيار English أو العربية.',
  'User not found.': 'المستخدم غير موجود.',

  // routes/ai.js (and the seven report ai.error texts, P1)
  "You've reached today's limit of AI report summaries. The numbers are still up to date.":
    'بلغت الحد اليومي للملخصات الذكية للتقارير. الأرقام ما زالت محدَّثة.',
  "You've reached today's limit of new insights. Try again tomorrow.":
    'بلغت الحد اليومي للرؤى الجديدة. يمكنك المحاولة غدًا.',
  'Verify your email to get AI insights.': 'يلزم تأكيد البريد للحصول على الرؤى الذكية.',
  'Verify your email to use Ask AI.': 'يلزم تأكيد البريد لاستخدام «اسأل».',
  'Verify your email to get the AI summary.': 'يلزم تأكيد البريد للحصول على الملخص الذكي.',
  'Failed to load insight.': 'تعذّر تحميل الرؤية.',
  'AI insights are not set up on this server.': 'الرؤى الذكية غير مُعدّة على هذا الخادم.',
  'Type a question (up to 500 characters).': 'يلزم كتابة سؤال (حتى 500 حرف).',
  'Invalid chat history.': 'سجل المحادثة غير صالح.',
  'Ask AI is not set up on this server.': '«اسأل» غير مُعدّ على هذا الخادم.',
  'Failed to answer.': 'تعذّرت الإجابة.',
  'Could not write the AI summary this time.': 'تعذّرت كتابة الملخص الذكي هذه المرة.',
  'AI summary is not set up on this server.': 'الملخص الذكي غير مُعدّ على هذا الخادم.',
  'AI summary is not available right now.': 'الملخص الذكي غير متاح الآن.',
  'Failed to build report.': 'تعذّر إعداد التقرير.',
  'Verify your email first to get reports by email.': 'يلزم تأكيد البريد أولًا لتصلك التقارير بالبريد.',
  'Failed to send the report.': 'تعذّر إرسال التقرير.',
  'Could not send the email. Try again later.': 'تعذّر إرسال الرسالة. يمكنك المحاولة لاحقًا.',

  // lib/reportPdf.js (the report PDF the app attaches, Phase 14 add-on)
  'The PDF could not be read.': 'تعذّرت قراءة ملف PDF.',
  'The PDF is too large.': 'ملف PDF كبير جدًا.',

  // routes/budgets.js and lib/budgets.js
  'Failed to load budgets.': 'تعذّر تحميل الميزانيات.',
  'Failed to save budget.': 'تعذّر حفظ الميزانية.',
  'No budget for this category.': 'لا ميزانية لهذه الفئة.',
  'Failed to delete budget.': 'تعذّر حذف الميزانية.',
  'Pick a category (1 to 40 characters).': 'يلزم اختيار فئة (من 1 إلى 40 حرفًا).',
  [`Budget must be a number between ${MIN_LIMIT} and ${MAX_LIMIT} JD.`]:
    `يلزم أن تكون الميزانية رقمًا بين ${MIN_LIMIT} و${MAX_LIMIT} د.أ.`,
  'Budget can have at most 3 decimals.': 'الميزانية تقبل 3 منازل عشرية كحد أقصى.',
  'Invalid request body.': 'نص الطلب غير صالح.',

  // lib/ai.js TEXTS (all three features)
  'Could not create an insight right now. Try again later.': 'تعذّر إنشاء رؤية الآن. يمكنك المحاولة لاحقًا.',
  'The AI service is busy. Try again in a minute.': 'خدمة الذكاء الاصطناعي مشغولة. يمكنك المحاولة بعد دقيقة.',
  'AI insights are not available right now.': 'الرؤى الذكية غير متاحة الآن.',
  'The AI took too long. Try again.': 'استغرق الذكاء الاصطناعي وقتًا طويلًا. يمكنك المحاولة مرة أخرى.',
  "I couldn't answer that right now. Try asking in a different way.": 'تعذّرت الإجابة عن ذلك الآن. يمكنك طرح السؤال بطريقة أخرى.',
  'Ask AI is not available right now.': '«اسأل» غير متاح الآن.',
  'The AI took too long. Try a simpler question.': 'استغرق الذكاء الاصطناعي وقتًا طويلًا. يمكنك تجربة سؤال أبسط.',
  'The AI service is busy. Try again later.': 'خدمة الذكاء الاصطناعي مشغولة. يمكنك المحاولة لاحقًا.',
  'The AI took too long this time.': 'استغرق الذكاء الاصطناعي وقتًا طويلًا هذه المرة.',

  // lib/aiDates.js, email.js, loginTwoFactor.js, names.js, password.js, passwordReset.js
  'tzOffsetMinutes must be a whole number of minutes between -720 and 840.':
    'قيمة tzOffsetMinutes يجب أن تكون عددًا صحيحًا من الدقائق بين -720 و840.',
  'Enter a valid email.': 'هذا البريد الإلكتروني غير صحيح.',
  'Your sign-in expired. Please log in again.': 'انتهت صلاحية الدخول. يلزم تسجيل الدخول من جديد.',
  'Could not send the sign-in email. Please try again.': 'تعذّر إرسال رسالة الدخول. يمكنك المحاولة مرة أخرى.',
  'First and last name are required.': 'الاسم الأول واسم العائلة مطلوبان.',
  [`First and last name must be at most ${MAX_NAME} characters.`]:
    `يلزم ألا يتجاوز الاسم الأول واسم العائلة ${MAX_NAME} حرفًا.`,
  'Password is required.': 'كلمة المرور مطلوبة.',
  'That code is wrong or has expired. Check it, or send a new one.': 'الرمز غير صحيح أو منتهي الصلاحية. يمكنك التحقق منه، أو طلب رمز جديد.',
  'Enter your email.': 'البريد مطلوب.',
  'Enter your business code.': 'أدخل رمز المنشأة.',

  // lib/rateLimit.js (the store-only texts stay English, Q5)
  'Too many login attempts. Try again in a few minutes.': 'محاولات دخول كثيرة. يمكنك المحاولة بعد دقائق.',
  'Too many accounts deleted from this network. Try again later.': 'حسابات كثيرة محذوفة من هذه الشبكة. يمكنك المحاولة لاحقًا.',
  'Too many accounts created from this network. Try again later.': 'حسابات كثيرة من هذه الشبكة. يمكنك المحاولة لاحقًا.',
  'Too many code requests. Try again later.': 'طلبات رموز كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many attempts. Try again later.': 'محاولات كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many sign-in codes. Try again later.': 'رموز دخول كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many wrong passwords. Try again in 15 minutes.': 'كلمات مرور خاطئة كثيرة. يمكنك المحاولة بعد 15 دقيقة.',
  'Too many new insights. Try again later.': 'رؤى جديدة كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many questions. Wait a few minutes and try again.': 'أسئلة كثيرة. يمكنك المحاولة بعد دقائق.',
  'Too many reports. Try again in a few minutes.': 'تقارير كثيرة. يمكنك المحاولة بعد دقائق.',
  'Too many report emails. Try again later.': 'رسائل تقارير كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many budget changes. Try again in a few minutes.': 'تغييرات ميزانية كثيرة. يمكنك المحاولة بعد دقائق.',
  'Too many reset requests. Try again later.': 'طلبات إعادة تعيين كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many sign-in attempts. Try again in a few minutes.': 'محاولات دخول كثيرة. يمكنك المحاولة بعد دقائق.',
  'Too many requests. Try again in a few minutes.': 'طلبات كثيرة. يمكنك المحاولة بعد دقائق.',

  // lib/report.js ERR
  'period must be 1m, 3m, 6m, 1y or custom.': 'قيمة period يجب أن تكون 1m أو 3m أو 6m أو 1y أو custom.',
  'from and to must be dates (YYYY-MM-DD).': 'قيمتا from وto يجب أن تكونا تاريخين (YYYY-MM-DD).',
  'from must be on or before to.': 'يلزم أن تكون from في يوم to أو قبله.',
  "The report can't end in the future.": 'لا يمكن أن ينتهي التقرير في المستقبل.',
  'Reports can cover at most 2 years.': 'التقرير يغطي سنتين كحد أقصى.',
  'Reports start from 2020.': 'التقارير تبدأ من 2020.',

  // lib/stats.js ERR_*
  'bounds is required.': 'قيمة bounds مطلوبة.',
  [`bounds must have 2 to ${MAX_BOUNDS} dates.`]: `قيمة bounds يجب أن تضم من 2 إلى ${MAX_BOUNDS} تاريخًا.`,
  'bounds must be ISO dates with a time zone (e.g. 2026-11-01T00:00:00.000Z).':
    'قيمة bounds يجب أن تكون تواريخ ISO بمنطقة زمنية (مثل 2026-11-01T00:00:00.000Z).',
  'bounds must be in increasing order.': 'قيمة bounds يجب أن تكون بترتيب تصاعدي.',

  // Own receipts (Phase 13): lib/ownReceipt.js, routes/ownReceipts.js, lib/rateLimit.js
  'Pick amount only or itemised.': 'يلزم اختيار «المبلغ فقط» أو «بالأصناف».',
  'Enter where you paid (1 to 60 characters).': 'يلزم إدخال مكان الدفع (من 1 إلى 60 حرفًا).',
  'Pick a category.': 'يلزم اختيار فئة.',
  'Description can be at most 200 characters.': 'يلزم ألا يتجاوز الوصف 200 حرف.',
  'Pick a date in the last 12 months, up to today.': 'يلزم اختيار تاريخ خلال آخر 12 شهرًا، حتى اليوم.',
  'Enter an amount between 0.001 and 10,000 JD.': 'يلزم إدخال مبلغ بين 0.001 و10,000 د.أ.',
  'A receipt can total at most 10,000 JD.': 'مجموع الإيصال 10,000 د.أ كحد أقصى.',
  "The total doesn't match the items. Check the prices and try again.":
    'المجموع لا يطابق الأصناف. يلزم التحقق من الأسعار ثم المحاولة مرة أخرى.',
  'Too many changes. Try again in a few minutes.': 'تغييرات كثيرة. يمكنك المحاولة بعد دقائق.',
  "That date isn't allowed. Pick a day from the purchase date to 10 years after it.": 'هذا التاريخ غير مسموح. يلزم اختيار يوم من تاريخ الشراء إلى 10 سنوات بعده.',
  'This receipt is gone. It may have been deleted on another device.': 'هذا الإيصال لم يعد موجودًا. ربما حُذف من جهاز آخر.',
  "Receipts from Nexus stores can't be changed.": 'لا يمكن تعديل إيصالات متاجر Nexus.',
  "Couldn't save the receipt. Try again.": 'تعذّر حفظ الإيصال. يمكنك المحاولة مرة أخرى.',
  "Couldn't delete the receipt. Try again.": 'تعذّر حذف الإيصال. يمكنك المحاولة مرة أخرى.',

  // Receipt scan (Phase 13): routes/receiptScan.js, lib/scanGuard.js, lib/ai.js TEXTS.scan, lib/rateLimit.js
  'Verify your email to scan receipts. Typing a receipt in works now.': 'يلزم تأكيد البريد لمسح الإيصالات. الإدخال اليدوي متاح الآن.',
  "Receipt scanning isn't available right now. You can still type it in.": 'مسح الإيصالات غير متاح الآن. يمكنك إدخال الإيصال يدويًا.',
  'Too many scans. Wait a few minutes and try again.': 'عمليات مسح كثيرة. يمكنك المحاولة بعد دقائق.',
  'A scan is already running. Try again in a few seconds or type it in.':
    'هناك مسح قيد التنفيذ. يمكنك المحاولة بعد ثوانٍ أو إدخال الإيصال يدويًا.',
  'Scanning is busy right now. Try again in a minute or type it in.':
    'خدمة المسح مشغولة الآن. يمكنك المحاولة بعد دقيقة أو إدخال الإيصال يدويًا.',
  'Nexus reads JPEG and PNG photos. Try another photo.': 'يقرأ Nexus صور JPEG وPNG. يمكنك تجربة صورة أخرى.',
  "We couldn't read a receipt in this photo. Try another photo or type it in.":
    'تعذّرت قراءة إيصال في هذه الصورة. يمكنك تجربة صورة أخرى أو إدخال الإيصال يدويًا.',
  'Could not read this photo right now. Try again or type it in.':
    'تعذّرت قراءة هذه الصورة الآن. يمكنك المحاولة مرة أخرى أو إدخال الإيصال يدويًا.',

  // lib/verification.js
  'No active code. Tap "Resend code" to get a new one.': 'لا يوجد رمز فعّال. يمكن طلب رمز جديد من «إعادة إرسال الرمز».',
  'This code has expired. Tap "Resend code" for a new one.': 'انتهت صلاحية هذا الرمز. يمكن طلب رمز جديد من «إعادة إرسال الرمز».',
  'Too many wrong attempts. Tap "Resend code" for a new one.': 'محاولات خاطئة كثيرة. يمكن طلب رمز جديد من «إعادة إرسال الرمز».',
  'Could not send the verification email. Please try again.': 'تعذّر إرسال رسالة التأكيد. يمكنك المحاولة مرة أخرى.',

  // Nexus POS (Phase 16): routes/pos.js, routes/admin.js, middleware/posAuth.js,
  // middleware/adminAuth.js, lib/posItems.js, lib/posStock.js, lib/rateLimit.js, app.js
  'Business name must be 1 to 60 characters.': 'يلزم أن يكون اسم المنشأة من 1 إلى 60 حرفًا.',
  'Choose a business type.': 'يلزم اختيار نوع المنشأة.',
  'Choose a receipt category.': 'يلزم اختيار فئة الإيصالات.',
  'Specialty must be up to 40 characters.': 'يلزم ألا يتجاوز التخصص 40 حرفًا.',
  'Username must be 3 to 30 letters, numbers, dots, dashes or underscores.':
    'يلزم أن يكون اسم المستخدم من 3 إلى 30 حرفًا إنجليزيًا أو رقمًا أو نقطة أو شرطة أو شرطة سفلية.',
  'Business code, username and password are required.': 'رمز المنشأة واسم المستخدم وكلمة المرور مطلوبة.',
  'Invalid business code, username or password.': 'رمز المنشأة أو اسم المستخدم أو كلمة المرور غير صحيحة.',
  'Your session has ended. Sign in again.': 'انتهت الجلسة. يلزم تسجيل الدخول من جديد.',
  'This business is suspended.': 'هذه المنشأة موقوفة.',
  'Verify your email first.': 'يلزم تأكيد البريد أولًا.',
  'Only the owner can do this.': 'هذا الإجراء للمالك فقط.',
  'Nothing to change.': 'لا يوجد ما يتغيّر.',
  'This username is already taken in your business.': 'اسم المستخدم هذا مستخدم في المنشأة من قبل.',
  'A business can have up to 50 staff.': 'يمكن أن يضم فريق المنشأة 50 شخصًا كحد أقصى.',
  'Staff member not found.': 'لم يُعثر على هذا الشخص في فريق العمل.',
  "The owner can't be changed here.": 'لا يمكن تعديل حساب المالك من هنا.',
  'Item not found.': 'لم يُعثر على الصنف.',
  "Services don't keep stock.": 'الخدمات لا تحتفظ بمخزون.',
  'Item name must be 1 to 80 characters.': 'يلزم أن يكون اسم الصنف من 1 إلى 80 حرفًا.',
  'Shelf group must be up to 40 characters.': 'يلزم ألا تتجاوز المجموعة 40 حرفًا.',
  'Price must be between 0 and 100,000 JD.': 'يلزم أن يكون السعر بين 0 و100,000 د.أ.',
  'Tax rate must be between 0% and 100%.': 'يلزم أن تكون نسبة الضريبة بين 0% و100%.',
  'Barcode must be 1 to 64 letters, numbers or symbols, with no spaces.':
    'يلزم أن يكون الباركود من 1 إلى 64 حرفًا أو رقمًا أو رمزًا، بلا مسافات.',
  'Invalid item settings.': 'إعدادات الصنف غير صالحة.',
  'This barcode is already used by another item.': 'هذا الباركود مستخدم لصنف آخر.',
  'A business can have up to 5,000 items.': 'يمكن أن تضم المنشأة 5,000 صنف كحد أقصى.',
  'The file has no items.': 'لا يحتوي الملف على أي صنف.',
  'A file can have up to 5,000 items.': 'يمكن أن يضم الملف 5,000 صنف كحد أقصى.',
  'This barcode is in the file twice.': 'هذا الباركود مكرر في الملف.',
  'Photo must be an Open Food Facts image link.': 'يلزم أن تكون الصورة رابط صورة من Open Food Facts.',
  'Stock tracking can only change when stock is 0.': 'لا يمكن تغيير تتبع المخزون إلا عندما يكون المخزون 0.',
  "An item's type can't be changed.": 'لا يمكن تغيير نوع الصنف.',
  "Menu items don't keep stock. Their recipe does.": 'أصناف القائمة لا تحتفظ بمخزون، بل وصفتها.',
  'A recipe can have up to 30 ingredients.': 'يمكن أن تضم الوصفة 30 مكوّنًا كحد أقصى.',
  'Each ingredient amount must be a whole number from 1 to 100,000.': 'يلزم أن تكون كمية كل مكوّن عددًا صحيحًا من 1 إلى 100,000.',
  'Only menu items have a recipe.': 'الوصفة لأصناف القائمة فقط.',
  'Ingredients must be active stock items of this business, tracked and without serial numbers.':
    'يلزم أن تكون المكوّنات أصناف مخزون فعّالة في هذه المنشأة، مع تتبع المخزون وبلا أرقام تسلسلية.',
  'This bill uses too many different ingredients.': 'تحتوي هذه الفاتورة على مكوّنات مختلفة أكثر من الحد المسموح.',
  'Invalid barcode.': 'الباركود غير صالح.',
  'Invalid search.': 'البحث غير صالح.',
  'Invalid page.': 'الصفحة غير صالحة.',
  'Invalid status.': 'الحالة غير صالحة.',
  'Invalid stock change.': 'تغيير المخزون غير صالح.',
  'Note must be up to 200 characters.': 'يلزم ألا تتجاوز الملاحظة 200 حرف.',
  'Enter 1 to 200 serial numbers.': 'يلزم إدخال من 1 إلى 200 رقم تسلسلي.',
  'Each serial number must be 1 to 64 letters, numbers or symbols.':
    'يلزم أن يكون كل رقم تسلسلي من 1 إلى 64 حرفًا أو رقمًا أو رمزًا.',
  'Some serial numbers are in the list twice.': 'بعض الأرقام التسلسلية مكررة في القائمة.',
  'Quantity must be a whole number from 1 to 100,000.': 'يلزم أن تكون الكمية عددًا صحيحًا من 1 إلى 100,000.',
  'Counted quantity must be a whole number from 0 to 1,000,000.':
    'يلزم أن تكون الكمية المجرودة عددًا صحيحًا من 0 إلى 1,000,000.',
  "This kind of stock change doesn't fit this item.": 'هذا النوع من تغيير المخزون لا يناسب هذا الصنف.',
  'Some serial numbers already exist.': 'بعض الأرقام التسلسلية موجودة من قبل.',
  'Some serial numbers are not in stock.': 'بعض الأرقام التسلسلية ليست في المخزون.',
  'This business has reached the serial number limit.': 'بلغت المنشأة الحد الأقصى للأرقام التسلسلية.',
  'Stock must stay between -1,000,000 and 1,000,000.': 'يلزم أن يبقى المخزون بين -1,000,000 و1,000,000.',
  'Too many sign-ups with this email. Try again tomorrow.': 'محاولات تسجيل كثيرة بهذا البريد. يمكنك المحاولة غدًا.',
  'Too many changes. Try again in a minute.': 'تغييرات كثيرة. يمكنك المحاولة بعد دقيقة.',
  "This business has reached today's limit of changes. It lifts once Nexus approves the business.":
    'بلغت المنشأة الحد اليومي للتغييرات. يُرفع هذا الحد بعد اعتماد Nexus للمنشأة.',
  'Too many wrong admin keys. Try again in a few minutes.': 'مفاتيح إدارة خاطئة كثيرة. يمكنك المحاولة بعد دقائق.',
  'Admin key required.': 'مفتاح الإدارة مطلوب.',
  'Invalid admin key.': 'مفتاح الإدارة غير صحيح.',
  'Could not check the admin key. Try again.': 'تعذّر التحقق من مفتاح الإدارة. يمكنك المحاولة مرة أخرى.',
  'Business not found.': 'لم يُعثر على المنشأة.',
  "The owner hasn't verified their email yet.": 'لم يؤكد المالك بريده بعد.',
  "This status change isn't allowed.": 'تغيير الحالة هذا غير مسموح.',
  'POS not built. Run npm run build:pos.': 'نقطة البيع غير مبنية. يلزم تشغيل npm run build:pos.',
  // Phase 17 (POS checkout and claim): routes/posBills.js, lib/posBill.js, the claim route in
  // routes/ownReceipts.js, the new limiters. Arabic drafts for Obada's sign-off.
  'Enter a valid Nexus serial (NXS-XXXXX-XXXXX).': 'يلزم إدخال رقم Nexus تسلسلي صالح (NXS-XXXXX-XXXXX).',
  'No Nexus customer with this serial.': 'لا يوجد عميل في Nexus بهذا الرقم التسلسلي.',
  "This business can't send receipts to Nexus customers until Nexus approves it.":
    'لا تستطيع هذه المنشأة إرسال إيصالات إلى عملاء Nexus قبل أن يعتمدها Nexus.',
  'This bill is too large.': 'هذه الفاتورة كبيرة جدًا.',
  'A bill needs 1 to 300 lines.': 'يلزم أن تضم الفاتورة من 1 إلى 300 سطر.',
  'A cancelled bill has every line voided.': 'تكون جميع أسطر الفاتورة الملغاة ملغاة.',
  'Add at least one item to the bill.': 'يلزم إضافة صنف واحد على الأقل إلى الفاتورة.',
  'Choose cash or card.': 'يلزم اختيار الدفع نقدًا أو بالبطاقة.',
  'Enter the cash received.': 'يلزم إدخال المبلغ المستلم.',
  'The cash received is less than the total.': 'المبلغ المستلم أقل من الإجمالي.',
  'Bill not found.': 'لم يُعثر على الفاتورة.',
  'This bill was already sent from another till. Start a new bill.':
    'أُرسلت هذه الفاتورة من نقطة بيع أخرى. يلزم بدء فاتورة جديدة.',
  'Some items are not available any more.': 'بعض الأصناف لم تعد متوفرة.',
  'Check the serial numbers on this bill.': 'يلزم التحقق من الأرقام التسلسلية في هذه الفاتورة.',
  'Prices changed. Check the new total.': 'تغيّرت الأسعار. يلزم التحقق من الإجمالي الجديد.',
  'The total changed. Check the bill and pay again.': 'تغيّر الإجمالي. يلزم التحقق من الفاتورة ثم الدفع مرة أخرى.',
  'This business has reached its bill limit. It lifts once Nexus approves the business.':
    'بلغت المنشأة الحد الأقصى للفواتير. يُرفع هذا الحد بعد اعتماد Nexus للمنشأة.',
  "This customer can't collect any more points.": 'لا يستطيع هذا العميل جمع مزيد من النقاط.',
  'This bill could not be saved. Try again.': 'تعذّر حفظ الفاتورة. يمكنك المحاولة مرة أخرى.',
  'Too many customer lookups. Try again in a minute.': 'عمليات بحث كثيرة عن العملاء. يمكنك المحاولة بعد دقيقة.',
  'Too many catalogue requests. Try again in a few minutes.': 'طلبات كثيرة لقائمة الأصناف. يمكنك المحاولة بعد دقائق.',
  'Too many email copies today. Untick Email a copy and pay again.':
    'نسخ بريد كثيرة اليوم. يلزم إلغاء تحديد «إرسال نسخة بالبريد» ثم الدفع مرة أخرى.',
  'Too many claim attempts. Try again in a few minutes.': 'محاولات استلام كثيرة. يمكنك المحاولة بعد دقائق.',
  'Enter the code printed on the receipt.': 'يلزم إدخال الرمز المطبوع على الإيصال.',
  "This code doesn't match a receipt.": 'هذا الرمز لا يطابق أي إيصال.',
  'This receipt has already been claimed.': 'تم استلام هذا الإيصال من قبل.',
  "This store can't send receipts to Nexus right now.": 'لا يستطيع هذا المتجر إرسال إيصالات إلى Nexus حاليًا.',
  "You can't collect any more points.": 'لا يمكنك جمع مزيد من النقاط.',
  // Phase 19 (refunds, dashboard, low stock): routes/posBills.js, posDashboard.js, lib/posRefund.js, posItems.js,
  // rateLimit.js. Arabic drafts for Obada's sign-off.
  'A refund needs 1 to 300 lines.': 'يلزم أن يضم الاسترداد من 1 إلى 300 سطر.',
  'Only a paid bill can be refunded.': 'لا يمكن استرداد إلا الفاتورة المدفوعة.',
  "You can't refund more than was sold.": 'لا يمكن استرداد أكثر مما بيع.',
  'This bill changed. Open it again.': 'تغيّرت هذه الفاتورة. يلزم فتحها من جديد.',
  'The refund amount changed. Check it and confirm again.': 'تغيّر مبلغ الاسترداد. يلزم التحقق منه ثم التأكيد مرة أخرى.',
  'This business has reached its refund limit. It lifts once Nexus approves the business.':
    'بلغت المنشأة الحد الأقصى للاستردادات. يُرفع هذا الحد بعد اعتماد Nexus للمنشأة.',
  'This bill has too many refunds.': 'لهذه الفاتورة استردادات كثيرة جدًا.',
  'This request was already used for another bill.': 'استُخدم هذا الطلب من قبل لفاتورة أخرى.',
  'Low-stock level must be a whole number from 0 to 1,000,000.':
    'يلزم أن يكون حد المخزون المنخفض عددًا صحيحًا من 0 إلى 1,000,000.',
  'Choose a valid period.': 'يلزم اختيار فترة صالحة.',
  'Too many dashboard requests. Try again in a few minutes.': 'طلبات كثيرة للوحة المتابعة. يمكنك المحاولة بعد دقائق.',
  'Too many imports. Try again later.': 'محاولات استيراد كثيرة. يمكنك المحاولة لاحقًا.',
  'Too many lookups. Try again in a few minutes.': 'عمليات بحث كثيرة. يمكنك المحاولة بعد دقائق.',
  // Phase 22 (business AI): routes/posAi.js. Arabic drafts for Obada's sign-off; the first one is also the POS key ai.pending.
  'Ask AI opens once Nexus approves this business.': 'تتوفّر ميزة «اسأل» بعد موافقة Nexus على هذا النشاط.',
  "This business has reached today's limit of AI reports. Try again tomorrow.":
    'وصل هذا النشاط إلى حدّ تقارير الذكاء الاصطناعي لليوم. يمكنك المحاولة غدًا.',
  'Failed to write the report.': 'تعذّرت كتابة التقرير.',
  // Phase 18 (per-business loyalty): routes/posBills.js, posRewards.js, loyalty.js, lib/loyalty.js, posBill.js,
  // the new limiters. Arabic drafts for Obada's sign-off.
  'This reward is worth more than the bill.': 'قيمة هذه المكافأة أكبر من الفاتورة.',
  'Points must be a whole number from 1 to 1,000,000.': 'يلزم أن تكون النقاط عددًا صحيحًا من 1 إلى 1,000,000.',
  'Value must be between 0.001 and 100,000 JD.': 'يلزم أن تكون القيمة بين 0.001 و100,000 د.أ.',
  'Points per step must be from 0 to 1,000.': 'يلزم أن تكون النقاط لكل خطوة من 0 إلى 1,000.',
  'The JD step must be from 1 to 1,000.': 'يلزم أن تكون خطوة الدينار من 1 إلى 1,000.',
  'Add one whole unit of the reward item to the bill first.': 'يلزم أولًا إضافة وحدة كاملة واحدة من صنف المكافأة إلى الفاتورة.',
  "This customer doesn't have enough points for this reward.": 'لا يملك هذا العميل نقاطًا كافية لهذه المكافأة.',
  'This reward has changed. Choose it again.': 'تغيّرت هذه المكافأة. يلزم اختيارها مرة أخرى.',
  'This customer already has a request waiting.': 'لدى هذا العميل طلب بانتظار الرد.',
  'This bill is not open.': 'هذه الفاتورة غير مفتوحة.',
  "The customer didn't answer in time. Cancel and try again.": 'لم يرد العميل في الوقت المحدد. يلزم الإلغاء ثم المحاولة مرة أخرى.',
  'Waiting for the customer to approve.': 'بانتظار موافقة العميل.',
  'This business has reached its reward limit.': 'بلغت المنشأة الحد الأقصى للمكافآت.',
  'Request not found.': 'لم يُعثر على الطلب.',
  'This request has expired.': 'انتهى هذا الطلب.',
  'This request is no longer open.': 'لم يعد هذا الطلب مفتوحًا.',
  'Too many points requests. Try again in a few minutes.': 'طلبات نقاط كثيرة. يمكنك المحاولة بعد دقائق.',
  'Choose an item.': 'يلزم اختيار صنف.',
  'Reward not found.': 'لم يُعثر على المكافأة.',
  // Extra 3 (discounts, cash count, sales export): routes/posBills.js, pos.js, posDashboard.js. Arabic drafts for Obada's sign-off.
  'This discount is more than you can give.': 'هذا الخصم أكبر مما يمكنك منحه.',
  'The discount is more than the bill.': 'الخصم أكبر من الفاتورة.',
  'This item is already free on this bill.': 'هذا الصنف مجاني بالفعل على هذه الفاتورة.',
  'The cashier discount limit must be between 0% and 100%.': 'يجب أن يكون حد خصم الكاشير بين 0% و100%.',
  'Enter the cash as an amount from 0 to 100,000 JD.': 'يلزم إدخال النقد كمبلغ من 0 إلى 100,000 د.أ.',
  'Sales changed while you were counting. Check the expected cash again.': 'تغيّرت المبيعات أثناء العدّ. يلزم التحقق من النقد المتوقع مرة أخرى.',
  'Too many sales for one file. Choose a shorter period.': 'مبيعات كثيرة لملف واحد. يلزم اختيار فترة أقصر.',
};

// "Password must contain …": one EXACT entry per set of missing rules, built
// in the same order password.js lists them (a fixed list, so still B1-pure).
// «تتضمّن» takes the rule words as direct objects, so their accusative
// tanween (حرفًا، رقمًا) is grammatical.
const RULES_AR = {
  'at least 8 characters': '8 أحرف على الأقل',
  'an uppercase letter': 'حرفًا كبيرًا',
  'a lowercase letter': 'حرفًا صغيرًا',
  'a number': 'رقمًا',
  'a special character': 'رمزًا خاصًا',
};
for (let mask = 1; mask < 1 << RULE_TEXTS.length; mask++) {
  const missing = RULE_TEXTS.filter((_t, i) => mask & (1 << i));
  const en = missing.length === 1
    ? missing[0]
    : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
  const parts = missing.map((t) => RULES_AR[t]);
  const ar = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join('، ')} و${parts[parts.length - 1]}`;
  EXACT[`Password must contain ${en}.`] = `يلزم أن تتضمّن كلمة المرور ${ar}.`;
}

const PATTERNS = [
  {
    re: /^Please wait (\d{1,9})s before requesting a new code\.$/,
    ar: (m) => `يلزم الانتظار ${counted(Number(m[1]), {
      one: 'ثانية واحدة', two: 'ثانيتين', few: '{n} ثوانٍ', many: '{n} ثانية',
    })} قبل طلب رمز جديد.`,
  },
  {
    re: /^Incorrect code\. (\d{1,9}) attempts? left\.$/,
    ar: (m) => `الرمز غير صحيح. ${counted(Number(m[1]), {
      one: 'بقيت محاولة واحدة', two: 'بقيت محاولتان', few: 'بقيت {n} محاولات', many: 'بقيت {n} محاولة',
    })}.`,
  },
  {
    re: /^You've reached today's limit of (\d{1,9}) questions\. Try again tomorrow\.$/,
    ar: (m) => `بلغت الحد اليومي (${counted(Number(m[1]), {
      one: 'سؤال واحد', two: 'سؤالان', few: '{n} أسئلة', many: '{n} سؤالًا',
    })}). يمكنك المحاولة غدًا.`,
  },
  {
    re: /^You've reached today's limit of (\d{1,9}) report emails\. Try again tomorrow\.$/,
    ar: (m) => `بلغت الحد اليومي (${counted(Number(m[1]), {
      one: 'رسالة تقرير واحدة', two: 'رسالتا تقرير', few: '{n} رسائل تقارير', many: '{n} رسالة تقرير',
    })}). يمكنك المحاولة غدًا.`,
  },
  // Phase 13: the Arabic puts the number in brackets, so no counted noun.
  // N = digits with optional thousands commas (countText), kept as written.
  {
    re: /^Check item (\d{1,3}): it needs a name, a quantity from 1 to 999 and a price\.$/,
    ar: (m) => `الصنف ${m[1]} يحتاج إلى اسم، وكمية من 1 إلى 999، وسعر.`,
  },
  {
    re: /^You've added (\d{1,3}(?:,\d{3})*) receipts? today, the most for one day\. Try again tomorrow\.$/,
    ar: (m) => `بلغت الحد اليومي لإضافة الإيصالات (${m[1]}). يمكنك المحاولة غدًا.`,
  },
  {
    re: /^You've added (\d{1,3}(?:,\d{3})*) receipts?, the most Nexus keeps\. Delete some old ones to add more\.$/,
    ar: (m) => `بلغت أقصى عدد من الإيصالات يحفظه Nexus (${m[1]}). يمكن حذف إيصالات قديمة لإضافة المزيد.`,
  },
  {
    re: /^You've added (\d{1,3}(?:,\d{3})*) receipts?\. Verify your email to add more\.$/,
    ar: (m) => `بلغت حد الإيصالات قبل تأكيد البريد (${m[1]}). يلزم تأكيد البريد لإضافة المزيد.`,
  },
  {
    re: /^You've used today's (\d{1,3}(?:,\d{3})*) receipt scans?\. You can still type it in\.$/,
    ar: (m) => `استخدمت كل عمليات المسح لهذا اليوم (${m[1]}). يمكنك إدخال الإيصال يدويًا.`,
  },
  {
    re: /^You can have up to (\d{1,9}) budgets\.$/,
    ar: (m) => `الحد الأقصى ${counted(Number(m[1]), {
      one: 'ميزانية واحدة', two: 'ميزانيتان', few: '{n} ميزانيات', many: '{n} ميزانية',
    })}.`,
  },
];

module.exports = { EXACT, PATTERNS, counted };
