<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Aperture,
  Archive,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderPlus,
  Grid2X2,
  HardDrive,
  Heart,
  Images,
  Layers,
  LayoutGrid,
  ListChecks,
  MapPin,
  Menu,
  Settings,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Star,
  Tag,
  X,
  Users,
  Check,
  Film,
} from 'lucide-vue-next';
import { categories, reviewReason, reviewLimit } from '../shared/library.js';
import AnalysisMenu from './AnalysisMenu.vue';
import { albumPage, filterAlbums } from './albums.js';
import MoreAlbums from './MoreAlbums.vue';
import AiSettings from './AiSettings.vue';
import NotificationMenu from './NotificationMenu.vue';
import PeopleGrid from './PeopleGrid.vue';
import Stories from './Stories.vue';
import ReviewReasons from './ReviewReasons.vue';
import { toggleReview } from './review-selection.js';
import ReviewBar from './ReviewBar.vue';
import Folders from './Folders.vue';
import PhotoDetail from './PhotoDetail.vue';
import Modal from './Modal.vue';
import {
  api,
  count,
  fileCount,
  dateLabel,
  image,
  readRoute,
  reuseRows,
  score,
  duration,
} from './library.js';

const nav = [
  {
    title: 'Библиотека',
    items: [
      { id: 'all', label: 'Все снимки', icon: Images, count: 'public' },
      { id: 'videos', label: 'Видео', icon: Film },
      { id: 'favourites', label: 'Избранное', icon: Heart, count: 'favourites' },
      { id: 'review', label: 'На разбор', icon: ListChecks, count: 'review' },
      { id: 'private', label: 'Приватное', icon: Shield },
    ],
  },
  {
    title: 'Коллекции',
    items: [
      { id: 'categories', label: 'Темы', icon: Tag },
      { id: 'events', label: 'События', icon: CalendarDays },
      { id: 'people', label: 'Люди', icon: Users },
      { id: 'places', label: 'Места', icon: MapPin },
      { id: 'series-list', label: 'Серии', icon: Layers },
    ],
  },
];
const collectionTypes = {
  categories: 'category',
  events: 'story',
  people: 'person',
  places: 'place',
  'series-list': 'series',
};
const back = {
  person: ['people', 'Люди'],
  'private-discarded': ['private', 'Приватное'],
  category: ['categories', 'Темы'],
  event: ['events', 'События'],
  story: ['events', 'События'],
  'private-review': ['private', 'Приватное'],
  place: ['places', 'Места'],
  series: ['series-list', 'Серии'],
  discarded: ['review', 'На разбор'],
  pending: ['all', 'Все снимки'],
};
const descriptions = {
  categories: 'Совместные селфи входят в «Пары и группы».',
  review: 'Временные снимки, случайные кадры, технические дефекты и дубли.',
  'private-review': 'Предложения по приватным снимкам видны только здесь.',
  discarded: 'Файлы, которые вы отложили на удаление. Оригиналы остаются в папках.',
  private: 'Снимки, скрытые из общей ленты и коллекций.',
  pending: 'Эти файлы ещё ждут проверки приватности.',
  places: 'Страны и города по координатам из снимков.',
  'series-list':
    'Один сюжет с разных ракурсов. В длинных сериях отмечено до четырёх удачных вариантов.',
  people: 'Подпишите портрет, чтобы искать снимки по имени.',
};

const route = ref(readRoute());
const storyFilter = ref('all');
let restorePoint;
const stats = ref({ sources: [] });
const photos = ref([]);
const albums = ref([]);
const total = ref(0);
const pageSize = 72;
const sentinel = ref(null);
const appending = ref(false);
const appendFailed = ref(false);
let pageRequest;
const sortOrder = ref('new');
const query = ref('');
const year = ref('');
const best = ref(false);
const reason = ref('');
const selection = ref([]);
const hiddenPeople = ref(false);
const mergeFrom = ref(null);
const privateViews = ['private', 'private-review', 'private-discarded'];
const grid = ref(localStorage.getItem('fototeka-grid') || 'normal');
const exposed = ref('');
const error = ref('');
const notice = ref('');
const undoSeries = ref(null);
const loading = ref(true);
const folderDialog = ref(null);
const promptDraft = ref(null);
const albumQuery = ref('');
const albumLimit = ref(albumPage);
const foundAlbums = computed(() =>
  filterAlbums(albums.value, albumQuery.value, view.value, dateLabel),
);
const searchValue = computed({
  get: () => (collection.value ? albumQuery.value : query.value),
  set: (value) => {
    if (!collection.value) query.value = value;
    else {
      albumQuery.value = value;
      albumLimit.value = albumPage;
      window.scrollTo(0, 0);
    }
  },
});
const searchHint = computed(
  () =>
    ({
      categories: 'Найти тему',
      people: 'Поиск по имени',
      events: 'Событие, место или год',
      places: 'Страна или город',
      'series-list': 'Город или дата',
    })[view.value] || 'Поиск по фото…',
);
function promptSaved({ prompt, pending }) {
  notify(
    !prompt
      ? 'Личный промпт отключён'
      : pending && !stats.value.paused
        ? 'Промпт сохранён. Обновляем рекомендации'
        : 'Личный промпт сохранён',
  );
  void refresh();
}
const queue = ref();
const search = ref();
const modelName = computed(
  () =>
    ({
      'qwen3.5:9b': 'Qwen 3.5 9B',
      'qwen3-vl:8b-instruct': 'Qwen3-VL 8B',
      'qwen3-vl:4b-instruct': 'Qwen3-VL 4B',
    })[stats.value.selectedModel] || 'Локальная модель',
);
const errors = ref(null);
const detail = ref(null);
const sidebarOpen = ref(false);
const rename = ref(false);
const titleInput = ref('');
let stream,
  refreshTimer,
  queryTimer,
  toastTimer,
  backgroundRefresh,
  refreshSerial = 0;

const view = computed(() => route.value.view);
const collection = computed(() => collectionTypes[view.value]);
const privateView = computed(() => privateViews.includes(view.value));
const batchView = computed(
  () => reviewing.value || view.value.endsWith('discarded') || view.value === 'series',
);
const reviewing = computed(() => ['review', 'private-review'].includes(view.value));
const revealScope = computed(() => (privateView.value ? 'private' : view.value));
const requiredReveal = computed(
  () => ['private', 'pending'].includes(revealScope.value) && exposed.value !== revealScope.value,
);
const title = computed(
  () =>
    route.value.title ||
    nav.flatMap((group) => group.items).find(({ id }) => id === view.value)?.label ||
    {
      settings: 'Настройки ИИ',
      person: 'Фото с этим человеком',
      pending: 'На проверке',
      discarded: 'Отложенные',
      'private-discarded': 'Приватное · отложенные',
      'private-review': 'Приватное · на разбор',
    }[view.value] ||
    'Все снимки',
);
const activeNav = computed(() => back[view.value]?.[0] || view.value);
const titleNote = computed(() => descriptions[view.value] || '');
const detailIndex = computed(() => photos.value.findIndex(({ id }) => id === detail.value?.id));
watch(detailIndex, (i) => {
  if (i >= 0 && i >= photos.value.length - 4 && photos.value.length < total.value) void more();
});
const activeDetails = computed(
  () => detail.value && (photos.value.find(({ id }) => id === detail.value.id) || detail.value),
);
const blocks = computed(() => {
  if (
    ['score', 'low', 'size'].includes(sortOrder.value) ||
    reviewing.value ||
    ['series', 'discarded'].includes(view.value)
  ) {
    return [{ day: '', items: photos.value }];
  }
  const length = ['story', 'event'].includes(view.value) ? 10 : 7;
  const days = Map.groupBy(photos.value, (photo) => photo.taken?.slice(0, length) ?? '');
  return [...days].map(([day, items]) => ({ day, items }));
});
const placeGroups = computed(() => [...Map.groupBy(foundAlbums.value, (album) => album.key)]);
const collectionIcon = computed(
  () => nav[1].items.find((item) => item.id === view.value)?.icon || Images,
);
const sourceLabel = computed(() =>
  stats.value.sources.length
    ? fileCount(stats.value.sources.length, true) + ' · ' + fileCount(stats.value.total)
    : 'Подключите папку',
);

function notify(message, excludedId = null) {
  undoSeries.value = excludedId;
  notice.value = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    notice.value = '';
  }, 4400);
}

function go(next, key, name, city) {
  const hash = new URLSearchParams({ view: next });
  if (key != null) hash.set('key', key);
  if (name) hash.set('title', name);
  if (city) hash.set('city', city);
  sidebarOpen.value = false;
  queue.value?.close();
  if (location.hash.slice(1) === String(hash)) return;
  if (history.state?.parent === next && back[view.value]?.[0] === next) {
    history.back();
    return;
  }
  const parent = collection.value === next ? view.value : null;
  if (view.value !== 'settings' && !privateView.value && view.value !== 'pending') {
    const anchor = document.activeElement.closest('[data-album]');
    const point = {
      y: window.scrollY,
      loaded: photos.value.length,
      query: query.value,
      sort: sortOrder.value,
      best: best.value,
      reason: reason.value,
      year: year.value,
      anchor: anchor?.dataset.album,
      top: anchor?.getBoundingClientRect().top,
      filter: storyFilter.value,
      albumQuery: albumQuery.value,
      limit: albumLimit.value,
      hidden: hiddenPeople.value,
    };
    history.replaceState({ ...history.state, point }, '');
  }
  if (
    next === view.value &&
    key != null &&
    String(key) === route.value.key &&
    (city || '') === route.value.city
  )
    history.replaceState(history.state, '', '#' + hash);
  else history.pushState({ parent }, '', '#' + hash);
  navigation();
}

function navigation() {
  const next = readRoute();
  if (next.view !== 'people') {
    hiddenPeople.value = false;
    mergeFrom.value = null;
  }
  restorePoint = history.state?.point;
  notice.value = '';
  folderDialog.value = errors.value = null;
  rename.value = sidebarOpen.value = false;
  queue.value?.close();
  albumQuery.value = restorePoint?.albumQuery || '';
  albumLimit.value = restorePoint?.limit || albumPage;
  if (next.view === 'people') hiddenPeople.value = Boolean(restorePoint?.hidden);
  storyFilter.value = restorePoint?.filter || 'all';
  if (route.value.view !== next.view && !(privateView.value && privateViews.includes(next.view)))
    exposed.value = '';
  detail.value = null;
  photos.value = [];
  albums.value = [];
  query.value = restorePoint?.query || '';
  sortOrder.value = restorePoint?.sort || 'new';
  year.value = restorePoint?.year || '';
  best.value = !!restorePoint?.best;
  reason.value = restorePoint?.reason || '';
  selection.value = [];
  loading.value = true;
  total.value = 0;
  route.value = next;
  window.scrollTo(0, 0);
}

async function restorePosition() {
  const point = restorePoint;
  if (!point) return;
  await nextTick();
  if (restorePoint !== point) return;
  restorePoint = null;
  const card =
    point.anchor && document.querySelector('[data-album="' + CSS.escape(point.anchor) + '"]');
  const y = card ? window.scrollY + card.getBoundingClientRect().top - point.top : point.y;
  window.scrollTo(0, y);
  if (card) card.focus({ preventScroll: true });
}

function filters() {
  return {
    year: year.value,
    reason: reason.value,
    best: best.value ? '1' : '0',
    kind: view.value === 'videos' ? 'video' : '',
  };
}
let selectionAnchor;
function setSelection(ids) {
  selectionAnchor = null;
  selection.value = ids;
}
function toggleSelected(id, event) {
  const next = toggleReview(
    photos.value,
    selection.value,
    id,
    event.shiftKey ? selectionAnchor : null,
    view.value === 'series',
  );
  if (!next) return notify('За один раз можно выбрать до ' + reviewLimit + ' файлов');
  selection.value = next;
  selectionAnchor = next.includes(id) ? id : null;
}
const photoQuery = computed(() =>
  new URLSearchParams({
    ...filters(),
    scope: view.value,
    key: route.value.key,
    city: route.value.city,
    q: query.value,
    sort: sortOrder.value,
  }).toString(),
);
async function refresh({ background = false } = {}) {
  const serial = ++refreshSerial;
  const limit = Math.min(720, Math.max(pageSize, photos.value.length, restorePoint?.loaded || 0));
  const params = photoQuery.value + '&limit=' + limit;
  try {
    const [, result] = await Promise.all([
      api('/status').then((status) => {
        if (serial === refreshSerial) stats.value = status;
      }),
      requiredReveal.value || view.value === 'settings'
        ? null
        : collection.value
          ? api('/collections/' + collection.value + (hiddenPeople.value ? '?hidden=1' : ''))
          : api('/photos?' + params),
    ]);
    if (serial !== refreshSerial) return;
    if (Array.isArray(result)) {
      albums.value = reuseRows(albums.value, result, (row) => JSON.stringify([row.key, row.city]));
      void restorePosition();
    } else if (result) {
      let items = result.items;
      const wanted = Math.min(result.count, restorePoint?.loaded || 0);
      while (items.length && items.length < wanted) {
        const page = await api('/photos?' + photoQuery.value + '&limit=720&offset=' + items.length);
        if (serial !== refreshSerial) return;
        if (!page.items.length) break;
        items = items.concat(page.items);
      }
      if (photos.value.length > limit && result.count > limit && !restorePoint) {
        const refreshed = new Set(result.items.map(({ id }) => id));
        items = items.concat(photos.value.slice(limit).filter(({ id }) => !refreshed.has(id)));
      }
      photos.value = reuseRows(photos.value, items, (row) => row.id);
      if (selection.value.length)
        selection.value = selection.value.filter((id) =>
          items.some((p) => p.id === id && !p.favourite),
        );
      if (detail.value && !photos.value.some((row) => row.id === detail.value.id))
        detail.value = null;
      total.value = result.count;
      void restorePosition();
    } else {
      if (photos.value.length) photos.value = [];
      total.value = 0;
    }
    error.value = '';
  } catch (failure) {
    if (serial === refreshSerial && (!background || loading.value)) error.value = failure.message;
  } finally {
    if (serial === refreshSerial) loading.value = false;
  }
}

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(async () => {
    refreshTimer = null;
    if (backgroundRefresh) {
      scheduleRefresh();
      return;
    }
    backgroundRefresh = true;
    try {
      await refresh({ background: true });
    } finally {
      backgroundRefresh = false;
    }
  }, 2000);
}

watch(
  [photoQuery, exposed],
  () => {
    setSelection([]);
    pageRequest?.abort();
    pageRequest = null;
    appending.value = false;
    appendFailed.value = false;
    total.value = 0;
    refreshSerial++;
  },
  { flush: 'sync' },
);
// Collapse navigation and filter resets into one request. Debounce typing only.
watch([route, exposed, hiddenPeople, sortOrder, year, reason, best, query], (next, old) => {
  clearTimeout(queryTimer);
  const navigating = next[0] !== old[0];
  if (!navigating) restorePoint = null;
  photos.value = [];
  loading.value = true;
  window.scrollTo(0, 0);
  if (next.slice(0, -1).every((value, i) => value === old[i]))
    queryTimer = setTimeout(refresh, 220);
  else void refresh();
});
watch(grid, (size) => localStorage.setItem('fototeka-grid', size));

// Reobserve after appending: on a wide screen the next boundary may still be visible.
watch(
  [sentinel, appending, appendFailed, loading],
  ([element, busy, failed, initial], _, cleanup) => {
    if (!element || busy || failed || initial) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && entry.target === sentinel.value && !appendFailed.value)
          void more();
      },
      { rootMargin: '0px 0px 900px' },
    );
    observer.observe(element);
    cleanup(() => observer.disconnect());
  },
  { flush: 'post' },
);

async function more() {
  const offset = photos.value.length;
  if (pageRequest || requiredReveal.value || !offset || offset >= total.value) return;
  const request = new AbortController();
  pageRequest = request;
  appending.value = true;
  appendFailed.value = false;
  try {
    const next = await api(
      '/photos?' + photoQuery.value + '&limit=' + pageSize + '&offset=' + offset,
      { signal: request.signal },
    );
    if (request.signal.aborted || photos.value.length !== offset) return;
    const known = new Set(photos.value.map(({ id }) => id));
    const incoming = next.items.filter(({ id }) => !known.has(id));
    photos.value.push(...incoming);
    total.value = next.count;
    if (!incoming.length && next.count > offset) appendFailed.value = true;
  } catch (failure) {
    if (request.signal.aborted) return;
    appendFailed.value = true;
    notify(failure.message);
  } finally {
    if (pageRequest === request) {
      pageRequest = null;
      appending.value = false;
    }
  }
}

async function control(action) {
  try {
    await api('/control', { method: 'POST', body: { action } });
    if (action === 'scan') notify('Проверка папок запланирована');
    if (action === 'retry') {
      errors.value = null;
      notify('Файлы возвращены в очередь');
    }
    await refresh();
  } catch (failure) {
    notify(failure.message);
  }
}

function openModels() {
  go('settings');
}
function clearFilters() {
  searchValue.value = '';
  reason.value = '';
  year.value = '';
  best.value = false;
}
function conceal() {
  detail.value = null;
  setSelection([]);
  photos.value = [];
  exposed.value = '';
  query.value = '';
  window.scrollTo(0, 0);
}

async function openErrors() {
  queue.value?.close();
  try {
    errors.value = await api('/errors');
  } catch (failure) {
    notify(failure.message);
  }
}

function markRead(ids) {
  for (const item of stats.value.notifications ?? []) if (ids.includes(item.id)) item.read = true;
}

async function restoreSeries() {
  const id = undoSeries.value;
  undoSeries.value = null;
  try {
    await api('/photos/' + id, { method: 'PATCH', body: { series_excluded: false } });
    notify('Автоматическая группировка включена');
  } catch (e) {
    notify(e.message);
  }
}

function completeReview(message, removed) {
  setSelection([]);
  const ids = new Set(removed);
  if (ids.size) photos.value = photos.value.filter((photo) => !ids.has(photo.id));
  notify(message);
  void refresh();
}

function updatePhoto(photo, previousVisibility) {
  const current = detail.value?.id === photo.id;
  const index = photos.value.findIndex((item) => item.id === photo.id);
  if (view.value === 'series' && photo.series_excluded) {
    if (current) detail.value = null;
    if (index >= 0) photos.value.splice(index, 1);
    notify('Снимок убран из серии и остался в библиотеке', photo.id);
    void refresh();
    return;
  }
  if (
    photo.visibility !== previousVisibility ||
    (photo.decision === 'discard') !== view.value.endsWith('discarded') ||
    (view.value === 'favourites' && !photo.favourite) ||
    (reviewing.value && (photo.decision !== null || photo.favourite))
  ) {
    if (index >= 0) photos.value.splice(index, 1);
    if (current && reviewing.value && photo.visibility === previousVisibility && index >= 0) {
      detail.value = photos.value[index] ?? photos.value[index - 1] ?? null;
    } else if (current) detail.value = null;
    notify(
      photo.visibility !== previousVisibility
        ? photo.visibility === 1
          ? 'Перемещено в «Приватное»'
          : 'Перемещено в общую ленту'
        : photo.decision === 'discard'
          ? 'Снимок отложен на удаление'
          : 'Решение сохранено',
    );
  } else {
    if (current) detail.value = photo;
    if (index >= 0) photos.value[index] = photo;
  }
  void refresh();
}

async function personEdit(body) {
  try {
    await api('/people/' + route.value.key, { method: 'PATCH', body });
    detail.value = null;
    rename.value = false;
    if (body.name) go('person', route.value.key, body.name);
    else if (body.hidden) go('people');
    else await refresh();
  } catch (e) {
    rename.value = false;
    notify(e.message);
  }
}
function editPerson() {
  titleInput.value = route.value.title || '';
  rename.value = true;
}
function startMerge() {
  mergeFrom.value = Number(route.value.key);
  rename.value = false;
  go('people');
}
function showHidden(value) {
  albumQuery.value = '';
  albumLimit.value = albumPage;
  hiddenPeople.value = value;
  albums.value = [];
  loading.value = true;
  window.scrollTo(0, 0);
}
async function nameEvent() {
  if (view.value === 'person') return personEdit({ name: titleInput.value.trim() });
  try {
    const endpoint = view.value === 'story' ? '/stories/' : '/events/';
    const { title: name } = await api(endpoint + route.value.key, {
      method: 'PATCH',
      body: { title: titleInput.value },
    });
    go(view.value, route.value.key, name);
    rename.value = false;
  } catch (failure) {
    notify(failure.message);
  }
}

function keyboard(event) {
  if (event.defaultPrevented) return;
  if (event.key === 'Escape' && sidebarOpen.value) {
    sidebarOpen.value = false;
    return;
  }
  if (
    event.key === 'Escape' &&
    selection.value.length &&
    !detail.value &&
    !document.querySelector('dialog[open]') &&
    !event.target.closest('input, textarea, select')
  ) {
    setSelection([]);
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (search.value && (event.metaKey || event.ctrlKey) && event.code === 'KeyK') {
    event.preventDefault();
    search.value?.focus();
  }
}

const compactScreen = matchMedia('(max-width:760px)');
function closeSidebar() {
  sidebarOpen.value = false;
}
onMounted(() => {
  compactScreen.addEventListener('change', closeSidebar);
  history.scrollRestoration = 'manual';
  window.addEventListener('hashchange', navigation);
  window.addEventListener('keydown', keyboard);
  stream = new EventSource('/api/events');
  stream.onmessage = scheduleRefresh;
  void refresh();
});
onBeforeUnmount(() => {
  pageRequest?.abort();
  compactScreen.removeEventListener('change', closeSidebar);
  window.removeEventListener('hashchange', navigation);
  window.removeEventListener('keydown', keyboard);
  stream?.close();
  clearTimeout(refreshTimer);
  clearTimeout(queryTimer);
  clearTimeout(toastTimer);
});
</script>

<template>
  <div class="app-layout">
    <button
      v-if="sidebarOpen"
      class="mobile-overlay"
      aria-label="Закрыть меню"
      @click="sidebarOpen = false"
    ></button>
    <aside class="sidebar" :class="{ 'sidebar-open': sidebarOpen }">
      <button class="brand" aria-label="AI Photo Manager, все снимки" @click="go('all')">
        <span class="brand-mark"><Aperture :size="24" :stroke-width="1.8" /></span>
        <span><strong>AI Photo Manager</strong><small>Личный фотоархив</small></span>
      </button>
      <nav aria-label="Разделы">
        <div v-for="group in nav" :key="group.title" class="nav-group">
          <h2>{{ group.title }}</h2>
          <button
            v-for="item in group.items"
            :key="item.id"
            class="nav-item"
            :class="{ 'nav-active': activeNav === item.id }"
            :aria-current="activeNav === item.id ? 'page' : undefined"
            @click="go(item.id)"
          >
            <component :is="item.icon" :size="18" :stroke-width="1.75" /><span>{{
              item.label
            }}</span>
            <small v-if="item.count && stats[item.count]">{{ count(stats[item.count]) }}</small>
          </button>
        </div>
      </nav>
      <div class="sidebar-footer">
        <button
          class="source-button"
          @click="
            sidebarOpen = false;
            folderDialog = 'manage';
          "
        >
          <span class="source-icon"><HardDrive :size="17" /></span>
          <span
            ><strong>Папки библиотеки</strong><small>{{ sourceLabel }}</small></span
          >
          <ChevronRight :size="15" />
        </button>
        <button
          class="nav-item ai-settings"
          :class="{ 'nav-active': view === 'settings' }"
          :aria-current="view === 'settings' ? 'page' : undefined"
          @click="openModels"
        >
          <Settings :size="18" :stroke-width="1.75" />
          <span
            >Настройки ИИ<small
              >{{ stats.embedded ? 'Встроенная' : 'Ollama' }} · {{ modelName }}</small
            ></span
          >
        </button>
      </div>
    </aside>

    <div class="workspace" :inert="sidebarOpen">
      <header class="topbar">
        <button
          class="icon-button mobile-menu"
          aria-label="Открыть меню"
          @click="sidebarOpen = true"
          :aria-expanded="sidebarOpen"
        >
          <Menu :size="22" />
        </button>
        <div class="search-box" v-if="view !== 'settings' && !requiredReveal">
          <Search :size="17" />
          <input
            ref="search"
            v-model="searchValue"
            type="search"
            :placeholder="searchHint"
            :aria-label="collection ? searchHint : 'Поиск по фото'"
          />
          <button
            v-if="searchValue"
            class="clear-search"
            aria-label="Очистить поиск"
            @click="searchValue = ''"
          >
            <X :size="15" />
          </button>
          <kbd v-else>Ctrl K</kbd>
        </div>
        <div v-else class="header-location">
          <span>{{ view === 'settings' ? 'Настройки' : 'Библиотека' }}</span>
        </div>
        <div class="top-actions">
          <NotificationMenu
            :items="stats.notifications"
            @model="openModels"
            @folders="folderDialog = 'manage'"
            @errors="openErrors"
            @error="notify"
            @read="markRead"
          />
          <AnalysisMenu
            ref="queue"
            :stats="stats"
            @control="control"
            @review="go('review')"
            @errors="openErrors"
            @model="openModels"
          />
          <button
            v-if="exposed && !requiredReveal"
            class="subtle-button top-add"
            aria-label="Скрыть снимки"
            title="Скрыть снимки"
            @click="conceal"
          >
            <Shield :size="17" /><span>Скрыть</span>
          </button>
          <button
            v-else
            class="primary-button top-add"
            aria-label="Добавить папку"
            @click="folderDialog = 'add'"
          >
            <Plus :size="19" /><span>Добавить папку</span>
          </button>
        </div>
      </header>

      <main class="content" id="content">
        <button v-if="back[view]" class="back-button" @click="go(back[view][0])">
          <ChevronLeft :size="16" /> {{ back[view][1] }}
        </button>
        <div class="page-heading">
          <div>
            <h1>{{ title }}</h1>
            <p v-if="titleNote">{{ titleNote }}</p>
            <p v-else-if="view === 'all' && stats.pending">
              <button class="text-button" @click="go('pending')">
                На проверке ({{ count(stats.pending) }})
              </button>
            </p>
          </div>
          <button v-if="view === 'person'" class="subtle-button" @click="editPerson">
            Изменить
          </button>
          <button
            v-if="view === 'event' || view === 'story'"
            class="subtle-button"
            @click="
              titleInput = title;
              rename = true;
            "
          >
            Переименовать
          </button>
        </div>

        <p v-if="error" class="error-box" role="alert">
          {{ error }} <button class="text-button" @click="refresh">Повторить</button>
        </p>

        <div
          v-if="
            ['all', 'person', 'videos', 'story', 'place', 'category', 'favourites'].includes(view)
          "
          class="timeline-tools"
        >
          <div v-if="view !== 'videos'" class="switch-filter">
            <button :aria-pressed="!best" @click="best = false">Все кадры</button>
            <button :aria-pressed="best" @click="best = true"><Star :size="14" /> Лучшие</button>
          </div>
          <select v-if="view !== 'story'" v-model="year" class="sort-order" aria-label="Год съёмки">
            <option value="">Все годы</option>
            <option v-for="y in stats.years" :key="y">{{ y }}</option>
          </select>
          <small v-if="best">По одному кадру из серии, без временных снимков и дублей</small>
        </div>
        <div v-if="view === 'review' || view === 'discarded'" class="review-tabs">
          <button
            :aria-pressed="view === 'review'"
            :class="{ active: view === 'review' }"
            @click="go('review')"
          >
            Предложения
          </button>
          <button
            :aria-pressed="view === 'discarded'"
            :class="{ active: view === 'discarded' }"
            @click="go('discarded')"
          >
            Отложенные
          </button>
          <button v-if="stats.privateReview" @click="go('private-review')">
            <Shield :size="14" /> Приватное
          </button>
        </div>
        <div v-if="privateView && !requiredReveal" class="review-tabs">
          <button :class="{ active: view === 'private' }" @click="go('private')">
            Все приватные
          </button>
          <button :class="{ active: reviewing }" @click="go('private-review')">
            На разбор · {{ count(stats.privateReview) }}
          </button>
          <button
            :class="{ active: view === 'private-discarded' }"
            @click="go('private-discarded')"
          >
            Отложенные
          </button>
        </div>
        <ReviewReasons
          v-if="view === 'review'"
          :reason="reason"
          :stats="stats"
          @reason="reason = $event"
        />

        <AiSettings
          v-if="view === 'settings'"
          v-model:draft="promptDraft"
          :stats="stats"
          :model="modelName"
          @updated="refresh()"
          @saved="promptSaved"
        />
        <div v-else-if="requiredReveal" class="empty-panel">
          <span class="empty-icon"><Shield :size="30" :stroke-width="1.55" /></span>
          <h2>
            {{ privateView ? 'Приватные снимки скрыты' : 'Возможны приватные снимки' }}
          </h2>
          <p>
            {{
              privateView
                ? 'Откройте раздел, когда вам удобно просмотреть его содержимое.'
                : 'Модель ещё не успела проверить эти файлы.'
            }}
          </p>
          <button class="primary-button" @click="exposed = revealScope">
            {{ privateView ? 'Показать приватное' : 'Показать без проверки' }}
          </button>
        </div>

        <Stories
          v-else-if="view === 'events' && foundAlbums.length"
          v-model:filter="storyFilter"
          :albums="foundAlbums"
          :limit="albumLimit"
          @more="albumLimit += albumPage"
          @update:filter="albumLimit = albumPage"
          @open="go"
        />
        <PeopleGrid
          v-else-if="view === 'people'"
          :albums="albums"
          :visible="foundAlbums"
          :limit="albumLimit"
          @more="albumLimit += albumPage"
          @reset-search="searchValue = ''"
          :hidden="hiddenPeople"
          :initial="mergeFrom"
          :loading="loading"
          @clear="mergeFrom = null"
          @open="go"
          @hidden="showHidden"
          @saved="
            (message) => {
              notify(message);
              refresh();
            }
          "
        />
        <template v-else-if="collection && foundAlbums.length">
          <section
            v-if="view === 'places'"
            v-for="[country, cities] in placeGroups"
            :key="country"
            class="album-section"
          >
            <div class="section-heading">
              <h2><MapPin :size="19" /> {{ country }}</h2>
              <button
                class="text-button"
                :data-album="country"
                @click="go('place', country, country)"
              >
                Вся страна <ChevronRight :size="15" />
              </button>
            </div>
            <div class="album-grid">
              <button
                v-for="album in cities"
                :key="album.city || country"
                :data-album="JSON.stringify([album.key, album.city])"
                class="album-card"
                @click="
                  go(
                    'place',
                    album.key,
                    album.city || country + ' · регион без города',
                    album.city || 'unknown',
                  )
                "
              >
                <img :src="image({ id: album.cover })" alt="" loading="lazy" />
                <span class="album-label"
                  ><strong>{{ album.city || 'Регион без города' }}</strong
                  ><small>{{ fileCount(album.count) }}</small></span
                >
              </button>
            </div>
          </section>
          <div v-else class="album-grid">
            <button
              v-for="album in foundAlbums.slice(0, albumLimit)"
              :key="album.key"
              :data-album="album.key"
              class="album-card"
              @click="go(collection, album.key, album.title)"
            >
              <img :src="image({ id: album.cover })" alt="" loading="lazy" />
              <span v-if="album.score && view === 'series-list'" class="album-score"
                ><Star :size="13" />{{ score(album.score) }}</span
              >
              <span class="album-label"
                ><strong>{{
                  view === 'series-list' ? album.city || dateLabel(album.latest) : album.title
                }}</strong
                ><small
                  >{{ fileCount(album.count) }}
                  <template v-if="album.picks"> · Выбрано {{ album.picks }}</template>
                  <template v-if="album.latest && album.city"
                    >· {{ dateLabel(album.latest) }}</template
                  ></small
                ></span
              >
            </button>
          </div>
          <MoreAlbums
            v-if="view !== 'places' && albumLimit < foundAlbums.length"
            :key="albumLimit"
            @more="albumLimit += albumPage"
          />
        </template>

        <template v-else-if="!collection && photos.length">
          <div class="gallery-toolbar" :class="{ 'review-toolbar': batchView }">
            <span v-if="!selection.length"
              >{{ query ? 'Найдено · ' : '' }}{{ fileCount(total) }}</span
            >
            <ReviewBar
              v-if="batchView"
              :key="photoQuery"
              :view="view"
              :total="total"
              :selection="selection"
              :photos="photos"
              @selection="setSelection"
              @notice="notify"
              @complete="completeReview"
            />
            <div v-if="!selection.length" class="view-controls">
              <select
                v-if="view !== 'series'"
                v-model="sortOrder"
                class="sort-order"
                aria-label="Сортировка"
              >
                <option value="new">Сначала новые</option>
                <option value="old">Сначала старые</option>
                <option value="score">По оценке</option>
                <option value="low">Низкие оценки</option>
                <option value="size">Самые большие</option>
              </select>
              <div class="grid-switch" aria-label="Размер карточек">
                <button
                  :class="{ chosen: grid === 'normal' }"
                  aria-label="Крупная сетка"
                  :aria-pressed="grid === 'normal'"
                  @click="grid = 'normal'"
                >
                  <Grid2X2 :size="16" />
                </button>
                <button
                  :class="{ chosen: grid === 'compact' }"
                  aria-label="Компактная сетка"
                  :aria-pressed="grid === 'compact'"
                  @click="grid = 'compact'"
                >
                  <LayoutGrid :size="17" />
                </button>
              </div>
            </div>
          </div>
          <section v-for="block in blocks" :key="block.day" class="photo-day">
            <div v-if="block.day" class="section-heading">
              <h2>{{ dateLabel(block.day) }}</h2>
            </div>
            <div class="photo-grid" :class="{ compact: grid === 'compact' }">
              <div
                v-for="photo in block.items"
                :key="photo.id"
                class="tile"
                :data-review-id="batchView ? photo.id : null"
                :class="{ selected: selection.includes(photo.id) }"
              >
                <button
                  class="photo-card"
                  :aria-label="photo.label || photo.name"
                  @click="
                    batchView && $event.shiftKey
                      ? toggleSelected(photo.id, $event)
                      : (detail = photo)
                  "
                >
                  <img :src="image(photo)" alt="" loading="lazy" />
                  <span v-if="view === 'series' && photo.series_pick" class="best-label"
                    ><Star :size="13" />{{
                      photo.series_pick === 1 ? 'Лучший в серии' : 'Другой ракурс'
                    }}</span
                  >
                  <span v-if="photo.kind === 'video'" class="video-label"
                    ><Play :size="14" />{{ duration(photo.duration) }}</span
                  >
                  <span
                    v-if="photo.score"
                    class="photo-score"
                    :class="{ 'low-score': photo.score <= 5 }"
                    ><Star :size="12" />{{ score(photo.score) }}</span
                  >
                  <span v-if="photo.favourite" class="photo-heart"
                    ><Heart :size="16" fill="currentColor"
                  /></span>
                  <span v-if="reviewing" class="review-caption"
                    ><span>{{ reviewReason(photo) }}</span></span
                  >
                  <span v-else class="photo-caption"
                    ><strong>{{ photo.name }}</strong
                    ><small>{{
                      categories[photo.category] || (photo.kind === 'video' ? 'Видео' : '')
                    }}</small></span
                  >
                </button>
                <button
                  v-if="batchView && !photo.favourite"
                  class="tile-check"
                  :aria-label="'Выбрать ' + photo.name"
                  :aria-pressed="selection.includes(photo.id)"
                  title="Выбрать кадр · Shift для диапазона"
                  @click="toggleSelected(photo.id, $event)"
                >
                  <Check :size="15" />
                </button>
              </div>
            </div>
          </section>
          <div v-if="photos.length < total" ref="sentinel" class="load-more">
            <button v-if="appendFailed" class="subtle-button" @click="more">
              Повторить загрузку
            </button>
            <span v-else role="status">{{ appending ? 'Загрузка…' : '' }}</span>
          </div>
        </template>

        <div v-else-if="!loading && !error" class="empty-panel">
          <span class="empty-icon"
            ><component
              :is="
                collection
                  ? collectionIcon
                  : !stats.sources.length
                    ? Folder
                    : view === 'discarded'
                      ? Archive
                      : Images
              "
              :size="31"
              :stroke-width="1.5"
          /></span>
          <h2>
            {{
              searchValue || year || best || reason
                ? 'Ничего не нашлось'
                : !stats.sources.length
                  ? 'Добавьте папку с фотографиями'
                  : collection
                    ? 'Коллекция пока пуста'
                    : view === 'all'
                      ? 'Здесь появятся снимки'
                      : 'Здесь пока пусто'
            }}
          </h2>
          <button
            v-if="searchValue || year || best || reason"
            class="subtle-button"
            @click="clearFilters"
          >
            Сбросить фильтры
          </button>
          <p v-else-if="view === 'favourites' && stats.sources.length">
            Откройте снимок и нажмите «В избранное».
          </p>
          <p v-else-if="view === 'review' && stats.sources.length">
            Сейчас нет снимков, требующих решения.
          </p>
          <p v-else-if="!stats.sources.length">
            Выберите папку на компьютере. AI Photo Manager соберёт библиотеку и запустит анализ.
          </p>
          <p v-else-if="collection || view === 'all'">
            {{
              stats.total
                ? 'Результаты будут появляться по мере обработки.'
                : 'Проверьте подключённые папки.'
            }}
          </p>
          <div v-if="!stats.sources.length" class="empty-actions">
            <button class="primary-button" @click="folderDialog = 'add'">
              <FolderPlus :size="18" /> Выбрать папку
            </button>
            <button
              v-if="stats.sample"
              class="subtle-button"
              @click="
                api('/sources', { method: 'POST', body: { sample: true } })
                  .then(refresh)
                  .catch((failure) => notify(failure.message))
              "
            >
              Подключить photos
            </button>
          </div>
        </div>
        <div v-else-if="loading" class="initial-loading" aria-live="polite">
          <RefreshCw :size="17" /> Загружаем библиотеку…
        </div>
      </main>
    </div>
  </div>

  <Folders
    v-if="folderDialog"
    :sources="stats.sources"
    :sample="stats.sample"
    :initial="folderDialog === 'add'"
    @close="folderDialog = null"
    @change="
      photos = [];
      refresh();
    "
  />
  <PhotoDetail
    v-if="activeDetails"
    :photo="activeDetails"
    :previous="detailIndex > 0"
    :next="detailIndex >= 0 && detailIndex < photos.length - 1"
    :series="view === 'series'"
    :person="view === 'person'"
    :review="reviewing"
    @exclude="personEdit({ exclude: $event })"
    @close="detail = null"
    @move="(offset) => (detail = photos[detailIndex + offset])"
    @updated="updatePhoto"
    @browse="go"
  />
  <Modal v-if="errors" title="Файлы с ошибками" @close="errors = null">
    <div class="modal-body">
      <p v-if="!errors.length" class="modal-note">Сейчас ошибок нет.</p>
      <p v-else-if="errors.length < stats.errors" class="modal-note">
        Показаны последние {{ errors.length }} из {{ count(stats.errors) }}. Повторная обработка
        затронет все файлы с ошибками.
      </p>
      <ul class="errors-list">
        <li v-for="(item, i) in errors" :key="i">
          <strong>{{ item.name }}</strong><small>{{ item.error }}</small>
        </li>
      </ul>
    </div>
    <footer v-if="errors.length" class="modal-footer">
      <button class="primary-button" @click="control('retry')">
        <RefreshCw :size="16" /> Повторить обработку
      </button>
    </footer>
  </Modal>
  <Modal
    v-if="rename"
    :title="view === 'person' ? 'Портрет' : 'Название события'"
    @close="rename = false"
  >
    <form @submit.prevent="nameEvent">
      <div class="modal-body">
        <input
          v-model="titleInput"
          class="full-input"
          aria-label="Название"
          :maxlength="view === 'person' ? 60 : 90"
          :placeholder="view === 'person' ? 'Как зовут человека?' : ''"
          autofocus
        />
        <template v-if="view === 'person'">
          <button type="button" class="text-button" @click="startMerge">
            Объединить с другими портретами
          </button>
          <button type="button" class="text-button" @click="personEdit({ hidden: true })">
            Скрыть из списка людей
          </button>
        </template>
      </div>
      <footer class="modal-footer">
        <button class="primary-button" :disabled="!titleInput.trim()">Сохранить</button>
      </footer>
    </form>
  </Modal>
  <div v-if="notice" class="toast" role="status">
    {{ notice }}
    <button v-if="undoSeries" class="text-button" @click="restoreSeries">Отменить</button>
    <button class="clear-search" aria-label="Закрыть уведомление" @click="notice = ''">
      <X :size="17" />
    </button>
  </div>
</template>
