<script setup>
import { ref, shallowRef, computed, onMounted, onBeforeUnmount } from 'vue';
import { Check, ListMinus, Trash2, Undo2, CheckSquare, X } from 'lucide-vue-next';
import { reviewRequest } from './review.js';
import { image, fileCount, formatBytes } from './library.js';
import { recycleBatchSize } from '../shared/library.js';
import { eligible, extendSelection, onScreen } from './review-selection.js';
import Modal from './Modal.vue';
const props = defineProps({
  view: String,
  query: String,
  selecting: Boolean,
  photos: Array,
  selection: Array,
  total: Number,
});
const emit = defineEmits(['selection', 'complete', 'notice', 'select-all']);
const privateView = computed(() => props.view.startsWith('private'));
const discarded = computed(() => props.view.endsWith('discarded'));
const series = computed(() => props.view === 'series');
const toolbar = ref();
const wholeSeries = computed(() => series.value && props.photos.length === props.total);
function selectBatch() {
  const visible = wholeSeries.value
    ? null
    : onScreen(
        document.querySelectorAll('[data-review-id]'),
        toolbar.value.closest('.gallery-toolbar').getBoundingClientRect().bottom,
        window.innerHeight,
      );
  const candidates = props.photos.filter(
    (p) => eligible(p, series.value) && (!visible || visible.has(p.id)),
  );
  if (!candidates.length) {
    emit(
      'notice',
      series.value ? 'Нет других кадров для выбора' : 'Прокрутите до целого ряда снимков',
    );
    return;
  }
  const ids = extendSelection(
    props.selection.map((p) => p.id),
    candidates,
  );
  if (ids.length === props.selection.length) emit('notice', 'Все видимые кадры уже выбраны');
  else emit('selection', ids);
}
const chosen = computed(() => props.selection);
const pending = shallowRef(null);
const saving = ref(false);
const busy = computed(() => saving.value || props.selecting);
const processed = ref(0);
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
  processed.value = 0;
  stopping.value = false;
  const failedIds = [];
  let changed = 0;
  while (processed.value < list.length && !stopping.value) {
    const batch = list.slice(processed.value, processed.value + recycleBatchSize);
    const result = await reviewRequest(privateView.value, 'recycle', batch);
    failedIds.push(...(result.failedIds ?? []));
    changed += result.changed;
    processed.value += batch.length;
  }
  return { changed, failedIds, stopped: list.length - processed.value };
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
      recycle: 'В корзине',
      discard: 'Добавлено в список на удаление',
      keep: 'Оставлено',
      restore: 'Возвращено',
    }[action];
    const failed = new Set(result.failedIds);
    if (failed.size)
      error.value =
        'Остались в списке на удаление · ' +
        [...failed].length +
        '. Проверьте доступность файлов и сохранённых копий.';
    const removed =
      series.value && action === 'keep'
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
        (failed.size ? ' · Не удалось переместить ' + failed.size : '') +
        (result.stopped ? ' · Не обработано ' + result.stopped : ''),
      removed,
      result,
    );
  } catch (e) {
    if (action === 'recycle') {
      pending.value = null;
      emit('complete', e.message + ' Проверьте оставшиеся файлы.', [], {});
    } else error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <div ref="toolbar" class="batch-tools">
    <button
      v-if="!chosen.length"
      :disabled="busy"
      class="subtle-button"
      :title="
        wholeSeries
          ? 'Пропустить лучшие кадры, избранное и оставленные'
          : 'Только полностью видимые карточки. Для диапазона зажмите Shift и отметьте первый и последний кадр.'
      "
      @click="selectBatch"
    >
      <CheckSquare :size="15" />{{ wholeSeries ? 'Выбрать остальные' : 'Выбрать на экране' }}
    </button>
    <template v-else>
      <button
        class="subtle-button cancel-selection"
        :disabled="busy"
        aria-label="Снять выбор"
        title="Снять выбор (Esc)"
        @click="emit('selection', [])"
      >
        <X :size="16" />
      </button>
      <strong role="status"
        >Выбрано {{ chosen.length.toLocaleString('ru') }} · {{ bytes(chosen) }}</strong
      >
      <button
        v-if="!wholeSeries && chosen.length < total"
        class="subtle-button range-tip"
        :disabled="busy"
        title="Добавить видимые кадры к выбору. Shift + клик для диапазона"
        @click="selectBatch"
      >
        <CheckSquare :size="15" />Добавить с экрана
      </button>
    </template>
    <button
      v-if="!wholeSeries && chosen.length < total"
      class="subtle-button select-all"
      :disabled="busy"
      :title="
        series
          ? 'Кроме лучших кадров, избранного и оставленных'
          : 'Все файлы по текущим фильтрам, включая ещё не загруженные (Ctrl+A)'
      "
      @click="emit('select-all')"
    >
      {{
        selecting
          ? 'Выбираем…'
          : series
            ? 'Выбрать остальные'
            : 'Выбрать все · ' + total.toLocaleString('ru')
      }}
    </button>
    <template v-if="chosen.length">
      <button class="subtle-button" :disabled="busy" @click="send(discarded ? 'restore' : 'keep')">
        <component :is="discarded ? Undo2 : Check" :size="15" />{{
          discarded ? 'Вернуть' : 'Оставить'
        }}
      </button>
      <button
        class="subtle-button caution"
        :disabled="busy"
        @click="discarded ? ((previewPage = 0), (pending = chosen)) : send('discard')"
      >
        <component :is="discarded ? Trash2 : ListMinus" :size="15" />{{
          discarded ? 'В корзину…' : 'На удаление'
        }}
      </button>
    </template>
  </div>
  <p v-if="error && !pending" role="alert" class="error-box">{{ error }}</p>
  <Modal
    v-if="pending"
    title="Переместить оригиналы в корзину Windows?"
    :busy="busy"
    @close="!busy && (pending = null)"
  >
    <div class="modal-body">
      <p>{{ fileCount(pending.length) }} · {{ bytes(pending) }}</p>
      <p class="modal-note">
        Файлы исчезнут из исходных папок. Если они в OneDrive, удаление синхронизируется на других
        устройствах.
      </p>
      <div v-if="saving" role="status" class="confirm-pages">
        <progress :value="processed" :max="pending.length" aria-label="Обработано файлов" />
        {{ processed }} из {{ pending.length }}
      </div>
      <div v-else-if="pending.length > previewSize" class="confirm-pages">
        <button class="subtle-button" :disabled="!previewPage" @click="previewPage--">Назад</button>
        <span aria-live="polite">{{ previewPage * previewSize + 1 }}–{{ previewPage * previewSize + preview.length }} из {{ pending.length }}</span>
        <button
          class="subtle-button"
          :disabled="(previewPage + 1) * previewSize >= pending.length"
          @click="previewPage++"
        >
          Дальше
        </button>
      </div>
      <div v-if="!saving" :key="previewPage" class="confirm-grid">
        <img v-for="p in preview" :key="p.id" :src="image(p)" :alt="p.name" :title="p.name" />
      </div>
      <p v-if="error" class="error-box">{{ error }}</p>
    </div>
    <footer class="modal-footer">
      <button v-if="saving" class="subtle-button" :disabled="stopping" @click="stopping = true">
        {{ stopping ? 'Останавливаем…' : 'Остановить после текущей группы' }}
      </button>
      <button v-else class="subtle-button" @click="pending = null">Отмена</button>
      <button class="primary-button" :disabled="busy" @click="send('recycle')">
        {{
          busy
            ? 'Перемещаем…'
            : 'Переместить в корзину' + (pending.length > 1 ? ' · ' + pending.length : '')
        }}
      </button>
    </footer>
  </Modal>
</template>
