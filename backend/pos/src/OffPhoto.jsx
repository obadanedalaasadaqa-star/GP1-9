// The only place a product photo is rendered (S111): the only file allowed a dynamic src, so it checks the host itself.
import { useState } from 'react';
import { t } from './i18n/index.js';
import { offLink } from './lib/off.js';
import { Ltr, rich } from './ui.jsx';

const OFF_IMAGE = /^https:\/\/images\.openfoodfacts\.org\/images\/products\/[A-Za-z0-9/_.-]+$/;

// url: the stored photo link; code: the barcode for the credit link; credit: the sentence; children: e.g. Remove photo.
export function OffPhoto({ url, code, credit, children }) {
  const [broken, setBroken] = useState(false);
  if (typeof url !== 'string' || !OFF_IMAGE.test(url) || url.includes('..')) return null;
  const link = offLink(code);
  return (
    <div className="nx-photo-row">
      {!broken && <img className="nx-photo" src={url} alt="" referrerPolicy="no-referrer" loading="lazy" width={96} height={96} onError={() => setBroken(true)} />}
      <div className="nx-stack nx-gap-6">
        <p className="nx-help">{credit}</p>
        {link && (
          <a className="nx-link nx-fs-13" href={link} target="_blank" rel="noopener noreferrer">
            {t('lookup.view')}<span className="nx-visually-hidden"> {t('common.newTab')}</span>
          </a>
        )}
        {children}
      </div>
    </div>
  );
}

// "Name and photo from Open Food Facts, under the ODbL licence." with the proper names kept left to right.
export const offCredit = (key) => rich(key, { off: <Ltr>Open Food Facts</Ltr>, odbl: <Ltr>ODbL</Ltr> });
