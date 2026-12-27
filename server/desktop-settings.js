import { isAiProfile, readAiProfile } from './model.js';

// Only accept identifiers from the last plan reported by this tray.
// Browsers never provide paths, model URLs, executables or download sources.
export function desktopSettings(send) {
  let state = { busy: false, choices: [] };
  let timeout;
  function fail(message, statusCode = 409) {
    throw Object.assign(new Error(message), { statusCode });
  }
  function arm(ms) {
    clearTimeout(timeout);
    timeout = setTimeout(() => {
      state = {
        busy: false,
        choices: [],
        error: 'Нет ответа от приложения в трее. Обновите список.',
      };
    }, ms);
    timeout.unref();
  }
  function command({ action, id, revision } = {}) {
    if (action === 'cancel' && state.busy && state.target && state.action !== 'remove' &&
        id === state.target && revision === state.revision && !state.cancelling) {
      send('cancel ' + revision + ' ' + id);
      state = { ...state, stage: 'Отменяем настройку…', cancelling: true };
      return state;
    }
    if (state.busy) fail('Настройка уже выполняется.');
    if (action === 'inspect') {
      state = {
        ...state,
        busy: true,
        stage: 'Проверяем установленные модели',
        error: null,
        message: null,
      };
      arm(30000);
      send('inspect');
    } else if (['apply', 'download', 'redownload', 'remove'].includes(action)) {
      const option = state.choices.find((item) => item.id === id);
      const embedded = option?.embedded && readAiProfile(id).embedded;
      const allowed = option && {
        apply: !option.setup && !option.blocked,
        download: embedded && option.setup && !option.blocked,
        redownload: embedded && option.installed && option.canDownload,
        remove: embedded && option.installed,
      };
      if (!allowed?.[action] || !state.revision || revision !== state.revision)
        fail('Список моделей изменился. Обновите его и повторите выбор.');
      state = {
        ...state,
        busy: true,
        action,
        stage: action === 'remove' ? 'Удаляем встроенную модель' : 'Проверяем модель',
        target: id,
        message: null,
        error: null,
      };
      arm(300000);
      send(action + ' ' + state.revision + ' ' + option.id);
    } else fail('Неизвестное действие.', 400);
    return state;
  }
  function update(line) {
    let data;
    try {
      data = JSON.parse(Buffer.from(line, 'base64').toString('utf8'));
    } catch {
      return;
    }
    if (!state.busy) return;
    if (data?.heartbeat === true && state.target) {
      arm(300000);
      return;
    }
    if (data?.busy === true && typeof data.stage === 'string') {
      if (!state.cancelling)
        state = { ...state, busy: true, stage: data.stage, percent: data.percent };
      arm(300000);
    } else if (
      data?.busy === false &&
      /^[a-f0-9]{32}$/.test(data.revision) &&
      Array.isArray(data.choices) &&
      data.choices.every(
        (item) =>
          isAiProfile(item?.id) &&
          (item.embedded == null || item.embedded === readAiProfile(item.id).embedded),
      )
    ) {
      clearTimeout(timeout);
      state = data;
    }
  }
  return { get: () => state, command, update };
}
