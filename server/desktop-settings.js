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
    if (action === 'cancel' && state.busy && state.target && state.action !== 'remove') {
      send('cancel');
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
    } else if (['apply', 'redownload', 'remove'].includes(action)) {
      const option = state.choices.find((item) => item.id === id);
      const managed = option?.embedded && option.installed && readAiProfile(id).embedded;
      if (!option || !state.revision || revision !== state.revision ||
          (action === 'apply' ? option.blocked : !managed || (action === 'redownload' && !option.canDownload)))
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
