import english from './english.js';
import * as shared from '../shared/library.js';

// The server renders the catalogue language before Vue starts. Node tests and
// static previews use the original Russian UI unless explicitly configured.
const devLanguage = import.meta.env?.DEV && globalThis.localStorage?.getItem('apm-dev-language');
export const locale = (devLanguage || globalThis.document?.documentElement.lang) === 'en' ? 'en' : 'ru';
export const t = (text) =>
  locale === 'en' && Object.hasOwn(english, text) ? english[text] : text;

function labels(values) {
  return Object.fromEntries(Object.entries(values).map(([id, value]) => [id, t(value)]));
}
export const categories = labels(shared.categories);
export const criteria = labels(shared.criteria);
export const defects = labels(shared.defects);
export const selectionReasons = labels(shared.selectionReasons);
export const reviewReason = (photo) =>
  photo.personal === 'review' && (photo.personalReason || photo.label) && !photo.duplicate_of
    ? photo.personalReason || photo.label
    : t(shared.reviewReason(photo));
