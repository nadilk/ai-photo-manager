// No live API or external network. Even a successful recycle only edits this page's fixture.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100%" height="100%" fill="#465769"/></svg>';
let clip;
function video() {
  if (clip) return clip;
  // Seek tests require the finalized duration and cue table from a seekable file.
  mkdirSync('.build', { recursive: true });
  const output = '.build/journeys-' + process.pid + '.webm';
  execFileSync(process.env.FFMPEG_PATH || 'data/tools/ffmpeg.exe', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=10',
    '-t',
    '15',
    '-c:v',
    'libvpx',
    '-f',
    'webm',
    '-y',
    output,
  ]);
  clip = readFileSync(output);
  unlinkSync(output);
  return clip;
}

export async function fixture(page) {
  const writes = [],
    errors = [],
    requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource'))
      errors.push(msg.text());
  });
  const stats = {
    recommendationsAt: Date.UTC(2026, 8, 20, 16, 30),
    personalRevision: '0',
    personalEligible: 12,
    personalScope: 'all',
    personalChecked: 0,
    personalSkipped: 0,
    personalPending: 0,
    desktop: true,
    selectedModel: 'qwen3.5:9b',
    embedded: true,
    sources: [],
    years: ['2024'],
    notifications: [
      { id: 'model', title: 'Нет модели', message: 'Выберите модель.', action: 'model' },
    ],
  };
  const albums = Array.from({ length: 210 }, (_, i) => ({
    key: i + 1,
    title: 'Парк ' + (i + 1),
    city: 'Омск',
    count: 5,
    covers: [1],
    cover: 1,
    face: i + 1,
    travel: i % 3 !== 1,
    first: '2024-05-10',
    latest: '2024-05-11',
  }));
  const personalAlbums = [];
  const photos = Array.from({ length: 205 }, (_, i) => ({
    id: i + 1,
    name: 'Фото ' + (i + 1) + '.jpg',
    kind: 'photo',
    size: 50000,
    modified: 1,
    visibility: i === 8 ? 1 : 0,
    decision: i === 2 ? 'discard' : null,
    taken: '2024-05-11',
    suggested: true,
  }));
  Object.assign(photos[0], { utilityReason: 'condition', score: 3.5, visualScore: 8 });
  photos[5].kind = 'video';
  photos[5].name = 'Клип.webm';
  const models = {
    active: 'embedded',
    revision: 'a'.repeat(32),
    busy: false,
    choices: [
      { id: 'embedded', name: 'Qwen 3.5 9B', embedded: true, installed: true, canDownload: true, size: 6.6e9 },
      { id: 'embedded:qwen3-vl:8b-instruct', name: 'Qwen3-VL 8B Instruct', embedded: true, setup: true, size: 6.2e9, download: 6.2e9 },
      { id: 'embedded:qwen3-vl:4b-instruct', name: 'Qwen3-VL 4B Instruct', embedded: true, setup: true, size: 3.3e9, download: 3.3e9 },
      { id: 'qwen3-vl:8b-instruct', name: 'Qwen3-VL 8B Instruct' },
    ],
  };
  const state = { stats, errors, requests, writes, models, prompt: '', fail: false };
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      method = request.method();
    const { pathname, searchParams: q } = new URL(request.url());
    const path = pathname.slice(4);
    const body = request.postDataJSON() ?? {};
    const send = (json) => route.fulfill({ json });
    const ok = () => route.fulfill({ status: 204 });
    if (method !== 'GET') writes.push({ path, method, body });
    requests.push(path + '?' + q);
    if (path === '/events') return ok();
    if (path === '/status') {
      const marked = photos.filter((p) => !p.recycled && p.decision === 'discard');
      return send({
        ...stats,
        discarded: marked.filter((p) => !p.visibility).length,
        privateDiscarded: marked.filter((p) => p.visibility).length,
      });
    }
    if (path === '/notifications') return ok();
    if (path === '/errors') return send([{ id: 27, version: '27-20-30', name: 'failed.mp4', error: 'Файл повреждён' }]);
    if (path === '/errors/reveal') return state.offline
      ? route.fulfill({ status: 409, json: { error: 'Диск отключён' } }) : ok();
    if (path === '/control') {
      stats.paused = body.action === 'pause';
      if (body.action === 'retry') {
        stats.errors = 0;
        stats.running = true;
      }
      return ok();
    }
    if (path === '/folders')
      return send({ path: '', folders: [{ name: 'Альбом', path: 'D:/Альбом' }] });
    if (path === '/sources') {
      Object.assign(stats, {
        total: 205,
        public: 203,
        analyzed: 204,
        errors: 1,
        review: 200,
        privateReview: 1,
        sources: [{ id: 1, path: body.path, count: 205 }],
      });
      return ok();
    }
    if (path === '/sources/1') {
      stats.sources = [];
      return ok();
    }
    if (path === '/settings/learning') {
      if (method === 'PUT') state.learning = body.enabled;
      return send({ enabled: state.learning ?? true, kept: 2, marked: 4, recycled: 3, added: 0, spared: 0 });
    }
    if (path === '/settings/prompt/preview') {
      if (method === 'POST') {
        if (body.revision !== stats.personalRevision ||
          (body.action && body.id !== state.preview?.id))
          return route.fulfill({ status: 409, json: { error: 'Rule changed' } });
        if (body.action === 'expand') state.preview = { ...state.preview, limit: null, id: 'full' };
        else state.preview = body.action === 'cancel' ? null : {
          ...body, id: 'p1', done: 12, total: 12, eligible: 12, added: 2, removed: 1, ready: true, issue: false,
            matches: { review: 4, keep: 3 },
          examples: [
            { id: 1, kind: 'photo', name: '2024'.repeat(45) + '.jpg', change: 'add' },
            { id: 6, kind: 'video', name: 'Video.mp4', change: 'remove' },
          ],
        };
        stats.personalPreviewId = state.preview?.id;
        stats.personalPreviewReady = !!state.preview?.ready;
        stats.personalPreviewDone = state.preview?.done;
        stats.personalPreviewTotal = state.preview?.total;
      }
      return send({ preview: state.preview ?? null });
    }
    if (path === '/settings/prompt') {
      if (method === 'PUT') {
        if (body.revision !== stats.personalRevision ||
          (body.action === 'apply' && (!state.preview?.ready || state.preview.limit || state.preview.id !== body.id)))
          return route.fulfill({ status: 409, json: { error: 'Rule changed' } });
        state.prompt = body.prompt;
        state.visual = body.visual;
        state.stopped = ['new','stop'].includes(body.action);
        state.preview = stats.personalPreviewId = null;
        stats.personalRevision = String(Number(stats.personalRevision) + 1);
        stats.personalScope = body.action === 'new' ? 'new' : state.stopped ? 'stopped' : 'all';
        stats.personalChecked = !state.prompt || body.action === 'new' ? 0 : body.action === 'apply' ? 12 : 7;
        stats.personalPending = !state.prompt || state.stopped ? 0 : 12 - stats.personalChecked;
        stats.personalDelayed = body.action === 'resume' ? 2 : 0;
        stats.personalSkipped = state.stopped ? 12 - stats.personalChecked : 0;
        stats.personalTotal = stats.personalChecked + stats.personalPending;
      }
      return send({
        prompt: state.prompt, visual: state.visual ?? true, stopped: state.stopped,
        revision: stats.personalRevision, checked: stats.personalChecked, skipped: stats.personalSkipped,
        total: stats.personalEligible, pending: stats.personalPending, scope: stats.personalScope,
      });
    }
    if (path === '/settings/models') {
      if (state.fail)
        return route.fulfill({ status: 409, json: { error: 'Обновите список моделей.' } });
      if (method === 'GET' && state.poll && state.transfer) {
        const late = {...state.transfer,target:'embedded:qwen3-vl:8b-instruct',revision:'b'.repeat(32)};
        state.poll.waiting = true;
        state.poll.started.resolve();
        await state.poll.release.promise;
        return send(late);
      }
      if (body.action === 'cancel') state.transfer = null;
      const option = models.choices.find(c => c.id === body.id);
      if (body.action === 'remove') {
        Object.assign(option, { installed: false, setup: true, download: option.size });
      }
      if (['apply','download','redownload'].includes(body.action)) {
        if (state.download) {
          state.transfer = {
            ...models,
            busy: true,
            action: body.action,
            target: body.id,
            stage: 'Загрузка',
            percent: 35,
          };
          return send(state.transfer);
        }
        if (body.action === 'download') Object.assign(option, { installed: true, setup: false, canDownload: true });
        if (body.action === 'apply') {
          models.active = body.id;
          stats.embedded = !!option.embedded;
          stats.selectedModel = body.id === 'embedded' ? 'qwen3.5:9b' : body.id.replace(/^embedded:/, '');
          if (option.embedded) Object.assign(option, { installed: true, setup: false, canDownload: true });
        }
      }
      return send(state.transfer || models);
    }
    if (path === '/collections/album') return send(personalAlbums);
    if (path === '/albums') {
      if (body.action === 'create') personalAlbums.push({ key: 1, title: body.title,
        count: body.items.length, cover: body.items[0]?.id, ids: body.items.map(p => p.id) });
      const album = personalAlbums[0];
      if (body.action === 'cover') album.cover = body.items[0].id;
      if (body.action === 'delete') personalAlbums.pop();
      return send({ key: 1, changed: body.items.length });
    }
    if (path === '/collections/place') return send([{ ...albums[0], key: 'Россия' }]);
    if (path === '/collections/person')
      return send(albums.filter((a) => !!a.hidden === q.has('hidden')));
    if (path === '/people/merge-preview') return send([{ photo: 1, faces: [1, 2], keep: 1 }]);
    if (path.startsWith('/people/')) {
      const person = albums[Number(path.split('/').pop()) - 1];
      if (body.name) person.title = body.name;
      if (body.merge) person.lastMerge = 123;
      if (body.undo) person.lastMerge = null;
      if ('hidden' in body) person.hidden = body.hidden;
      return ok();
    }
    if (path.startsWith('/collections/')) return send(albums);
    if (path.startsWith('/stories/')) return send(body);
    if (path === '/photos' || path === '/review/selection') {
      const scope = q.get('scope');
      const start = Number(q.get('offset'));
      const list =
        !stats.sources.length || q.get('q') === 'нет'
          ? []
          : photos.filter(
              (p) =>
                !p.recycled &&
                (scope !== 'album' || personalAlbums[0].ids.includes(p.id)) &&
                p.visibility === Number(scope.startsWith('private')) &&
                scope.endsWith('discarded') === (p.decision === 'discard') &&
                (!scope.endsWith('review') || (!p.decision && !p.favourite)) &&
                (scope !== 'favourites' || p.favourite) &&
                (scope !== 'videos' || p.kind === 'video'),
            );
      if (path === '/review/selection') return send({ items: list });
      return send({ albumTitle: personalAlbums[0]?.title, count: list.length, items: list.slice(start, start + Number(q.get('limit'))) });
    }
    if (path === '/review') {
      for (const item of body.items) {
        const photo = photos[item.id - 1];
        if (['hide', 'unhide'].includes(body.action)) photo.visibility = Number(body.action === 'hide');
        else if (body.action === 'recycle') photo.recycled = true;
        else photo.decision = body.action === 'restore' ? null : body.action;
      }
      return send({ changed: body.items.length });
    }
    if (/^\/photos\/\d+$/.test(path)) {
      const photo = photos[Number(path.split('/').pop()) - 1];
      if (method === 'PATCH') {
        if (state.delay) await new Promise((resolve) => setTimeout(resolve, 200));
        Object.assign(photo, body);
        if ('manual_private' in body) photo.visibility = Number(body.manual_private);
      }
      return send(photo);
    }
    if (path.endsWith('/video')) {
      const data = video();
      const start = Number(request.headers().range?.match(/bytes=(\d+)-/)?.[1] || 0);
      return route.fulfill({
        contentType: 'video/webm',
        status: 206,
        body: data.subarray(start),
        headers: {
          'accept-ranges': 'bytes',
          'content-range': 'bytes ' + start + '-' + (data.length - 1) + '/' + data.length,
        },
      });
    }
    if (path.startsWith('/faces/') || /\/(preview|thumb)$/.test(path))
      return route.fulfill({ contentType: 'image/svg+xml', body: svg });
    errors.push(method + ' ' + path);
    return route.fulfill({ status: 404 });
  });
  return state;
}
