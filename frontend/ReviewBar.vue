<script setup>
import { ref, computed } from 'vue';
import { Check, Archive, Trash2, Undo2, Copy, Focus, Wrench } from 'lucide-vue-next';
import { api, image, count, fileCount, formatBytes } from './library.js';
import Modal from './Modal.vue';
const props = defineProps({
  view: String,
  photos: Array,
  selection: Array,
  reason: String,
  stats: Object,
});
const emit = defineEmits(['reason', 'selection', 'complete']);
const privateView = computed(() => props.view.startsWith('private'));
const discarded = computed(() => props.view.endsWith('discarded'));
const series = computed(() => props.view === 'series');
const candidates = computed(() =>
  props.photos
    .filter((p) => !p.favourite && (!series.value || (!p.series_pick && p.decision !== 'keep')))
    .slice(0, 72),
);
const labels = [
  ['copies', 'Точные копии', Copy],
  ['quality', 'Дефекты', Focus],
  ['utility', 'Временные', Wrench],
];
const chosen = computed(() => props.photos.filter((p) => props.selection.includes(p.id)));
const pending = ref(null);
const busy = ref(false);
const error = ref('');
const bytes = (list) => formatBytes(list.reduce((n, p) => n + p.size, 0));
const summary = (key) => props.stats.breakdown?.find((r) => r.reason === key) || { n: 0, bytes: 0 };
async function send(action) {
  if (busy.value) return;
  const list = pending.value || chosen.value;
  busy.value = true;
  error.value = '';
  try {
    const items = list.map(({ id, size, modified, decision }) => ({
      id,
      size,
      modified,
      decision,
    }));
    const result = await api('/review' + (privateView.value ? '?access=private' : ''), {
      method: 'POST',
      body: { items, action, confirm: action === 'recycle' ? 'windows-recycle' : undefined },
    });
    pending.value = null;
    const message = {
      recycle: 'В корзине',
      discard: 'Отложено',
      keep: 'Оставлено',
      restore: 'Возвращено',
    }[action];
    emit(
      'complete',
      message +
        ' · ' +
        result.changed +
        (result.failed?.length ? ' · Не удалось переместить ' + result.failed.length : ''),
    );
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div v-if="view === 'review'" class="reason-grid">
    <button
      v-for="[key, title, icon] in labels"
      :key="key"
      :aria-pressed="reason === key"
      @click="emit('reason', reason === key ? '' : key)"
    >
      <component :is="icon" :size="19" /><span
        >{{ title }}<small>{{ formatBytes(summary(key).bytes) }}</small></span
      ><strong>{{ count(summary(key).n) }}</strong>
    </button>
  </div>
  <div v-if="photos.length" class="batch-tools">
    <button
      class="subtle-button"
      :disabled="!chosen.length && !candidates.length"
      @click="emit('selection', chosen.length ? [] : candidates.map((p) => p.id))"
    >
      {{
        chosen.length
          ? 'Снять выбор'
          : (series ? 'Выбрать остальные · ' : 'Выбрать ') + candidates.length
      }}
    </button>
    <template v-if="chosen.length">
      <strong>{{ chosen.length }} · {{ bytes(chosen) }}</strong>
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
    <span v-else class="modal-note">{{
      series
        ? 'Лучшие варианты, избранное и уже оставленные кадры пропускаются'
        : discarded
          ? 'Отметьте файлы для возврата или удаления'
          : 'Откройте кадр или отметьте несколько галочкой'
    }}</span>
  </div>
  <p v-if="error && !pending" class="error-box">{{ error }}</p>
  <Modal
    v-if="pending"
    title="Переместить оригиналы в корзину Windows?"
    @close="!busy && (pending = null)"
  >
    <div class="modal-body">
      <p>{{ fileCount(pending.length) }} · {{ bytes(pending) }}</p>
      <p class="modal-note">
        Файлы исчезнут из исходных папок. OneDrive синхронизирует удаление на других устройствах.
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
