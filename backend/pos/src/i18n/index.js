import en from './en.js';
import ar from './ar.js';
import { LANG_KEY, store } from '../api.js';

const tables = { en, ar };

export const lang = () => (document.documentElement.lang === 'ar' ? 'ar' : 'en');

export function setLang(l) {
  document.documentElement.lang = l;
  document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
  store(localStorage, LANG_KEY, l);
}

// t('key', { n: 3 }) — plural tables pick their form with Intl.PluralRules;
// {placeholders} are filled as given (figures stay 0-9).
export function t(key, vars = {}) {
  const l = lang();
  let s = tables[l][key] ?? en[key] ?? key;
  if (typeof s === 'object') s = s[new Intl.PluralRules(l).select(vars.n)] ?? s.other;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
