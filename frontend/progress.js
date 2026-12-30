import { fileCount } from './library.js';
import { t, locale } from './i18n.js';
import { progressSnapshot } from '../shared/progress.js';

export function analysisProgress(s) {
  const p = s.progress ?? progressSnapshot({ language: locale, ...s });
  const { done, total, left, percent, seconds } = p;
  let eta = '';
  if (seconds != null)
    eta =
      seconds < 60
        ? t('Осталось меньше минуты')
        : seconds >= 5400
          ? t('Осталось около ') + Math.round(seconds / 3600) + t(' ч')
          : t('Осталось около ') + Math.round(seconds / 60) + t(' мин');
  else if (p.state === 'analysis') eta = t('Оцениваем оставшееся время…');
  const label = p.state === 'skipped' ? p.label + ' · ' + fileCount(p.skipped) : p.label;
  return {
    label,
    ...(['selection', 'selectionFailed'].includes(p.stage) && { selection: true }),
    done,
    total,
    left,
    percent,
    eta,
    ...(p.stage === 'series' && { comparing: true }),
    ...(['videos', 'deferred'].includes(p.stage) && { checkingVideos: true }),
  };
}
