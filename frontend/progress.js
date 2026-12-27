import { t } from './i18n.js';
import { fileCount } from './library.js';

export function analysisProgress(s) {
  if (s.seriesPending && (s.comparing || (!s.queued && !s.personalPending && !s.toPrepare))) {
    const total = s.seriesTotal;
    const done = total - s.seriesPending;
    const label = s.paused ? t('На паузе') : s.issue ? t('Анализ остановлен') : t('Проверка серий');
    return {
      label,
      done,
      total,
      left: s.seriesPending,
      percent: Math.floor((100 * done) / total),
      eta: '',
      comparing: true,
    };
  }
  if (s.originPending && (s.checkingVideos || (!s.queued && !s.personalPending && !s.toPrepare))) {
    const total = s.originTotal;
    const done = total - s.originPending - (s.originDeferred || 0);
    return {
      label: s.paused ? t('На паузе') : s.issue ? t('Анализ остановлен') : t('Проверка видео'),
      total, done, left: s.originPending, checkingVideos: true,
      percent: Math.floor(100 * done / total), eta: '',
    };
  }
  const done = s.analyzed || 0;
  const total = Math.max(done, (s.total || 0) - (s.errors || 0) - (s.offline || 0));
  const left = total - done;
  const percent = !total ? 0 : left ? Math.min(99, Math.round((100 * done) / total)) : 100;
  const videos = Math.min(left, Math.max(0, (s.videosPending ?? s.videos - s.videosDone) || 0));
  const photos = left - videos;
  let label = s.total ? t('Анализ завершён') : t('Нет файлов');
  if (s.paused) label = t('На паузе');
  else if (s.issue) label = t('Анализ остановлен');
  else if (s.personalizing || (!left && s.personalPending)) label = t('Проверка по вашему правилу');
  else if (s.naming) label = t('Названия событий');
  else if (s.running && left) label = t('Идёт анализ');
  else if (s.indexActive || s.toPrepare) label = t('Чтение файлов');
  else if (left) label = t('В очереди');
  else if (s.errors || s.offline)
    label = t('Пропущено · ') + fileCount((s.errors || 0) + (s.offline || 0));

  let eta = '';
  if (left && s.running && !s.paused && !s.issue && !s.naming) {
    if ((photos && !s.secondsPhoto) || (videos && !s.secondsVideo)) {
      eta = t('Оцениваем оставшееся время…');
    } else {
      const seconds = photos * (s.secondsPhoto || 0) + videos * (s.secondsVideo || 0);
      eta =
        seconds < 60
          ? t('Осталось меньше минуты')
          : seconds >= 5400
            ? t('Осталось около ') + Math.round(seconds / 3600) + t(' ч')
            : t('Осталось около ') + Math.round(seconds / 60) + t(' мин');
    }
  }
  return { label, done, total, left, percent, eta };
}
