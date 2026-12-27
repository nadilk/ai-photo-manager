import { t, locale } from './i18n.js';
const numbers = new Intl.NumberFormat(locale);
const plurals = new Intl.PluralRules(locale);
export const count = (number) => numbers.format(number ?? 0);
export function fileCount(n, folder = false) {
  const forms = folder
    ? { one: t('папка'), few: t('папки'), many: t('папок') }
    : { one: t('файл'), few: t('файла'), many: t('файлов') };
  return count(n) + ' ' + (forms[plurals.select(n ?? 0)] ?? forms.many);
}
export function formatBytes(n) {
  if (!n) return t('0 Б');
  if (n < 1024) return count(n) + t(' Б');
  if (n < 1048576) return count(Math.round(n / 1024)) + t(' КБ');
  if (n < 1073741824) return count(Math.round(n / 1048576)) + t(' МБ');
  return score(n / 1073741824) + t(' ГБ');
}
export function duration(seconds) {
  if (!seconds) return t('Видео');
  const n = Math.max(1, Math.floor(seconds));
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor(n / 60) % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(n % 60);
}
export const score = (number) =>
  new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    number,
  );
const monthLabel = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' });
const dayLabel = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' });
export function dateLabel(value) {
  if (!value) return t('Дата неизвестна');
  const monthly = value.length === 7;
  const date = new Date((monthly ? value + '-01' : value.slice(0, 10)) + 'T12:00:00');
  if (!Number.isFinite(date.getTime())) return t('Дата неизвестна');
  return monthly
    ? monthLabel.format(date).replace(/^./, (x) => x.toUpperCase())
    : dayLabel.format(date);
}

export function access(photo) {
  if (photo?.visibility === 1) return '?access=private';
  if (photo?.visibility === -1) return '?access=pending';
  return '';
}

export function image(photo, asset = 'thumb') {
  const scope = access(photo);
  const version = photo.modified === undefined ? '' : `${scope ? '&' : '?'}v=${photo.modified}`;
  const hdr = asset !== 'video' && ['pq', 'hlg'].includes(photo.video_color);
  return `/api/photos/${photo.id}/${asset}${scope}${version}${hdr ? (scope || version ? '&' : '?') + 'hdr=1' : ''}`;
}

export function reuseRows(current, incoming, key) {
  const previous = new Map(current.map((row) => [key(row), row]));
  const rows = incoming.map((row) => {
    const old = previous.get(key(row));
    if (!old) return row;
    const fields = Object.keys(row);
    return fields.length === Object.keys(old).length &&
      fields.every(
        (field) =>
          Object.is(row[field], old[field]) ||
          (Array.isArray(row[field]) &&
            Array.isArray(old[field]) &&
            row[field].length === old[field].length &&
            row[field].every((value, i) => value === old[field][i])),
      )
      ? old
      : row;
  });
  return rows.length === current.length && rows.every((row, index) => row === current[index])
    ? current
    : rows;
}

export async function api(url, options = {}) {
  const { onProgress } = options;
  const response = await fetch('/api' + url, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json', ...(onProgress && { Accept: 'application/x-ndjson' }) } : undefined,
    body: options.body && JSON.stringify(options.body),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.error || t('AI Photo Manager не отвечает. Проверьте локальный сервер.'));
  }
  if (response.status !== 204 && response.status !== 202) {
    if (onProgress && response.headers.get('content-type')?.includes('application/x-ndjson')) {
      let tail = '';
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        const lines = (tail + chunk).split('\n');
        tail = lines.pop();
        for (const line of lines) {
          const event = JSON.parse(line);
          if (event.result) return event.result;
          onProgress(event);
        }
      }
      throw new Error(t('Исход переноса неизвестен. Проверьте Корзину и обновите список.'));
    }
    const data = await response.json();
    if (url.startsWith('/collections/category') && Array.isArray(data))
      for (const album of data) if (!album.custom) album.title = t(album.title);
    return data;
  }
}

export function readRoute() {
  const query = new URLSearchParams(location.hash.slice(1));
  const view = query.get('view') || 'all';
  return {
    view,
    key: query.get('key') || '',
    city: query.get('city') || '',
    title: query.get('title') || '',
  };
}
