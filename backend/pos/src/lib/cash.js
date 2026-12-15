// The cash count form (Extra 3, design 5.2), as a pure reducer. Amounts are typed text and live in memory only:
// never in localStorage or any storage (S153).
//
// state: { opening, counted, clientId, lastNumber, current, banner } where current is the server's
// { lastNumber, sinceAt, openingFils, salesFils, refundFils } and banner is null | 'changed' | 'changedCount'.
import { formatFils } from './money.js';

// 357750 → "357.750" for the input; no thousands comma, so parseFils reads it back.
export const amountText = (fils) => formatFils(fils).replace(/,/g, '');

/** The form for a fresh `current`. clientId: a new id (crypto.randomUUID() in the screen, passed in to keep this pure). */
export const cashInit = (current, clientId) => ({
  opening: amountText(current.openingFils), counted: '', clientId, lastNumber: current.lastNumber, current, banner: null,
});

/**
 * edit { field: 'opening' | 'counted', value, clientId }: any edit gets a new clientId, or the server would answer the old one with the old count.
 * saved { current, clientId }: after a 201 or a replayed 200 the opening is prefilled again from `current`, the counted cash is cleared.
 * count_changed { current, clientId }: the figures update; a typed opening survives unless another count was saved (a new lastNumber).
 * An unchanged retry of a failed send never goes through here, so it keeps its id.
 */
export function cashForm(state, a) {
  switch (a.type) {
    case 'edit': return { ...state, [a.field]: a.value, clientId: a.clientId, banner: null };
    case 'saved': return cashInit(a.current, a.clientId);
    case 'count_changed': {
      const another = a.current.lastNumber !== state.lastNumber;
      return {
        ...state, current: a.current, clientId: a.clientId, banner: another ? 'changedCount' : 'changed',
        ...(another ? { opening: amountText(a.current.openingFils), lastNumber: a.current.lastNumber } : {}),
      };
    }
    default: return state;
  }
}
