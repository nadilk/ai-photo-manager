<script setup>
import { t, locale } from './i18n.js';
import { ref, shallowRef, computed, onMounted, onBeforeUnmount } from 'vue';
import { Shield, Check, ListMinus, Trash2, Undo2, CheckSquare, X } from 'lucide-vue-next';
import { reviewRequest } from './review.js';
import { image, fileCount, formatBytes } from './library.js';
import { recycleBatchSize } from '../shared/library.js';
import Modal from './Modal.vue';
const props = defineProps({
  view: String,
  query: String,
  selecting: Boolean,
  selection: Array,
  total: Number,
});
const emit = defineEmits(['selection', 'album', 'cancel', 'complete', 'select-all']);
const privateView = computed(() => props.view.startsWith('private'));
const discarded = computed(() => props.view.endsWith('discarded'));
const series = computed(() => props.view === 'series');
const chosen = computed(() => props.selection);
const gallery = computed(() => ['all', 'private', 'album', 'category', 'videos', 'favourites'].includes(props.view));
const protectedItems = computed(() => ['all', 'private'].includes(props.view) && chosen.value.filter(p => p.favourite).length);
const pending = shallowRef(null);
const moving = ref(false);
const moveLabel = computed(() => privateView.value ? t('В общую ленту') : t('В приватное'));
const confirmTitle = computed(() => moving.value
  ? (privateView.value ? t('Вернуть выбранные файлы в общую ленту?') : t('Скрыть выбранные файлы из общей ленты?'))
  : saving.value ? t('Перенос в корзину Windows') : t('Переместить оригиналы в корзину Windows?'));
function confirmBatch(move) {
  moving.value = move;
  previewPage.value = 0;
  pending.value = chosen.value;
  error.value = '';
}
const saving = ref(false);
const busy = computed(() => saving.value || props.selecting);
const processed = ref(0);
const live = ref(0);
const checked = ref(0);
const stopping = ref(false);
const previewPage = ref(0);
const previewSize = 40;
const preview = computed(() => {
  const start = previewPage.value * previewSize;
  return pending.value?.slice(start, start + previewSize);
});

function shortcut(event) {
  if (
    event.defaultPrevented ||
    event.code !== 'KeyA' ||
    !(event.ctrlKey || event.metaKey) ||
    event.shiftKey ||
    event.altKey ||
    event.target.closest('input,select,textarea,[contenteditable]') ||
    document.querySelector('dialog[open]')
  )
    return;
  event.preventDefault();
  if (!busy.value && !event.repeat) emit('select-all');
}
onMounted(() => window.addEventListener('keydown', shortcut));
onBeforeUnmount(() => {
  stopping.value = true;
  window.removeEventListener('keydown', shortcut);
});

// Freeze the confirmed list. Stop between Windows operations and never
// retry a possibly successful physical move after losing the connection.
async function recycle(list) {
  processed.value = live.value = checked.value = 0;
  let uncertain = 0;
  stopping.value = false;
  const failedIds = [];
  let changed = 0;
  while (processed.value < list.length && !stopping.value) {
    const batch = list.slice(processed.value, processed.value + recycleBatchSize);
    const result = await reviewRequest(privateView.value, 'recycle', batch, undefined, event => {
      live.value = processed.value + event.processed;
      checked.value = processed.value + event.checked;
    });
    uncertain += result.uncertain?.length ?? 0;
    failedIds.push(...(result.failedIds ?? []));
    changed += result.changed;
    processed.value += batch.length;
    live.value = checked.value = processed.value;
    if (uncertain) break;
  }
  return { changed, uncertain, failedIds, stopped: list.length - processed.value };
}
const error = ref('');
const bytes = (list) => formatBytes(list.reduce((n, p) => n + p.size, 0));
async function send(action) {
  if (busy.value) return;
  const list = pending.value || chosen.value;
  saving.value = true;
  error.value = '';
  try {
    const filter = series.value ? undefined : Object.fromEntries(new URLSearchParams(props.query));
    const result =
      action === 'recycle'
        ? await recycle(list)
        : await reviewRequest(privateView.value, action, list, filter);
    pending.value = null;
    const message = {
      hide: t('Перемещено в «Приватное»'),
      unhide: t('Перемещено в общую ленту'),
      recycle: t('В корзине'),
      discard: t('Добавлено в список на удаление'),
      keep: t('Оставлено'),
      restore: t('Возвращено'),
    }[action];
    const failed = new Set(result.failedIds);
    if (failed.size)
      error.value =
        t('Остались в списке на удаление · ') +
        [...failed].length +
        t('. Проверьте доступность файлов и сохранённых копий.');
    if (result.uncertain)
      error.value = t('Исход переноса неизвестен. Проверьте Корзину и обновите список.');
    const removed =
      (series.value && action === 'keep') || (gallery.value && action === 'discard')
        ? []
        : list
            .slice(0, list.length - (result.stopped || 0))
            .filter((item) => !failed.has(item.id))
            .map(({ id }) => id);
    emit(
      'complete',
      message +
        ' · ' +
        result.changed +
        (failed.size ? t(' · Не удалось переместить ') + failed.size : '') +
        (result.stopped ? t(' · Не обработано ') + result.stopped : ''),
      removed,
      result,
    );
  } catch (e) {
    if (action === 'recycle') {
      pending.value = null;
      emit('complete', e.message + t(' Проверьте оставшиеся файлы.'), [], {});
    } else error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <div class="batch-tools" :class="{ 'gallery-actions': gallery }">
    <template v-if="chosen.length">
      <button
        class="subtle-button cancel-selection"
        :disabled="busy"
        :aria-label="t('Снять выбор')"
        :title="t('Снять выбор (Esc)')"
        @click="emit('selection', [])"
      >
        <X :size="16" />
      </button>
      <strong role="status"
        >{{ t('Выбрано') }} {{ chosen.length.toLocaleString(locale) }} · {{ bytes(chosen) }}</strong
      >
    </template>
    <button
      v-if="series ? !chosen.length : chosen.length < total"
      class="subtle-button select-all"
      :disabled="busy"
      :title="
        series
          ? t('Кроме лучших кадров, избранного и оставленных')
          : t('Все файлы по текущим фильтрам, включая ещё не загруженные (Ctrl+A)')
      "
      @click="emit('select-all')"
    >
      <CheckSquare :size="15" />
      {{
        selecting
          ? t('Выбираем…')
          : series
            ? t('Выбрать остальные')
            : t('Выбрать все · ') + total.toLocaleString(locale)
      }}
    </button>
    <button v-if="gallery && !chosen.length" class="subtle-button" @click="emit('cancel')">{{ t('Отмена') }}</button>
    <template v-if="chosen.length">
      <button v-if="gallery && !privateView" class="subtle-button" :disabled="busy" @click="emit('album', 'add')">{{ t('В альбом') }}</button>
      <button v-if="['album','category'].includes(view) && chosen.length === 1" class="subtle-button" :disabled="busy"
        @click="emit('album', 'cover')">{{ t('Сделать обложкой') }}</button>
      <button v-if="view === 'album'" class="subtle-button" :disabled="busy" @click="emit('album', 'remove')">{{ t('Убрать из альбома') }}</button>
      <button v-if="gallery && ['all','private'].includes(view)" class="subtle-button" :disabled="busy" @click="confirmBatch(true)">
        <Shield :size="15" />{{ moveLabel }}
      </button>
      <button v-else-if="!gallery" class="subtle-button" :disabled="busy" @click="send(discarded ? 'restore' : 'keep')">
        <component :is="discarded ? Undo2 : Check" :size="15" />{{
          discarded ? t('Вернуть') : t('Оставить')
        }}
      </button>
      <button
        v-if="!gallery || ['all','private'].includes(view)"
        class="subtle-button caution"
        :disabled="busy || protectedItems"
        @click="discarded ? confirmBatch(false) : send('discard')"
      >
        <component :is="discarded ? Trash2 : ListMinus" :size="15" />{{
          discarded ? t('В корзину…') : t('На удаление')
        }}
      </button>
    </template>
  </div>
  <div v-if="protectedItems" class="selection-note">
    <button class="text-button" :disabled="busy" @click="emit('selection', chosen.filter(p => !p.favourite).map(p => p.id))">
      {{ t('Снять выбор с избранного') }} · {{ protectedItems }}
    </button>
    {{ t('Избранное защищено от удаления.') }}
  </div>
  <p v-if="error && !pending" role="alert" class="error-box">{{ error }}</p>
  <Modal
    v-if="pending"
    :title="confirmTitle"
    :busy="busy"
    @close="!busy && (pending = null)"
  >
    <div class="modal-body">
      <p>{{ fileCount(pending.length) }} · {{ bytes(pending) }}</p>
      <p v-if="moving" class="modal-note">
        {{ privateView ? t('Эти файлы станут видны в общей ленте и подборках.') : t('Файлы останутся в своих папках. Посмотреть их можно будет в разделе «Приватное».') }}
      </p>
      <p v-else class="modal-note">
        {{ t('Файлы исчезнут из исходных папок. Если папки синхронизируются, файлы могут исчезнуть и на других устройствах.') }}
      </p>
      <p v-if="stopping && saving" class="modal-note">{{ t('Остановимся после текущей группы файлов.') }}</p>
      <div v-if="saving && !moving" role="status" class="recycle-progress">
        <progress :value="live" :max="pending.length" :aria-label="t('Обработано файлов')" />
        <span>{{ live.toLocaleString(locale) }} {{ t('из') }} {{ pending.length.toLocaleString(locale) }}</span>
        <small>{{ t('Проверено перед переносом') }} · {{ checked.toLocaleString(locale) }}</small>
      </div>
      <div v-else-if="pending.length > previewSize" class="confirm-pages">
        <button class="subtle-button" :disabled="!previewPage" @click="previewPage--">{{ t('Назад') }}</button>
        <span aria-live="polite">{{ previewPage * previewSize + 1 }}–{{ previewPage * previewSize + preview.length }} {{ t('из') }} {{ pending.length }}</span>
        <button
          class="subtle-button"
          :disabled="(previewPage + 1) * previewSize >= pending.length"
          @click="previewPage++"
        >
          {{ t('Дальше') }}
        </button>
      </div>
      <div v-if="!saving" :key="previewPage" class="confirm-grid">
        <img v-for="p in preview" :key="p.id" :src="image(p)" :alt="p.name" :title="p.name" />
      </div>
      <p v-if="error" class="error-box">{{ error }}</p>
    </div>
    <footer class="modal-footer">
      <button v-if="saving && !moving" class="subtle-button" :disabled="stopping" @click="stopping = true">
        {{ stopping ? t('Останавливаем…') : t('Остановить') }}
      </button>
      <button v-else class="subtle-button" :disabled="busy" @click="pending = null">{{ t('Отмена') }}</button>
      <button v-if="moving" class="primary-button" :disabled="busy" @click="send(privateView ? 'unhide' : 'hide')">
        {{ moveLabel }} · {{ pending.length }}
      </button>
      <button v-else-if="!saving" class="primary-button" :disabled="busy" @click="send('recycle')">
        {{
          t('Переместить в корзину') + (pending.length > 1 ? ' · ' + pending.length : '')
        }}
      </button>
    </footer>
  </Modal>
</template>
