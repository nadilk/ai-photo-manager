import { locale, t } from './i18n.js';
import { api, fileCount } from './library.js';

export function reviewRequest(privateView, action, rows, filter, onProgress) {
  const items = rows.map(({ id, size, modified, decision, edit_revision }) => ({ id, size, modified, decision, edit_revision }));
  return api('/review' + (privateView ? '?access=private' : ''), {
    method: 'POST', onProgress,
    body: { items, action, filter, confirm: action === 'recycle' ? 'windows-recycle' : action === 'unhide' ? 'show-in-library' : undefined },
  });
}

export function undoTitle(step) {
  if (!step) return '';
  const label = {
    keep: t('Оставить'),
    discard: t('На удаление'),
    restore: t('Вернуть'),
    copies: t('Разбор копий'),
  }[step.action];
  const action = locale === 'en' ? 'Undo “' + label + '”' : 'Отменить «' + label + '»';
  return action + ' · ' + fileCount(step.count) + ' (Ctrl+Z)';
}

// Keep one public bookmark on this device, never filenames or free text.
const key = 'apm-review-position';
export function bookmark() {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    if (Number.isSafeInteger(value?.id) && Number.isSafeInteger(value.index) && value.index >= 0)
      return value;
  } catch {
    /* Browsers can disable persistent storage. */
  }
  return null;
}
export function remember(position) {
  try {
    if (position) localStorage.setItem(key, JSON.stringify(position));
    else localStorage.removeItem(key);
  } catch {
    /* The current session still works. */
  }
}
