// The Open Food Facts credit link (S112). Built only from a digit code, so a barcode an owner typed
// as any text can never steer the link.
export const offLink = (code) => (typeof code === 'string' && /^[0-9]{8,14}$/.test(code)
  ? `https://world.openfoodfacts.org/product/${encodeURIComponent(code)}` : null);
