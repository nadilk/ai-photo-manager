<script setup>
import { ref, computed } from 'vue';
import { Check, Archive, Trash2, Undo2, CheckSquare, X } from 'lucide-vue-next';
import { reviewRequest } from './review.js';
import { image, fileCount, formatBytes } from './library.js';
import { reviewLimit } from '../shared/library.js';
import { eligible, extendSelection, onScreen } from './review-selection.js';
import Modal from './Modal.vue';
const props = defineProps({
  view: String,
  photos: Array,
  selection: Array,
  total: Number,
});
const emit = defineEmits(['selection', 'complete', 'notice']);
const privateView = computed(() => props.view.startsWith('private'));
const discarded = computed(() => props.view.endsWith('discarded'));
const series = computed(() => props.view === 'series');
const toolbar = ref();
const wholeSeries = computed(
  () => series.value && props.photos.length === props.total && props.photos.length <= reviewLimit,
);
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
  const ids = extendSelection(props.selection, candidates);
  if (!ids)
    emit('notice', 'За раз можно выбрать до ' + reviewLimit + ' файлов. Текущий выбор сохранён.');
  else if (ids.length === props.selection.length) emit('notice', 'Все видимые кадры уже выбраны');
  else emit('selection', ids);
}
const chosen = computed(() => props.photos.filter((p) => props.selection.includes(p.id)));
const pending = ref(null);
const busy = ref(false);
const error = ref('');
const bytes = (list) => formatBytes(list.reduce((n, p) => n + p.size, 0));
async function send(action) {
  if (busy.value) return;
  const list = pending.value || chosen.value;
  busy.value = true;
  error.value = '';
  try {
    const result = await reviewRequest(privateView.value, action, list);
    pending.value = null;
    const message = {
      recycle: 'В корзине',
      discard: 'Отложено',
      keep: 'Оставлено',
      restore: 'Возвращено',
    }[action];
    const failed = new Set(result.failedIds);
    if (failed.size)
      error.value =
        'Остались в отложенных · ' +
        [...failed].length +
        '. Проверьте доступность файлов и сохранённых копий.';
    const removed =
      series.value && action === 'keep'
        ? []
        : list.filter((item) => !failed.has(item.id)).map(({ id }) => id);
    emit(
      'complete',
      message +
        ' · ' +
        result.changed +
        (result.failed?.length ? ' · Не удалось переместить ' + result.failed.length : ''),
      removed,
      result,
    );
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div ref="toolbar" class="batch-tools">
    <button
      v-if="!chosen.length"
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
      <strong role="status">Выбрано {{ chosen.length }} · {{ bytes(chosen) }}</strong>
      <button
        v-if="!wholeSeries"
        class="subtle-button range-tip"
        :disabled="busy"
        title="Добавить видимые кадры к выбору. Shift + клик для диапазона"
        @click="selectBatch"
      >
        <CheckSquare :size="15" />Добавить с экрана
      </button>
      <button class="subtle-button" :disabled="busy" @click="send(discarded ? 'restore' : 'keep')">
        <component :is="discarded ? Undo2 : Check" :size="15" />{{
          discarded ? 'Вернуть' : 'Оставить'
        }}
      </button>
      <button
        class="subtle-button caution"
        :disabled="busy"
        @click="discarded ? (pending = chosen) : send('discard')"
      >
        <component :is="discarded ? Trash2 : Archive" :size="15" />{{
          discarded ? 'В корзину…' : 'Отложить'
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
      <div class="confirm-grid">
        <img v-for="p in pending" :key="p.id" :src="image(p)" :alt="p.name" :title="p.name" />
      </div>
      <p v-if="error" class="error-box">{{ error }}</p>
    </div>
    <footer class="modal-footer">
      <button class="subtle-button" :disabled="busy" @click="pending = null">Отмена</button>
      <button class="primary-button" :disabled="busy" @click="send('recycle')">
        {{ busy ? 'Перемещаем…' : 'Переместить в корзину' }}
      </button>
    </footer>
  </Modal>
</template>
