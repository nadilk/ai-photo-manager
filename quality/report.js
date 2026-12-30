import { percent } from './metrics.js';

const titles = {
  review: 'На разбор', primary: 'Первичный отбор', system: 'Системный отбор',
  private: 'Приватность', queue: 'Публичная очередь', dependent: 'По личному правилу',
};
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const rate = value => percent(value).replace('.', ',');

function table(rows) {
  if (!rows.length) return '';
  return `<div class="scroll"><table><thead><tr>
    <th>Материал</th><th>Цель</th><th>Проверено</th><th>TP</th><th>TN</th>
    <th>FP</th><th>FN</th><th>Точность</th><th>Полнота</th><th>F1</th></tr></thead><tbody>
    ${rows.map(c => `<tr><td>${c.kind === 'photo' ? 'Фото' : 'Видео'}</td>
      <td>${titles[c.target]}${c.group ? ' · ' + escape(c.group) : ''}</td><td>${c.n} / ${c.n + c.skipped}</td>
      <td>${c.tp}</td><td>${c.tn}</td><td class="${c.fp ? 'warn' : ''}">${c.fp}</td>
      <td class="${c.fn ? 'warn' : ''}">${c.fn}</td><td>${rate(c.precision)}</td>
      <td>${rate(c.recall)}</td><td>${rate(c.f1)}</td></tr>`).join('')}
    </tbody></table></div>`;
}

function purposeTable(stages) {
  const rows = stages.filter(row => row.expectedPurpose);
  if (!rows.length) return '';
  const names = { memory: 'Воспоминание', record: 'Запись', inspection: 'Осмотр',
    accidental: 'Случайный кадр', fragment: 'Фрагмент', diagnostic: 'Диагностика' };
  const initial = rows.filter(row => row.initialPurpose);
  const wrong = rows.filter(row => row.expectedPurpose !== row.purpose);
  return `<section><h2>Назначение кадра</h2><p>Совпало у ${rows.length - wrong.length} из ${rows.length} файлов.</p>
    ${initial.length ? '<p>Первый ответ модели совпал у ' +
      initial.filter(row => row.expectedPurpose === row.initialPurpose).length + ' из ' + initial.length +
      ' файлов с сохранённым исходным ответом.</p>' : ''}
    ${wrong.length ? '<div class="scroll"><table><tr><th>Пример</th><th>Ожидали</th><th>Распознано</th></tr>' +
      wrong.map(row => `<tr><td>${escape(row.id)}</td><td>${escape(names[row.expectedPurpose])}</td>
      <td>${escape(names[row.purpose])}</td></tr>`).join('') + '</table></div>' : ''}</section>`;
}

function stageTable(stages, failed) {
  const format = value => value == null ? '—' : value ? 'Да' : 'Нет';
  const errors = new Set(failed.map(key => key.split('/')[0]));
  const ordered = stages.toSorted((a, b) => Number(errors.has(b.id)) - Number(errors.has(a.id)));
  return `<section><h2>Путь рекомендации</h2>
    <p>Разметка для разбора есть у ${stages.filter(r => r.expected != null).length} из ${stages.length} файлов.
    Сначала показаны примеры с расхождениями. Прочерк в столбце «Ожидали» означает, что решение спорное или не размечено.</p>
    <div class="scroll"><table><thead><tr><th>Пример</th><th>Материал</th><th>Ожидали</th>
    <th>Сначала</th><th>После группировки</th><th>На разбор</th><th>Приватный</th><th>В очереди</th></tr></thead>
    <tbody>${ordered.map(row => `<tr><td class="${errors.has(row.id) ? 'warn' : ''}">${escape(row.id)}</td>
      <td>${row.kind === 'photo' ? 'Фото' : 'Видео'}</td>
      ${['expected', 'primary', 'system', 'review', 'private', 'queue'].map(key =>
        `<td class="${failed.includes(row.id + '/' + key) ? 'warn' : ''}">${format(row[key])}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p>«Сначала» учитывает первичный анализ и техническое качество. Дальше учитываются серии и дополнительные признаки видео.
    В публичной очереди видны только доступные для разбора файлы.</p></section>`;
}

export function renderReport({ run, metrics, checked, failed, missing, stages }) {
  const date = new Date(run.finishedAt).toLocaleString('ru-RU', {
    timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short',
  });
  const labelled = stages.filter(row => row.expected != null);
  const excess = labelled.filter(row => !row.expected && row.review).length;
  const misses = labelled.filter(row => row.expected && !row.review).length;
  const sections = ['holdout', 'regression'].map(split => {
    const rows = metrics.filter(c => c.split === split);
    if (!rows.length) return '';
    const summary = rows.filter(c => !c.group);
    return `<section><h2>${split === 'holdout' ? 'Контрольная выборка' : 'Известные сценарии'}</h2>
      ${table(summary)}
      ${summary.map(c => {
        const misses = [c.fp && 'Лишние срабатывания — ' + c.falsePositives.join(', '),
          c.fn && 'Пропуски — ' + c.falseNegatives.join(', ')].filter(Boolean);
        return misses.length ? '<p><b>' + titles[c.target] + ' · ' + (c.kind === 'photo' ? 'фото' : 'видео') +
          '</b><br>' + escape(misses.join(' · ')) + '</p>' : '';
      }).join('')}
      ${rows.length > summary.length ? '<details><summary>По семействам сцен</summary>' +
        table(rows.filter(c => c.group)) + '</details>' : ''}</section>`;
  }).join('');
  return `<!doctype html><html lang="ru"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>AI Photo Manager · Оценка отбора</title><style>
  body{background:#1e2026;color:#eceef3;font:16px/1.55 system-ui;margin:auto;max-width:1100px;padding:4vw;overflow-wrap:anywhere}
  h1,h2{line-height:1.2}header,summary,.warn{color:#ffd080}summary{cursor:pointer}
  section{margin:1.5rem 0;padding:1.3rem;background:#282b33;border-radius:14px}h2{margin-top:0}
  .scroll{overflow:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
  td,th{border-bottom:1px solid #414551;padding:.65rem;text-align:right;white-space:nowrap}
  td:nth-child(-n+2),th:nth-child(-n+2){text-align:left}th,footer{color:#c3cad8}details{margin-top:1rem}
  .stats{display:flex;gap:1rem;flex-wrap:wrap}.stats div{flex:1 0 8rem}.stats b{display:block;font-size:1.55rem}
  @media(max-width:520px){section{padding:1rem}td,th{padding:.5rem}}
  </style><header>AI PHOTO MANAGER ${escape(run.app ?? '')} · ${escape(run.model)} · ${date} UTC</header>
  <h1>Качество отбора</h1>
  ${labelled.length ? `<div class="stats">
    <div><b>${labelled.length - excess - misses} из ${labelled.length}</b>Совпало по разбору</div>
    <div><b class="${excess ? 'warn' : ''}">${excess}</b>Лишних в разборе</div>
    <div><b class="${misses ? 'warn' : ''}">${misses}</b>Пропущено</div></div>` : ''}
  <p>Файлов — ${run.cases} · проверок — ${checked.length} · расхождений — ${failed.length} · неполных примеров — ${missing.length}</p>
  ${sections}
  ${purposeTable(stages)}
  ${stageTable(stages, failed)}
  <section><h2>Все расхождения</h2>${escape(failed.join(' · ') || 'Нет')}</section>
  <footer>TP и TN — верные положительные и отрицательные ответы. FP — ложные срабатывания,
  FN — пропуски. Для приватности FN означает, что приватный файл признан публичным.
  Точность показывает долю верных срабатываний, полнота — долю найденных примеров среди ожидаемых.
  Прочерк означает, что показатель нельзя вычислить. Примеры без разметки по цели не входят в её расчёт.
  Выборка синтетическая. Её результат нельзя переносить на всю фототеку.</footer></html>`;
}
