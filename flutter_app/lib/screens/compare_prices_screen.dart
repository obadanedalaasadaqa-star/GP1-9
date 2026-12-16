import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../core/api_client.dart';
import '../core/constants.dart';
import '../core/design.dart';
import '../core/formatting.dart';
import '../core/l10n.dart';
import '../core/money.dart';
import '../core/price_models.dart';
import '../widgets/notice_banner.dart';

/// The same item at two or more stores, from the user's own receipts (Extra 4, design 1.5). Loaded
/// fresh each time and never saved on the phone, so offline shows the error with a retry.
class ComparePricesScreen extends StatefulWidget {
  const ComparePricesScreen({super.key});

  @override
  State<ComparePricesScreen> createState() => _ComparePricesScreenState();
}

class _ComparePricesScreenState extends State<ComparePricesScreen> {
  List<PriceProduct>? _products;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _products = null;
      _failed = false;
    });
    try {
      final products = await ApiClient.getPrices();
      if (mounted) setState(() => _products = products);
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final products = _products;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: nx.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark,
      child: Scaffold(
      backgroundColor: nx.bg,
      body: SafeArea(
        child: RefreshIndicator(
          color: AppColors.ink,
          backgroundColor: AppColors.lime,
          onRefresh: _load,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsetsDirectional.fromSTEB(20, 10, 20, 40),
            children: [
              const Align(alignment: AlignmentDirectional.centerStart, child: NxBackButton()),
              const SizedBox(height: 14),
              Semantics(
                header: true,
                child: Text(l.compareTitle, style: NxType.display(34, color: nx.text, letterSpacing: -1.4, height: 1.05)),
              ),
              const SizedBox(height: 8),
              Text(l.compareIntro, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
              const SizedBox(height: 16),
              if (_failed) ...[
                NxNoticeBanner(l.compareFail, error: true),
                const SizedBox(height: 12),
                OutlinedButton(onPressed: _load, style: NxButtonStyle.outline(nx), child: Text(l.tryAgain)),
              ] else if (products == null)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Center(
                    child: Semantics(
                      label: l.loading,
                      child: SizedBox(
                          width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5, color: nx.accent)),
                    ),
                  ),
                )
              else if (products.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Column(children: [
                    Text(l.compareEmptyTitle, textAlign: TextAlign.center, style: NxType.display(22, color: nx.text)),
                    const SizedBox(height: 8),
                    Text(l.compareEmptyBody,
                        textAlign: TextAlign.center, style: NxType.body(14.5, color: nx.muted, height: 1.4)),
                  ]),
                )
              else ...[
                for (final p in products) ...[
                  _ProductCard(product: p),
                  const SizedBox(height: 16),
                ],
                if (products.length >= 50)
                  Text(l.compareLimit, textAlign: TextAlign.center, style: NxType.body(12.5, color: nx.muted)),
              ],
            ],
          ),
        ),
      ),
    ),
    );
  }
}

class _ProductCard extends StatelessWidget {
  final PriceProduct product;
  const _ProductCard({required this.product});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    return NxCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(context.asSent(product.name),
            maxLines: 2, overflow: TextOverflow.ellipsis, style: NxType.display(18, color: nx.text)),
        if (product.allSame) ...[
          const SizedBox(height: 4),
          Text(l.compareSame, style: NxType.body(12.5, color: nx.muted)),
        ],
        const SizedBox(height: 10),
        for (var i = 0; i < product.stores.length; i++) ...[
          if (i > 0) const NxRowDivider(),
          _StoreRow(price: product.stores[i], cheapest: product.isCheapest(product.stores[i])),
        ],
      ]),
    );
  }
}

class _StoreRow extends StatelessWidget {
  final StorePrice price;
  final bool cheapest;
  const _StoreRow({required this.price, required this.cheapest});

  @override
  Widget build(BuildContext context) {
    final nx = Nx.of(context);
    final l = context.l10n;
    final f = context.fmt;
    final date = f.dayMonthYear(price.date);
    final unit = price.price;
    return Semantics(
      container: true,
      excludeSemantics: true,
      label: [context.asSent(price.storeName), f.amountSemantics(unit) ?? f.amountText(unit), date, if (cheapest) l.compareCheapest]
          .join(l.listSeparator),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 44),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text(context.asSent(price.storeName), style: NxType.body(14.5, weight: FontWeight.w600, color: nx.text)),
                  if (cheapest) _CheapestTag(color: nx.text, label: l.compareCheapest),
                ]),
                const SizedBox(height: 2),
                Text(date, style: NxType.mono(12, color: nx.muted)),
              ]),
            ),
            const SizedBox(width: 12),
            Text.rich(TextSpan(children: [
              TextSpan(text: formatJd(unit), style: NxType.mono(15, weight: FontWeight.w500, color: nx.text)),
              TextSpan(text: l.unitSuffix, style: NxType.mono(12, color: nx.muted)),
            ])),
          ]),
        ),
      ),
    );
  }
}

/// A neutral outline tag, like OwnReceiptTag but with words only: not teal, not the action colour.
class _CheapestTag extends StatelessWidget {
  final Color color;
  final String label;
  const _CheapestTag({required this.color, required this.label});

  @override
  Widget build(BuildContext context) => Container(
        key: const ValueKey('cheapest-tag'),
        height: 22,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(11),
          border: Border.all(color: color, width: 1.5),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Text(label, style: NxType.body(12, weight: FontWeight.w700, color: color)),
        ]),
      );
}
