<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Aperture,
  Archive,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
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
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Star,
  Tag,
  X,
  Users,
  Check,
  Film,
} from 'lucide-vue-next';
import { categories, reviewReason } from '../shared/library.js';
import Stories from './Stories.vue';
import ReviewBar from './ReviewBar.vue';
import Folders from './Folders.vue';
import PhotoDetail from './PhotoDetail.vue';
import Modal from './Modal.vue';
import { api, count, dateLabel, image, readRoute, reuseRows, score, duration } from './library.js';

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
  favourites: 'Снимки, к которым хочется вернуться.',
  review: 'Временные снимки, случайные кадры, технические дефекты и дубли.',
  'private-review': 'Предложения по приватным снимкам видны только здесь.',
  discarded: 'Файлы, которые вы отложили на удаление. Оригиналы остаются в папках.',
  private: 'Снимки, скрытые из общей ленты и коллекций.',
  pending: 'Эти файлы ещё ждут проверки приватности.',
  categories: 'Снимки по тому, что на них происходит.',
  places: 'Страны и города по координатам из снимков.',
  'series-list':
    'Один сюжет с разных ракурсов. В длинных сериях отмечено до четырёх удачных вариантов.',
  people:
    'Лица, которые встречаются на нескольких снимках. Подпишите человека, чтобы искать его по имени.',
  videos: 'Описание и оценка по кадрам из разных частей ролика.',
};

const route = ref(readRoute());
const stats = ref({ sources: [] });
const photos = ref([]);
const albums = ref([]);
const total = ref(0);
const pageLimit = ref(72);
const sortOrder = ref('new');
const query = ref('');
const year = ref('');
const best = ref(false);
const reason = ref('');
const selection = ref([]);
const people = ref([]);
const mergeTo = ref('');
const privateViews = ['private', 'private-review', 'private-discarded'];
const grid = ref(localStorage.getItem('fototeka-grid') || 'normal');
const exposed = ref('');
const error = ref('');
const notice = ref('');
const loading = ref(true);
const folderDialog = ref(null);
const queue = ref();
const search = ref();
const models = ref(null);
const errors = ref(null);
const modelValue = ref('');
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
      pending: 'На проверке',
      discarded: 'Отложенные',
      'private-discarded': 'Приватное · отложенные',
      'private-review': 'Приватное · на разбор',
    }[view.value] ||
    'Все снимки',
);
const activeNav = computed(() => back[view.value]?.[0] || view.value);
const titleNote = computed(() => descriptions[view.value] || '');
const active = computed(
  () => stats.value.indexActive || (!stats.value.paused && stats.value.running),
);
const stateText = computed(() =>
  stats.value.paused
    ? 'Пауза'
    : stats.value.naming
      ? 'Названия событий'
      : stats.value.running
        ? 'Анализ медиа'
        : stats.value.indexActive
          ? 'Индексация'
          : stats.value.issue
            ? 'Очередь ожидает'
            : 'Задачи',
);
const remaining = computed(() => {
  const s = stats.value;
  if (!s.secondsPhoto || (s.videos > s.videosDone && !s.secondsVideo) || s.paused || !s.running)
    return '';
  const videos = s.videos - s.videosDone;
  const seconds = (s.total - s.analyzed - videos) * s.secondsPhoto + videos * (s.secondsVideo || 0);
  return seconds > 5400
    ? 'около ' + Math.round(seconds / 3600) + ' ч'
    : 'около ' + Math.max(1, Math.round(seconds / 60)) + ' мин';
});
const progress = computed(() =>
  stats.value.total
    ? Math.min(
        100,
        Math.round(
          (100 * (stats.value.analyzed + stats.value.errors + stats.value.offline)) /
            stats.value.total,
        ),
      )
    : 0,
);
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
const placeGroups = computed(() => [...Map.groupBy(albums.value, (album) => album.key)]);
const collectionIcon = computed(
  () => nav[1].items.find((item) => item.id === view.value)?.icon || Images,
);
const sourceLabel = computed(() =>
  stats.value.sources.length
    ? count(stats.value.sources.length) + ' пап. · ' + count(stats.value.total) + ' файлов'
    : 'Подключите папку',
);

function notify(message) {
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
  if (queue.value) queue.value.open = false;
  if (location.hash.slice(1) !== String(hash)) location.hash = String(hash);
}

function navigation() {
  const next = readRoute();
  if (route.value.view !== next.view && !(privateView.value && privateViews.includes(next.view)))
    exposed.value = '';
  detail.value = null;
  photos.value = [];
  albums.value = [];
  query.value = '';
  year.value = '';
  best.value = false;
  reason.value = '';
  selection.value = [];
  pageLimit.value = 72;
  route.value = next;
  window.scrollTo(0, 0);
}

function filters() {
  return {
    year: year.value,
    reason: reason.value,
    best: best.value ? '1' : '0',
    kind: view.value === 'videos' ? 'video' : '',
  };
}
function toggleSelected(id) {
  if (selection.value.includes(id)) selection.value = selection.value.filter((x) => x !== id);
  else if (selection.value.length < 72) selection.value = [...selection.value, id];
  else notify('За один раз можно выбрать до 72 файлов');
}
async function refresh({ background = false } = {}) {
  const serial = ++refreshSerial;
  const params = new URLSearchParams({
    ...filters(),
    scope: view.value,
    key: route.value.key,
    city: route.value.city,
    q: query.value,
    sort: sortOrder.value,
    limit: pageLimit.value,
  });
  try {
    const [, result] = await Promise.all([
      api('/status').then((status) => {
        if (serial === refreshSerial) stats.value = status;
      }),
      requiredReveal.value
        ? null
        : collection.value
          ? api('/collections/' + collection.value)
          : api('/photos?' + params),
    ]);
    if (serial !== refreshSerial) return;
    if (Array.isArray(result)) {
      albums.value = reuseRows(albums.value, result, (row) => JSON.stringify([row.key, row.city]));
    } else if (result) {
      let items = result.items;
      if (photos.value.length > 720 && pageLimit.value >= 720) {
        const refreshed = new Set(result.items.map(({ id }) => id));
        items = items.concat(photos.value.slice(720).filter(({ id }) => !refreshed.has(id)));
      }
      photos.value = reuseRows(photos.value, items, (row) => row.id);
      if (selection.value.length)
        selection.value = selection.value.filter((id) => items.some((p) => p.id === id));
      if (detail.value && !photos.value.some((row) => row.id === detail.value.id))
        detail.value = null;
      total.value = result.count;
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

watch([route, exposed, pageLimit], () => void refresh());
watch([sortOrder, year, reason, best], () => {
  selection.value = [];
  photos.value = [];
  pageLimit.value = 72;
  void refresh();
});
watch(query, () => {
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => {
    photos.value = [];
    pageLimit.value = 72;
    void refresh();
  }, 220);
});
watch(grid, (size) => localStorage.setItem('fototeka-grid', size));

async function more() {
  if (pageLimit.value < 720) {
    pageLimit.value += 72;
    return;
  }
  const params = new URLSearchParams({
    ...filters(),
    scope: view.value,
    key: route.value.key,
    city: route.value.city,
    q: query.value,
    sort: sortOrder.value,
    limit: 72,
    offset: photos.value.length,
  });
  const current = route.value;
  const searchValue = query.value;
  const currentSort = sortOrder.value;
  try {
    const next = await api('/photos?' + params);
    if (current !== route.value || searchValue !== query.value || currentSort !== sortOrder.value)
      return;
    const known = new Set(photos.value.map(({ id }) => id));
    photos.value = photos.value.concat(next.items.filter(({ id }) => !known.has(id)));
    total.value = next.count;
  } catch (failure) {
    notify(failure.message);
  }
}

async function control(action, model) {
  try {
    await api('/control', { method: 'POST', body: { action, model } });
    if (action === 'model') {
      models.value = null;
      notify('Настройка модели сохранена');
    }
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

async function openModels() {
  queue.value.open = false;
  modelValue.value = stats.value.selectedModel || '';
  models.value = { available: [], recommended: [] };
  try {
    models.value = await api('/models');
  } catch (failure) {
    notify(failure.message);
  }
}

async function openErrors() {
  queue.value.open = false;
  try {
    errors.value = await api('/errors');
  } catch (failure) {
    notify(failure.message);
  }
}

function updatePhoto(photo, previousVisibility) {
  if (
    photo.visibility !== previousVisibility ||
    (photo.decision === 'discard' && !view.value.endsWith('discarded')) ||
    (reviewing.value && (photo.decision !== null || photo.favourite))
  ) {
    const index = photos.value.findIndex((item) => item.id === photo.id);
    if (reviewing.value && photo.visibility === previousVisibility && index >= 0) {
      photos.value.splice(index, 1);
      detail.value = photos.value[index] ?? photos.value[index - 1] ?? null;
    } else detail.value = null;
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
    detail.value = photo;
    const index = photos.value.findIndex(({ id }) => id === photo.id);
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
    else if (body.merge) go('people');
    else await refresh();
  } catch (e) {
    rename.value = false;
    notify(e.message);
  }
}
async function editPerson() {
  try {
    people.value = (await api('/collections/person')).filter(
      (p) => String(p.key) !== route.value.key,
    );
    titleInput.value = title.value.startsWith('Человек ') ? '' : title.value;
    mergeTo.value = '';
    rename.value = true;
  } catch (e) {
    notify(e.message);
  }
}
async function nameEvent() {
  if (view.value === 'person')
    return personEdit(
      mergeTo.value ? { merge: Number(mergeTo.value) } : { name: titleInput.value.trim() },
    );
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
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.value?.focus();
  }
  if (event.key === 'Escape' && queue.value?.open) queue.value.open = false;
}

function dismissQueue(event) {
  if (queue.value?.open && !queue.value.contains(event.target)) queue.value.open = false;
}

onMounted(() => {
  window.addEventListener('hashchange', navigation);
  window.addEventListener('keydown', keyboard);
  document.addEventListener('pointerdown', dismissQueue);
  stream = new EventSource('/api/events');
  stream.onmessage = scheduleRefresh;
  void refresh();
});
onBeforeUnmount(() => {
  window.removeEventListener('hashchange', navigation);
  window.removeEventListener('keydown', keyboard);
  document.removeEventListener('pointerdown', dismissQueue);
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
        <button class="source-button" @click="folderDialog = 'manage'">
          <span class="source-icon"><HardDrive :size="17" /></span>
          <span
            ><strong>Папки библиотеки</strong><small>{{ sourceLabel }}</small></span
          >
          <ChevronRight :size="15" />
        </button>
        <div class="local-label"><Monitor :size="13" /> На этом устройстве</div>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <button
          class="icon-button mobile-menu"
          aria-label="Открыть меню"
          @click="sidebarOpen = true"
        >
          <Menu :size="22" />
        </button>
        <div class="search-box" v-if="!collection">
          <Search :size="17" />
          <input
            ref="search"
            v-model="query"
            type="search"
            placeholder="Поиск по фото…"
            aria-label="Поиск по фото"
          />
          <button v-if="query" class="clear-search" aria-label="Очистить поиск" @click="query = ''">
            <X :size="15" />
          </button>
          <kbd v-else>Ctrl K</kbd>
        </div>
        <div v-else class="header-location">
          <span>Коллекции</span><ChevronRight :size="13" /><strong>{{ title }}</strong>
        </div>
        <div class="top-actions">
          <details ref="queue" class="task-menu">
            <summary class="status-button" aria-label="Фоновые задачи">
              <span
                class="status-dot"
                :class="{ active, waiting: stats.issue || stats.paused }"
              ></span>
              <span class="status-title">{{ stateText }}</span
              ><ChevronDown :size="14" />
            </summary>
            <div class="task-popover">
              <div class="task-heading">
                <Sparkles :size="19" />
                <div>
                  <strong>Фоновые задачи</strong
                  ><small>{{ stats.model || stats.selectedModel || 'Локальная модель' }}</small>
                </div>
              </div>
              <div class="task-progress">
                <span>Готово</span><b>{{ count(stats.analyzed) }} / {{ count(stats.total) }}</b>
              </div>
              <progress :value="progress" max="100" aria-label="Ход анализа" />
              <p v-if="remaining" class="modal-note">
                При текущей скорости осталось {{ remaining }}
              </p>
              <dl class="task-stats">
                <div>
                  <dt>Видео с оценкой</dt>
                  <dd>{{ count(stats.videosDone) }} / {{ count(stats.videos) }}</dd>
                </div>
                <div>
                  <dt>Превью готовы</dt>
                  <dd>{{ count(stats.prepared) }}</dd>
                </div>
                <div>
                  <dt>Ожидают анализа</dt>
                  <dd>{{ count(stats.queued) }}</dd>
                </div>
                <div>
                  <dt>Сравнено фото</dt>
                  <dd>{{ count(stats.indexed) }}</dd>
                </div>
                <div>
                  <dt>Проверено на лица</dt>
                  <dd>{{ count(stats.facesDone) }}</dd>
                </div>
                <div v-if="stats.offline">
                  <dt>Файлы в облаке</dt>
                  <dd>{{ count(stats.offline) }}</dd>
                </div>
                <div v-if="stats.errors">
                  <dt><button class="text-button" @click="openErrors">Файлы с ошибками</button></dt>
                  <dd>{{ count(stats.errors) }}</dd>
                </div>
              </dl>
              <p v-if="stats.visionIssue || stats.visionErrors" class="task-warning">
                {{ stats.visionIssue || 'Ошибки сравнения · ' + stats.visionErrors }}
              </p>
              <p v-if="stats.issue" class="task-warning">
                <CircleAlert :size="16" />{{ stats.issue }}
              </p>
              <div class="task-actions">
                <button class="subtle-button" @click="control(stats.paused ? 'resume' : 'pause')">
                  <component :is="stats.paused ? Play : Pause" :size="15" />
                  {{ stats.paused ? 'Продолжить' : 'Пауза' }}
                </button>
                <button class="subtle-button" @click="openModels">
                  <Sparkles :size="15" /> Модель
                </button>
              </div>
            </div>
          </details>
          <button class="primary-button top-add" @click="folderDialog = 'add'">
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
            <p v-else-if="view === 'all'">
              {{ count(stats.total) }} файлов <span>·</span>
              {{ count(stats.analyzed) }} проанализировано
            </p>
            <p v-else-if="!collection && !requiredReveal">{{ count(total) }} файлов</p>
          </div>
          <button v-if="view === 'person'" class="subtle-button" @click="editPerson">
            Имя и группы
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
          v-if="view === 'all' && stats.total && (stats.pending || stats.indexActive)"
          class="index-banner"
        >
          <span class="banner-icon"><Sparkles :size="19" /></span>
          <div>
            <strong>{{
              stats.paused
                ? 'Анализ на паузе'
                : stats.issue
                  ? 'Очередь ожидает модель'
                  : 'Библиотека обновляется'
            }}</strong>
            <small>{{ count(stats.pending) }} файлов ждут проверки приватности</small>
          </div>
          <button v-if="stats.pending" class="text-button" @click="go('pending')">
            На проверке <ChevronRight :size="15" />
          </button>
        </div>

        <div
          v-if="
            ['all', 'person', 'videos', 'story', 'place', 'category', 'favourites'].includes(view)
          "
          class="timeline-tools"
        >
          <div v-if="view !== 'videos'" class="switch-filter">
            <button :aria-pressed="!best" @click="best = false">Все кадры</button>
            <button :aria-pressed="best" @click="best = true">
              <Sparkles :size="14" /> Лучшие моменты
            </button>
          </div>
          <select v-if="view !== 'story'" v-model="year" class="sort-order" aria-label="Год съёмки">
            <option value="">Все годы</option>
            <option v-for="y in stats.years" :key="y">{{ y }}</option>
          </select>
          <small v-if="best">По одному кадру из серии, без временных снимков и дублей</small>
        </div>
        <div v-if="view === 'review' || view === 'discarded'" class="review-tabs">
          <button :class="{ active: view === 'review' }" @click="go('review')">Предложения</button>
          <button :class="{ active: view === 'discarded' }" @click="go('discarded')">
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
        <ReviewBar
          v-if="batchView && !requiredReveal"
          :key="view"
          :view="view"
          :selection="selection"
          :photos="photos"
          :stats="stats"
          :reason="reason"
          @selection="selection = $event"
          @reason="reason = $event"
          @complete="
            selection = [];
            notify($event);
            refresh();
          "
        />

        <div v-if="requiredReveal" class="empty-panel">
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

        <Stories v-else-if="view === 'events' && albums.length" :albums="albums" @open="go" />
        <div v-else-if="view === 'people' && albums.length" class="people-grid">
          <button
            v-for="person in albums"
            :key="person.key"
            @click="go('person', person.key, person.title)"
          >
            <img :src="'/api/faces/' + person.face" alt="" loading="lazy" draggable="false" />
            <strong>{{ person.title }}</strong
            ><small>{{ count(person.count) }} фото</small>
          </button>
        </div>
        <template v-else-if="collection && albums.length">
          <section
            v-if="view === 'places'"
            v-for="[country, cities] in placeGroups"
            :key="country"
            class="album-section"
          >
            <div class="section-heading">
              <h2><MapPin :size="19" /> {{ country }}</h2>
              <button class="text-button" @click="go('place', country, country)">
                Вся страна <ChevronRight :size="15" />
              </button>
            </div>
            <div class="album-grid">
              <button
                v-for="album in cities"
                :key="album.city || country"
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
                  ><small>{{ count(album.count) }} файлов</small></span
                >
              </button>
            </div>
          </section>
          <div v-else class="album-grid">
            <button
              v-for="album in albums"
              :key="album.key"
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
                  >{{ count(album.count) }} файлов
                  <template v-if="album.picks"> · Выбрано {{ album.picks }}</template>
                  <template v-if="album.latest && album.city"
                    >· {{ dateLabel(album.latest) }}</template
                  ></small
                ></span
              >
            </button>
          </div>
        </template>

        <template v-else-if="!collection && photos.length">
          <div class="gallery-toolbar">
            <span
              >{{ query ? 'Результаты поиска' : 'Снимки' }} <b>{{ count(total) }}</b></span
            >
            <div class="view-controls">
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
                  @click="grid = 'normal'"
                >
                  <Grid2X2 :size="16" />
                </button>
                <button
                  :class="{ chosen: grid === 'compact' }"
                  aria-label="Компактная сетка"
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
                :class="{ selected: selection.includes(photo.id) }"
              >
                <button
                  class="photo-card"
                  :aria-label="photo.label || photo.name"
                  @click="detail = photo"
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
                  <span v-if="reviewing" class="review-caption">{{ reviewReason(photo) }}</span>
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
                  @click="toggleSelected(photo.id)"
                >
                  <Check :size="15" />
                </button>
              </div>
            </div>
          </section>
          <div v-if="photos.length < total" class="load-more">
            <button class="subtle-button" @click="more">
              Показать ещё <ChevronDown :size="16" />
            </button>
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
              query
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
          <p v-if="query">Попробуйте другое слово, название города или имя файла.</p>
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
    @change="refresh"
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
  <Modal v-if="models" title="Локальная модель" @close="models = null">
    <div class="modal-body">
      <p class="modal-note">
        Модель используется для новых и ожидающих файлов. Готовые оценки сохраняются.
      </p>
      <p v-if="models.issue" class="error-box">{{ models.issue }}</p>
      <label class="detail-select"
        >Модель Ollama
        <select v-model="modelValue">
          <option value="">Автоматический выбор</option>
          <option v-for="model in models.available" :key="model.name" :value="model.name">
            {{ model.name }} · {{ score(model.size / 1e9) }} ГБ
          </option>
        </select>
      </label>
      <p v-if="models.recommended.length" class="modal-note">
        Для 12 ГБ VRAM: {{ models.recommended.join(' или ') }}.
      </p>
    </div>
    <footer class="modal-footer">
      <button class="primary-button" @click="control('model', modelValue)">Сохранить</button>
    </footer>
  </Modal>
  <Modal v-if="errors" title="Файлы с ошибками" @close="errors = null">
    <div class="modal-body">
      <ul class="errors-list">
        <li v-for="(item, i) in errors" :key="i">
          <strong>{{ item.name }}</strong
          ><small>{{ item.error }}</small>
        </li>
      </ul>
    </div>
    <footer class="modal-footer">
      <button class="primary-button" @click="control('retry')">
        <RefreshCw :size="16" /> Повторить обработку
      </button>
    </footer>
  </Modal>
  <Modal
    v-if="rename"
    :title="view === 'person' ? 'Имя и группы' : 'Название события'"
    @close="rename = false"
  >
    <form @submit.prevent="nameEvent">
      <div class="modal-body">
        <input
          v-model="titleInput"
          class="full-input"
          aria-label="Название"
          :maxlength="view === 'person' ? 60 : 90"
          :disabled="!!mergeTo && view === 'person'"
          :placeholder="view === 'person' ? 'Как зовут человека?' : ''"
          autofocus
        />
        <label v-if="view === 'person'" class="detail-select"
          >Если этот человек есть в другой группе
          <select v-model="mergeTo">
            <option value="">Не объединять</option>
            <option v-for="p in people" :key="p.key" :value="p.key">
              Объединить с «{{ p.title }}» · {{ p.count }} фото
            </option>
          </select></label
        >
      </div>
      <footer class="modal-footer">
        <button
          class="primary-button"
          :disabled="!titleInput.trim() && !(view === 'person' && mergeTo)"
        >
          {{ view === 'person' && mergeTo ? 'Объединить группы' : 'Сохранить' }}
        </button>
      </footer>
    </form>
  </Modal>
  <div v-if="notice" class="toast" role="status">
    {{ notice
    }}<button class="clear-search" aria-label="Закрыть уведомление" @click="notice = ''">
      <X :size="17" />
    </button>
  </div>
</template>
