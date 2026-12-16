import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../core/ai_chat_session.dart';
import '../core/api_client.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../core/own_receipt_form.dart';
import '../core/realtime_service.dart';
import '../core/receipt_model.dart';
import '../widgets/code_boxes.dart';
import '../widgets/notice_banner.dart';
import 'receipt_detail_screen.dart';
import 'verify_email_screen.dart';

/// Add, check (after a scan) or edit a receipt the user adds himself
/// (design 4). Pops with the saved [Receipt].
class OwnReceiptFormScreen extends StatefulWidget {
  final Receipt? edit;
  final Map<String, dynamic>? draft;
  final int? scansLeft;
  const OwnReceiptFormScreen({super.key, this.edit, this.draft, this.scansLeft});

  /// Push the form, passing on the shell's realtime service (so the lists
  /// reload after a save) and AI chat session, as [ReceiptDetailScreen.open].
  static Future<Receipt?> open(BuildContext context,
      {Receipt? edit, Map<String, dynamic>? draft, int? scansLeft}) {
    final realtime = context.read<RealtimeService?>();
    final session = context.read<AiChatSession?>();
    final screen = OwnReceiptFormScreen(edit: edit, draft: draft, scansLeft: scansLeft);
    if (realtime == null && session == null) {
      return Navigator.of(context).push<Receipt>(MaterialPageRoute(builder: (_) => screen));
    }
    return Navigator.of(context).push<Receipt>(MaterialPageRoute(
      builder: (_) => MultiProvider(
        providers: [
          if (realtime != null) ChangeNotifierProvider<RealtimeService>.value(value: realtime),
          if (session != null) ChangeNotifierProvider<AiChatSession>.value(value: session),
        ],
        child: screen,
      ),
    ));
  }

  @override
  State<OwnReceiptFormScreen> createState() => _OwnReceiptFormScreenState();
}

/// The three text fields of one item line.
class _LineFields {
  final TextEditingController name, qty, price;
  final FocusNode focus = FocusNode();
  _LineFields(OwnLine l)
      : name = TextEditingController(text: l.name),
        qty = TextEditingController(text: l.qty),
        price = TextEditingController(text: l.price);
  void dispose() {
    name.dispose();
    qty.dispose();
    price.dispose();
    focus.dispose();
  }
}

class _OwnReceiptFormScreenState extends State<OwnReceiptFormScreen> {
  late final OwnReceiptForm _f = widget.edit != null
      ? OwnReceiptForm.fromReceipt(widget.edit!)
      : widget.draft != null
          ? OwnReceiptForm.fromScanDraft(widget.draft!)
          : OwnReceiptForm();
  late final _store = TextEditingController(text: _f.storeName);
  late final _note = TextEditingController(text: _f.note);
  late final _amount = TextEditingController(text: _f.amount);
  late final List<_LineFields> _lines = [for (final l in _f.lines) _LineFields(l)];

  final _storeKey = GlobalKey();
  final _categoryKey = GlobalKey();
  final _moneyKey = GlobalKey();
  final _noteKey = GlobalKey();
  final _bannerKey = GlobalKey();

  OwnFormErrors? _errors;
  ApiException? _serverError;
  bool _sending = false;

  bool get _editing => widget.edit != null;
  bool get _scan => widget.draft != null;

  @override
  void dispose() {
    _store.dispose();
    _note.dispose();
    _amount.dispose();
    for (final l in _lines) {
      l.dispose();
    }
    super.dispose();
  }

  void _sync() {
    _f.storeName = _store.text;
    _f.note = _note.text;
    _f.amount = _amount.text;
    for (var i = 0; i < _lines.length; i++) {
      _f.lines[i]
        ..name = _lines[i].name.text
        ..qty = _lines[i].qty.text
        ..price = _lines[i].price.text;
    }
  }

  void _changed() => setState(_sync);

  void _addLine() {
    _f.addLine();
    setState(() => _lines.add(_LineFields(_f.lines.last)));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _lines.last.focus.requestFocus();
    });
  }

  void _removeLine(int i) {
    _f.removeLine(i);
    setState(() => _lines.removeAt(i).dispose());
  }

  void _reveal(GlobalKey key) => WidgetsBinding.instance.addPostFrameCallback((_) {
        final c = key.currentContext;
        if (c != null) Scrollable.ensureVisible(c, duration: const Duration(milliseconds: 200));
      });

  Future<void> _pickDate() async {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final isDark = Nx.of(context).dark;
    final l = context.l10n;
    final picked = await showDatePicker(
      context: context,
      firstDate: today.subtract(const Duration(days: 365)),
      lastDate: today,
      initialDate: _f.day.isBefore(today.subtract(const Duration(days: 365))) || _f.day.isAfter(today) ? today : _f.day,
      helpText: l.ownDateHelp,
      confirmText: l.ownDateConfirm,
      cancelText: l.cancel,
      builder: (ctx, child) => Theme(
        data: Theme.of(ctx).copyWith(
          colorScheme: (isDark ? const ColorScheme.dark() : const ColorScheme.light()).copyWith(
            primary: isDark ? AppColors.lime : AppColors.cobalt,
            onPrimary: isDark ? AppColors.ink : Colors.white,
            secondary: AppColors.teal,
            surface: isDark ? AppColors.surface : Colors.white,
          ),
        ),
        child: child!,
      ),
    );
    if (picked != null && mounted) setState(() => _f.day = picked);
  }

  Future<void> _save() async {
    if (_sending) return;
    _sync();
    final l = context.l10n;
    final errors = _f.validate(l);
    if (!errors.isEmpty) {
      setState(() => _errors = errors);
      // The form's own order, top to bottom: money, store, category, note.
      _reveal(errors.amount != null || errors.lines.isNotEmpty || errors.total != null
          ? _moneyKey
          : errors.store != null
              ? _storeKey
              : errors.category != null
                  ? _categoryKey
                  : _noteKey);
      return;
    }
    final realtime = context.read<RealtimeService?>();
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    setState(() {
      _errors = null;
      _serverError = null;
      _sending = true;
    });
    try {
      final json = _f.toJson();
      final saved = _editing
          ? await ApiClient.updateOwnReceipt(widget.edit!.id, json)
          : await ApiClient.createOwnReceipt(json);
      if (!mounted) return;
      realtime?.bumpRefresh();
      messenger.showSnackBar(SnackBar(
        content: Text(_editing
            ? l.ownChangesSaved
            // Clip the raw name first, then isolate it (design 15.1).
            : l.ownAddedSnack(formatJd(saved.totalAmount), context.asSent(clipName(saved.storeName)))),
      ));
      navigator.pop(saved);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _serverError = e;
        _sending = false;
      });
      _reveal(_bannerKey);
    }
  }

  Future<void> _confirmLeave() async {
    if (_sending) return;
    final nx = Nx.of(context);
    final l = context.l10n;
    final discard = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(_editing ? l.ownDiscardEditTitle : l.ownDiscardAddTitle),
        content: Text(_editing ? l.ownDiscardEditBody : l.ownDiscardAddBody),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: Text(l.ownKeepEditing)),
          TextButton(
            key: const ValueKey('own-form-discard-confirm'),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l.ownDiscard, style: NxType.body(14, color: nx.danger, weight: FontWeight.w700)),
          ),
        ],
      ),
    );
    if (discard == true && mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    _sync();
    final dirty = _f.isDirty;
    return PopScope(
      canPop: !_sending && !dirty,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _confirmLeave();
      },
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: nx.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
        child: Scaffold(
          backgroundColor: nx.bg,
          body: SafeArea(
            child: SingleChildScrollView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 40),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  NxBackButton(onTap: () => Navigator.of(context).maybePop()),
                  const SizedBox(height: 18),
                  Semantics(
                    header: true,
                    child: Text(
                      _editing ? l.ownTitleEdit : _scan ? l.ownTitleScan : l.addReceiptTitle,
                      style: NxType.display(34, color: nx.text, letterSpacing: -1.4, height: 1.05),
                    ),
                  ),
                  if (!_editing && !_scan) ...[
                    const SizedBox(height: 6),
                    Text(l.addReceiptSubtitle, style: NxType.body(14, color: nx.muted, height: 1.4)),
                  ],
                  const SizedBox(height: 18),
                  if (_scan) ..._scanNotice(nx, l),
                  _modeSwitch(nx, l),
                  const SizedBox(height: 16),
                  KeyedSubtree(
                    key: _moneyKey,
                    child: _f.mode == OwnMode.amount ? _amountTile(nx, l) : _itemsTile(nx, l),
                  ),
                  const SizedBox(height: 22),
                  _label(nx, l.ownLabelWhere),
                  KeyedSubtree(key: _storeKey, child: TextFormField(
                    key: const ValueKey('own-form-store'),
                    controller: _store,
                    onChanged: (_) => _changed(),
                    style: NxType.body(15.5, color: nx.text),
                    textCapitalization: TextCapitalization.words,
                    textInputAction: TextInputAction.next,
                    maxLength: 60,
                    inputFormatters: const [StripInvisibleFormatter(), SingleLineFormatter()],
                    buildCounter: (_, {required currentLength, required isFocused, maxLength}) =>
                        currentLength < 50
                            ? null
                            : Text('$currentLength/$maxLength', style: NxType.mono(12, color: nx.muted, latin: true)),
                    decoration: nxInput(nx, hint: l.ownHintWhere, errorText: _errors?.store),
                  )),
                  const SizedBox(height: 16),
                  _label(nx, l.categoryLabelCaps),
                  KeyedSubtree(key: _categoryKey, child: _categories(nx, l)),
                  if (_errors?.category != null) ...[
                    const SizedBox(height: 6),
                    Text(_errors!.category!, style: NxType.body(12, color: nx.danger)),
                  ],
                  const SizedBox(height: 16),
                  _label(nx, l.ownLabelDate),
                  _dateField(nx, l),
                  const SizedBox(height: 16),
                  _label(nx, l.ownLabelNote),
                  KeyedSubtree(key: _noteKey, child: TextFormField(
                    key: const ValueKey('own-form-note'),
                    controller: _note,
                    onChanged: (_) => _changed(),
                    style: NxType.body(15.5, color: nx.text),
                    // One paragraph: Return closes the keyboard, the text still wraps.
                    keyboardType: TextInputType.text,
                    textInputAction: TextInputAction.done,
                    textCapitalization: TextCapitalization.sentences,
                    minLines: 2,
                    maxLines: 4,
                    maxLength: 200,
                    inputFormatters: const [StripInvisibleFormatter(), SingleLineFormatter()],
                    buildCounter: (_, {required currentLength, required isFocused, maxLength}) =>
                        Text('$currentLength/$maxLength', style: NxType.mono(12, color: nx.muted, latin: true)),
                    decoration: nxInput(nx, hint: l.ownHintNote, errorText: _errors?.note),
                  )),
                  const SizedBox(height: 22),
                  if (_serverError != null) ...[
                    KeyedSubtree(key: _bannerKey, child: _serverBanner(nx, l, _serverError!)),
                    const SizedBox(height: 12),
                  ],
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton(
                      key: const ValueKey('own-form-save'),
                      onPressed: _save,
                      style: NxButtonStyle.solid(nx),
                      child: _sending
                          ? Semantics(label: l.loading, child: SizedBox(width: 18, height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2.5, color: nx.onButton)))
                          : Text(_editing ? l.saveChanges : l.ownSaveReceipt),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _label(Nx nx, String text) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(text, style: NxType.label(nx.muted)),
      );

  // ── Scan review (design 4.4) ────────────────────────────────────────────
  List<Widget> _scanNotice(Nx nx, AppLocalizations l) {
    final d = widget.draft!;
    final total = d['totalAmount'];
    final model = d['modelTotal'];
    String? warning(Object? code) => switch (code) {
          'lines_dropped' => l.scanWarnLinesDropped,
          'total_mismatch' when total is num && model is num =>
            l.scanWarnTotalMismatch(formatJd(model.toDouble(), decimals: 3), formatJd(total.toDouble(), decimals: 3)),
          'no_date' => l.scanWarnNoDate,
          'no_store' => l.scanWarnNoStore,
          _ => null, // never show a raw code
        };
    final warnings = [
      for (final c in (d['warnings'] is List ? d['warnings'] as List : const []))
        if (warning(c) != null) (c as String, warning(c)!),
    ];
    final left = widget.scansLeft;
    return [
      KeyedSubtree(key: const ValueKey('scan-notice'), child: NxNoticeBanner(l.ownScanNotice)),
      const SizedBox(height: 10),
      for (final (code, text) in warnings)
        Padding(
          key: ValueKey('scan-warning-$code'),
          padding: const EdgeInsets.only(bottom: 6),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(
              padding: const EdgeInsets.only(top: 7),
              child: Container(width: 6, height: 6, decoration: BoxDecoration(
                  color: AppColors.amber, shape: BoxShape.circle,
                  border: Border.all(color: AppColors.ink, width: 1.5))),
            ),
            const SizedBox(width: 10),
            Expanded(child: Text(text, style: NxType.body(13.5, color: nx.text, height: 1.4))),
          ]),
        ),
      if (left != null && left <= 5)
        Text(l.scansLeftToday(left), style: NxType.mono(12, color: nx.muted)),
      const SizedBox(height: 18),
    ];
  }

  // ── Mode switch ─────────────────────────────────────────────────────────
  Widget _modeSwitch(Nx nx, AppLocalizations l) {
    Widget segment(OwnMode mode, String label, String key) {
      final selected = _f.mode == mode;
      return Expanded(
        child: Semantics(
          button: true,
          selected: selected,
          inMutuallyExclusiveGroup: true,
          child: Pressable(
            key: ValueKey(key),
            onTap: () => setState(() => _f.mode = mode),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: selected ? (nx.dark ? AppColors.lime : AppColors.ink) : Colors.transparent,
                borderRadius: BorderRadius.circular(20),
              ),
              child: Text(label, style: NxType.body(14, weight: FontWeight.w700,
                  color: selected ? (nx.dark ? AppColors.ink : Colors.white) : nx.muted)),
            ),
          ),
        ),
      );
    }

    return Container(
      height: 48,
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: nx.card,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(color: nx.line, width: 2),
      ),
      child: Row(children: [
        segment(OwnMode.amount, l.ownModeAmount, 'own-form-mode-amount'),
        segment(OwnMode.items, l.ownModeItems, 'own-form-mode-items'),
      ]),
    );
  }

  // ── Amount only ─────────────────────────────────────────────────────────
  Widget _amountTile(Nx nx, AppLocalizations l) => ReceiptTile(
        padding: const EdgeInsetsDirectional.fromSTEB(16, 14, 16, 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(l.ownLabelAmount, style: NxType.label(nx.muted)),
          const SizedBox(height: 8),
          TextField(
            key: const ValueKey('own-form-amount'),
            controller: _amount,
            onChanged: (_) => _changed(),
            textAlign: TextAlign.center,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            // ٠–٩ and ٫ from an Arabic keypad become 0–9 and '.'.
            inputFormatters: const [AsciiDigitsFormatter(mapOnly: true)],
            style: NxType.display(40, color: nx.text, letterSpacing: -1.5, latin: true),
            decoration: InputDecoration(
              hintText: '0.000',
              hintStyle: NxType.display(40, color: nx.muted.withValues(alpha: 0.5),
                  letterSpacing: -1.5, latin: true),
              // suffixText only paints once the field has focus or text; an icon shows "JD" from the start.
              suffixIcon: Padding(
                padding: const EdgeInsetsDirectional.only(end: 4),
                child: Text(l.unitJd, style: NxType.display(18, color: nx.text, weight: FontWeight.w700)),
              ),
              suffixIconConstraints: const BoxConstraints(minWidth: 0, minHeight: 0),
              errorText: _errors?.amount,
              errorStyle: NxType.body(12, color: nx.danger),
              errorMaxLines: 2,
              enabledBorder: UnderlineInputBorder(borderSide: BorderSide(color: nx.line, width: 2)),
              focusedBorder: UnderlineInputBorder(borderSide: BorderSide(color: nx.accent, width: 3)),
              errorBorder: UnderlineInputBorder(borderSide: BorderSide(color: nx.danger, width: 2)),
              focusedErrorBorder: UnderlineInputBorder(borderSide: BorderSide(color: nx.danger, width: 3)),
            ),
          ),
        ]),
      );

  // ── Itemised (design 4.3) ───────────────────────────────────────────────
  Widget _itemsTile(Nx nx, AppLocalizations l) {
    final total = _f.totalFils / 1000;
    return ReceiptTile(
      padding: const EdgeInsetsDirectional.fromSTEB(16, 14, 16, 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text(l.ownLabelItems, style: NxType.label(nx.muted))),
          Text(l.ownLinesCount(_lines.length), style: NxType.mono(12, color: nx.muted)),
        ]),
        const SizedBox(height: 12),
        for (var i = 0; i < _lines.length; i++) ...[
          if (i > 0) ...[const SizedBox(height: 12), const NxRowDivider(), const SizedBox(height: 12)],
          _line(nx, l, i),
        ],
        const SizedBox(height: 12),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: _f.canAddLine
              ? OutlinedButton.icon(
                  key: const ValueKey('own-form-add-line'),
                  onPressed: _addLine,
                  style: NxButtonStyle.outline(nx, height: 44).copyWith(
                      padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 16))),
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: Text(l.ownAddLine),
                )
              : Text(l.ownLinesLimit, style: NxType.body(12.5, color: nx.muted)),
        ),
        const SizedBox(height: 16),
        DashedRule(color: nx.line),
        const SizedBox(height: 12),
        Row(children: [
          Text(l.totalLabel, style: NxType.label(nx.muted)),
          Text(l.itemsCount(_f.qtySum), style: NxType.mono(12, color: nx.muted)),
        ]),
        const SizedBox(height: 2),
        Semantics(
          liveRegion: true,
          child: Align(
            alignment: AlignmentDirectional.centerStart,
            child: FittedBox(
              fit: BoxFit.scaleDown,
              alignment: AlignmentDirectional.centerStart,
              child: Text(
                '${ReceiptDetailScreen.formatUnitPrice(total)}${l.unitSuffix}',
                key: const ValueKey('own-form-total'),
                semanticsLabel: context.fmt.amountSemantics(total, decimals: 3),
                style: NxType.display(40, color: total == 0 ? nx.muted : nx.text,
                    letterSpacing: -1.5, height: 1, latin: !context.isArabic),
              ),
            ),
          ),
        ),
        if (_errors?.total != null) ...[
          const SizedBox(height: 6),
          Text(_errors!.total!, style: NxType.body(12, color: nx.danger)),
        ],
      ]),
    );
  }

  Widget _line(Nx nx, AppLocalizations l, int i) {
    final f = _lines[i];
    final n = i + 1;
    final fils = _f.lineFils(_f.lines[i]);
    final error = _errors?.lines[i];
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(
          child: TextFormField(
            key: ValueKey('own-form-line-$i-name'),
            controller: f.name,
            focusNode: f.focus,
            onChanged: (_) => _changed(),
            style: NxType.body(15.5, color: nx.text),
            maxLength: 80,
            buildCounter: (_, {required currentLength, required isFocused, maxLength}) => null,
            inputFormatters: const [StripInvisibleFormatter(), SingleLineFormatter()],
            decoration: nxInput(nx, hint: l.ownHintItem),
          ),
        ),
        const SizedBox(width: 8),
        if (_lines.length > 1)
          Tooltip(
            message: l.ownRemoveItem(n),
            child: Pressable(
              key: ValueKey('own-form-remove-$i'),
              onTap: () => _removeLine(i),
              child: Container(
                width: 44, height: 44,
                decoration: BoxDecoration(shape: BoxShape.circle,
                    border: Border.all(color: nx.line, width: 2)),
                child: Icon(Icons.close_rounded, size: 20, color: nx.text),
              ),
            ),
          )
        else
          const SizedBox(width: 44),
      ]),
      const SizedBox(height: 8),
      Row(children: [
        SizedBox(
          width: 76,
          child: Semantics(
            label: l.ownQtySemantics(n),
            child: TextField(
              key: ValueKey('own-form-line-$i-qty'),
              controller: f.qty,
              onChanged: (_) => _changed(),
              textAlign: TextAlign.center,
              keyboardType: TextInputType.number,
              inputFormatters: const [AsciiDigitsFormatter()],
              style: NxType.mono(15, color: nx.text, latin: true),
              decoration: nxInput(nx, hint: '1'),
            ),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Semantics(
            label: l.ownPriceSemantics(n),
            child: TextField(
              key: ValueKey('own-form-line-$i-price'),
              controller: f.price,
              onChanged: (_) => _changed(),
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              inputFormatters: const [AsciiDigitsFormatter(mapOnly: true)],
              style: NxType.mono(15, color: nx.text, latin: true),
              decoration: nxInput(nx, hint: '0.000',
                  suffix: Padding(
                    padding: const EdgeInsetsDirectional.only(end: 16),
                    child: Text(l.unitJd, style: NxType.mono(13, color: nx.muted)),
                  )).copyWith(suffixIconConstraints: const BoxConstraints(minWidth: 0, minHeight: 0)),
            ),
          ),
        ),
        const SizedBox(width: 12),
        ConstrainedBox(
          constraints: const BoxConstraints(minWidth: 64),
          child: Text(
            fils == null ? '—' : ReceiptDetailScreen.formatUnitPrice(fils / 1000),
            textAlign: TextAlign.end,
            style: NxType.mono(13.5, color: fils == null ? nx.muted : nx.text,
                weight: FontWeight.w500, latin: true),
          ),
        ),
      ]),
      if (error != null) ...[
        const SizedBox(height: 6),
        Text(error, style: NxType.body(12, color: nx.danger)),
      ],
    ]);
  }

  // ── Category ────────────────────────────────────────────────────────────
  Widget _categories(Nx nx, AppLocalizations l) => Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final c in allCategories)
            Semantics(
              button: true,
              selected: _f.category == c,
              // NxChip centres its label, so in a Wrap it would fill the row.
              child: IntrinsicWidth(
                child: NxChip(
                  key: ValueKey('own-form-category-$c'),
                  label: categoryLabel(l, c),
                  height: 44,
                  filled: _f.category == c,
                  fill: nx.dark ? AppColors.lime : AppColors.ink,
                  onTap: () => setState(() => _f.category = c),
                ),
              ),
            ),
        ],
      );

  // ── Date ────────────────────────────────────────────────────────────────
  Widget _dateField(Nx nx, AppLocalizations l) {
    final fmt = context.fmt;
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final d = _f.day;
    final text = d == today
        ? '${l.today} · ${fmt.weekdayDate(d)}'
        : d == today.subtract(const Duration(days: 1))
            ? '${l.yesterday} · ${fmt.weekdayDate(d)}'
            : fmt.weekdayDate(d);
    return Semantics(
      button: true,
      label: l.ownDateSemantics(text),
      excludeSemantics: true,
      child: Pressable(
        key: const ValueKey('own-form-date'),
        onTap: _pickDate,
        child: Container(
          constraints: const BoxConstraints(minHeight: 54),
          padding: const EdgeInsetsDirectional.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(
            color: nx.card,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: nx.line, width: 2),
          ),
          child: Row(children: [
            Expanded(child: Text(text, style: NxType.mono(15, color: nx.text))),
            const SizedBox(width: 12),
            Icon(Icons.calendar_today_outlined, size: 20, color: nx.text),
          ]),
        ),
      ),
    );
  }

  // ── Server error (design 4.2 / 4.8) ────────────────────────────────────
  Widget _serverBanner(Nx nx, AppLocalizations l, ApiException e) {
    final text = e.fromServer ? context.asSent(e.message) : e.isNoConnection ? e.message : l.ownSaveFailed;
    return Semantics(
      liveRegion: true,
      child: Column(
        key: const ValueKey('own-form-error'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // A limit is amber (the caps, the limiter); anything else coral.
          NxNoticeBanner(text, error: e.statusCode != 429),
          if (e.code == 'cap_unverified') ...[
            const SizedBox(height: 12),
            OutlinedButton(
              key: const ValueKey('own-form-verify'),
              // Pushed over the form, so nothing typed is lost.
              onPressed: () => VerifyEmailScreen.open(context),
              style: NxButtonStyle.outline(nx),
              child: Text(l.verifyEmailButton),
            ),
          ],
        ],
      ),
    );
  }
}
