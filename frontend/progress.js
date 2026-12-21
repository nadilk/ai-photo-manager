import { fileCount } from './library.js';

export function analysisProgress(s) {
  if (s.seriesPending && (s.comparing || (!s.queued && !s.personalPending && !s.toPrepare))) {
    const total = s.seriesTotal;
    const done = total - s.seriesPending;
    const label = s.paused ? 'На паузе' : s.issue ? 'Анализ остановлен' : 'Проверка серий';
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
  const done = s.analyzed || 0;
  const total = Math.max(done, (s.total || 0) - (s.errors || 0) - (s.offline || 0));
  const left = total - done;
  const percent = !total ? 0 : left ? Math.min(99, Math.round((100 * done) / total)) : 100;
  const videos = Math.min(left, Math.max(0, (s.videosPending ?? s.videos - s.videosDone) || 0));
  const photos = left - videos;
  let label = s.total ? 'Анализ завершён' : 'Нет файлов';
  if (s.paused) label = 'На паузе';
  else if (s.issue) label = 'Анализ остановлен';
  else if (s.personalizing || (!left && s.personalPending)) label = 'Проверка по вашему правилу';
  else if (s.naming) label = 'Названия событий';
  else if (s.running && left) label = 'Идёт анализ';
  else if (s.indexActive || s.toPrepare) label = 'Чтение файлов';
  else if (left) label = 'В очереди';
  else if (s.errors || s.offline)
    label = 'Пропущено · ' + fileCount((s.errors || 0) + (s.offline || 0));

  let eta = '';
  if (left && s.running && !s.paused && !s.issue && !s.naming) {
    if ((photos && !s.secondsPhoto) || (videos && !s.secondsVideo)) {
      eta = 'Оцениваем оставшееся время…';
    } else {
      const seconds = photos * (s.secondsPhoto || 0) + videos * (s.secondsVideo || 0);
      eta =
        seconds < 60
          ? 'Осталось меньше минуты'
          : seconds >= 5400
            ? 'Осталось около ' + Math.round(seconds / 3600) + ' ч'
            : 'Осталось около ' + Math.round(seconds / 60) + ' мин';
    }
  }
  return { label, done, total, left, percent, eta };
}
