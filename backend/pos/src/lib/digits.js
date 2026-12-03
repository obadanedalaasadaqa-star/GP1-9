// Arabic-Indic (U+0660) and Persian (U+06F0) digits → 0-9 (Q-D3).
export const toLatinDigits = (s) => String(s)
  .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
  .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6F0));

// Arabic letters where a barcode was expected = the scanner typed on an Arabic layout.
export const hasArabicLetters = (s) => /[ء-ي]/.test(s);
