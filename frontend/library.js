const numbers = new Intl.NumberFormat('ru');
const plurals = new Intl.PluralRules('ru');
export const count = (number) => numbers.format(number ?? 0);
export function fileCount(n, folder = false) {
  const forms = folder
    ? { one: 'папка', few: 'папки', many: 'папок' }
    : { one: 'файл', few: 'файла', many: 'файлов' };
  return count(n) + ' ' + forms[plurals.select(n ?? 0)];
}
export const formatBytes = (n) =>
  n >= 1073741824 ? score(n / 1073741824) + ' ГБ' : count(Math.round(n / 1048576)) + ' МБ';
export function duration(seconds) {
  const n = Math.floor(seconds || 0);
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
}
export const score = (number) =>
  new Intl.NumberFormat('ru', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    number,
  );
export const dateLabel = (value) =>
  value?.length === 7
    ? new Intl.DateTimeFormat('ru', { month: 'long', year: 'numeric' })
        .format(new Date(value + '-01T12:00:00'))
        .replace(/^./, (x) => x.toUpperCase())
    : value
      ? new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long', year: 'numeric' }).format(
          new Date(value.slice(0, 10) + 'T12:00:00'),
        )
      : 'Дата неизвестна';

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
  const response = await fetch('/api' + url, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body && JSON.stringify(options.body),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.error || 'AI Photo Manager не отвечает. Проверьте локальный сервер.');
  }
  if (response.status !== 204 && response.status !== 202) return response.json();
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
