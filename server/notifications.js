import { randomUUID } from 'node:crypto';
import { getSetting, setSetting } from './db.js';

export function mediaMessage(error, kind) {
  const message = String(error?.message || error);
  if (error?.code === 'ENOENT') return 'Файл недоступен. Проверьте папку с оригиналом.';
  if (/moov atom not found/i.test(String(error?.stderr || message)))
    return 'В видео нет данных для воспроизведения. Попробуйте восстановить файл из исходной копии.';
  if (/^Command failed|ffmpeg\.exe/i.test(message))
    return 'Не удалось прочитать видео. Проверьте, открывается ли оригинал и полностью ли он загружен.';
  if (/неполную карточку|не завершила карточку|JSON/i.test(message))
    return 'Модель не смогла закончить оценку. Повторите обработку.';
  if (/^[А-ЯЁ]/.test(message)) return message.split('\n')[0].slice(0, 200);
  return kind === 'video'
    ? 'Не удалось прочитать видео.'
    : 'Не удалось обработать снимок. Проверьте оригинал.';
}

// One active incident per cause. Only lifecycle and acknowledgement state goes to disk.
export function notificationCenter(db) {
  const key = 'notifications.v1';
  const records = new Map(JSON.parse(getSetting(db, key, '[]')));
  const save = () => setSetting(db, key, JSON.stringify([...records]));

  function active(stats) {
    const items = [];
    const current = new Set();
    let changed = false;
    function add(cause, title, message, action, urgent = false) {
      current.add(cause);
      if (!records.has(cause)) {
        records.set(cause, { id: randomUUID(), read: false, delivered: false });
        changed = true;
      }
      items.push({ ...records.get(cause), title, message, action, urgent });
    }

    const model = stats.selectedModel;
    const problem = stats.modelProblem;
    if (problem) {
      const system = !stats.embedded;
      const messages = {
        missing: [
          'Модель не найдена',
          system
            ? 'В Ollama нет ' + model + '. Верните модель или выберите другую. Очередь сохранена.'
            : 'Не найдены файлы встроенной модели. Восстановите их в настройках ИИ.',
        ],
        unavailable: [
          'Ollama недоступна',
          'Не удалось связаться с локальным движком. Проверим подключение снова автоматически.',
        ],
        incompatible: [
          'Модель не подходит для фото',
          'Выберите локальную модель с поддержкой изображений. Файлы остались в очереди.',
        ],
        runtime: [
          'Модель временно не отвечает',
          'Анализ прервался. Очередь сохранена. Повторим запрос автоматически через 15 секунд.',
        ],
      };
      const [title, message] = messages[problem] || messages.runtime;
      add('model:' + model + ':' + problem, title, message, stats.desktop ? 'model' : null, true);
    }
    if (stats.personalIssue)
      add(
        'personal-prompt',
        'Не удалось применить правило',
        'Повторим попытку через минуту. Основной анализ продолжается.',
        null,
      );
    if (stats.previewErrors) {
      add(
        'video-previews',
        'Не все превью видео обновились',
        'Прежние превью сохранены. Повторим попытку при следующем сканировании.',
        null,
      );
    }
    const folders = stats.sources
      .filter((s) => s.warning)
      .map((s) => s.id)
      .sort();
    if (folders.length)
      add(
        'folders:' + folders.join(','),
        'Нет доступа к папкам',
        'Проверьте подключение диска и доступ к папкам библиотеки.',
        'folders',
      );
    if (stats.errors)
      add(
        'files',
        'Ошибки обработки',
        'Не удалось прочитать или оценить часть библиотеки. Файлов с ошибками — ' +
          stats.errors +
          '.',
        'errors',
      );
    if (stats.offline)
      add(
        'offline',
        'Оригиналы недоступны',
        'Файлов вне устройства — ' + stats.offline + '. Для анализа сохраните их на компьютер.',
        'folders',
      );
    if (stats.visionIssue || stats.visionErrors)
      add(
        'vision',
        'Поиск лиц и серий',
        stats.visionIssue || 'Часть снимков не удалось сравнить. Остальная библиотека доступна.',
        null,
      );

    for (const cause of records.keys()) {
      if (current.has(cause)) continue;
      // A startup probe must finish before a persisted incident can be resolved.
      if (cause.startsWith('model:') && !stats.modelChecked) continue;
      records.delete(cause);
      changed = true;
    }
    if (changed) save();
    return items;
  }

  function mark(ids, field) {
    if (!['read', 'delivered'].includes(field)) return false;
    let changed = false;
    for (const record of records.values()) {
      if (!record[field] && ids.includes(record.id)) {
        record[field] = true;
        changed = true;
      }
    }
    if (changed) save();
    return changed;
  }

  return { active, mark };
}
