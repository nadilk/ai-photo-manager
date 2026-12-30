// One snapshot drives both the browser and the tray. Counts always refer
// to the displayed queue. A periodic directory walk isn't a new analysis.
const labels = {
  records: ['Проверка записей', 'Checking records'],
  selection: ['Обновляем рекомендации', 'Updating suggestions'],
  selectionFailed: ['Сбой обновления рекомендаций', 'Could not update suggestions'],
  series: ['Проверка серий', 'Checking bursts'],
  videos: ['Проверка видео', 'Checking videos'],
  deferred: ['Видео отложены', 'Videos deferred'],
  preview: ['Предпросмотр правила', 'Rule preview'],
  personal: ['Проверка по вашему правилу', 'Checking your rule'],
  naming: ['Названия событий', 'Naming events'],
  analysis: ['Идёт анализ', 'Analyzing'],
  reading: ['Чтение файлов', 'Reading files'],
  waiting: ['В очереди', 'Queued'],
  done: ['Анализ завершён', 'Analysis complete'],
  empty: ['Нет файлов', 'No files'],
  skipped: ['Пропущено', 'Skipped'],
  paused: ['На паузе', 'Paused'],
  error: ['Анализ остановлен', 'Analysis stopped'],
};

export function progressSnapshot(s) {
  const skipped = (s.errors || 0) + (s.offline || 0);
  let done = s.analyzed || 0;
  let total = Math.max(done, (s.total || 0) - skipped);
  let stage = skipped ? 'skipped' : s.total ? 'done' : 'empty';
  const deferred = s.originDeferred || 0;
  const base = done < total || s.toPrepare || s.queued;
  if (s.naming) stage = 'naming';
  else if (s.personalPreviewId && !s.personalPreviewReady &&
      (s.personalizing || (!base && !s.comparing && !s.checkingVideos))) {
    stage = 'preview';
    total = s.personalPreviewTotal;
    done = s.personalPreviewDone;
  } else if (s.personalPending && (s.personalizing || (!base && !s.comparing && !s.checkingVideos))) {
    stage = 'personal';
    total = Math.max(s.personalTotal || 0, s.personalPending || 0);
    done = total - (s.personalPending || 0);
  } else if (s.seriesPending && (s.comparing || (!base && !s.checkingVideos))) {
    stage = 'series';
    total = s.seriesTotal;
    done = total - s.seriesPending;
  } else if ((s.originPending || (deferred && !s.recordPending)) && (s.checkingVideos || !base)) {
    stage = s.originPending ? 'videos' : 'deferred';
    total = s.originTotal;
    done = total - (s.originPending || 0) - deferred;
  } else if (s.recordPending && !base) {
    stage = 'records';
    total = Math.max(s.recordTotal || 0, s.recordPending);
    done = total - s.recordPending;
  } else if (s.running && done < total) stage = 'analysis';
  else if (s.toPrepare) stage = 'reading';
  else if (done < total) stage = 'waiting';
  else if (s.total && (s.updatingSelection || s.selectionFailed)) {
    // Grouping uses saved observations and has no file counter of its own.
    stage = s.updatingSelection ? 'selection' : 'selectionFailed';
    total = done = 0;
  }
  const left = total - done;
  const percent = !total
    ? 0
    : !left
      ? 100
      : Math.min(
          99,
          ['series', 'videos', 'deferred'].includes(stage)
            ? Math.floor((100 * done) / total)
            : Math.round((100 * done) / total),
        );
  const state = s.paused ? 'paused' : s.issue ? 'error' : stage;
  const label = labels[state][s.language === 'en' ? 1 : 0];
  let seconds = null;
  if (left && s.running && state === stage) {
    if (['personal', 'preview'].includes(stage) && s.secondsPersonal) seconds = left * s.secondsPersonal;
    if (stage === 'videos') seconds = s.secondsOrigin ? s.originPending * s.secondsOrigin : null;
    if (stage === 'analysis') {
      const videos = Math.min(left, Math.max(0, (s.videosPending ?? s.videos - s.videosDone) || 0));
      const photos = left - videos;
      if ((!photos || s.secondsPhoto) && (!videos || s.secondsVideo))
        seconds = photos * (s.secondsPhoto || 0) + videos * (s.secondsVideo || 0);
    }
  }
  return {
    stage,
    state,
    label,
    total,
    done,
    left,
    percent,
    seconds,
    skipped,
    deferred,
    excluded: s.originSkipped || 0,
    retryAt: s.originRetryAt ?? null,
  };
}
