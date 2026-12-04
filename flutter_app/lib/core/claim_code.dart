/// The claim code of a printed POS receipt (Phase 17): NXC-XXXXX-XXXXX over the
/// 30-letter business code alphabet. A mirror of the server's `normalizeClaimCode`
/// (backend/src/lib/claimCode.js): both accept the same typed or scanned text.
const _alphabet = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const _bodyLength = 10;

/// Arabic-Indic and Persian digits to 0-9, then capitals (as typed or as the keyboard gives them).
String claimInputText(String s) => s.replaceAllMapped(RegExp('[٠-٩۰-۹]'), (m) {
      final c = m[0]!.codeUnitAt(0);
      return String.fromCharCode(c >= 0x6F0 ? c - 0x6F0 + 48 : c - 0x660 + 48);
    }).toUpperCase();

/// "NXC-ABCDE-FGHJK" for typed or scanned text (any case, with or without the
/// dashes, spaces or the NXC prefix), or null. A URL, the customer's own NEXUS:
/// QR or any other code gives null.
String? normalizeClaimCode(String text) {
  if (text.length > 40) return null;
  var t = claimInputText(text).replaceAll(RegExp(r'[\s-]'), '');
  if (t.length == _bodyLength + 3 && t.startsWith('NXC')) t = t.substring(3);
  if (t.length != _bodyLength) return null;
  for (final c in t.split('')) {
    if (!_alphabet.contains(c)) return null;
  }
  return 'NXC-${t.substring(0, 5)}-${t.substring(5)}';
}
