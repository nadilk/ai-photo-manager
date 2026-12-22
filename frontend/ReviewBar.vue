<script setup>
import { t, locale } from './i18n.js';
import { ref, shallowRef, computed, onMounted, onBeforeUnmount } from 'vue';
import { Check, ListMinus, Trash2, Undo2, CheckSquare, X } from 'lucide-vue-next';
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
const emit = defineEmits(['selection', 'complete', 'select-all']);
const privateView = computed(() => props.view.startsWith('private'));
const discarded = computed(() => props.view.endsWith('discarded'));
const series = computed(() => props.view === 'series');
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
  <div class="batch-tools">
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
    <template v-if="chosen.length">
      <button class="subtle-button" :disabled="busy" @click="send(discarded ? 'restore' : 'keep')">
        <component :is="discarded ? Undo2 : Check" :size="15" />{{
          discarded ? t('Вернуть') : t('Оставить')
        }}
      </button>
      <button
        class="subtle-button caution"
        :disabled="busy"
        @click="discarded ? ((previewPage = 0), (pending = chosen)) : send('discard')"
      >
        <component :is="discarded ? Trash2 : ListMinus" :size="15" />{{
          discarded ? t('В корзину…') : t('На удаление')
        }}
      </button>
    </template>
  </div>
  <p v-if="error && !pending" role="alert" class="error-box">{{ error }}</p>
  <Modal
    v-if="pending"
    :title="saving ? t('Перенос в корзину Windows') : t('Переместить оригиналы в корзину Windows?')"
    :busy="busy"
    @close="!busy && (pending = null)"
  >
    <div class="modal-body">
      <p>{{ fileCount(pending.length) }} · {{ bytes(pending) }}</p>
      <p class="modal-note">
        {{ t('Файлы исчезнут из исходных папок. Если они в OneDrive, удаление синхронизируется на других устройствах.') }}
      </p>
      <p v-if="stopping && saving" class="modal-note">{{ t('Остановимся после текущей группы файлов.') }}</p>
      <div v-if="saving" role="status" class="recycle-progress">
        <progress :value="processed" :max="pending.length" :aria-label="t('Обработано файлов')" />
        <span>{{ processed.toLocaleString(locale) }} {{ t('из') }} {{ pending.length.toLocaleString(locale) }}</span>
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
      <button v-if="saving" class="subtle-button" :disabled="stopping" @click="stopping = true">
        {{ stopping ? t('Останавливаем…') : t('Остановить') }}
      </button>
      <button v-else class="subtle-button" @click="pending = null">{{ t('Отмена') }}</button>
      <button v-if="!saving" class="primary-button" :disabled="busy" @click="send('recycle')">
        {{
          t('Переместить в корзину') + (pending.length > 1 ? ' · ' + pending.length : '')
        }}
      </button>
    </footer>
  </Modal>
</template>
