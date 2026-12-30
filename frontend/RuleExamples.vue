<script setup>
import { computed, ref, watch } from 'vue';
import { ChevronLeft, ChevronRight, Expand, Video } from 'lucide-vue-next';
import { t } from './i18n.js';
import { image } from './library.js';
import Modal from './Modal.vue';

const props = defineProps({ rows: { type: Array, required: true } });
const selected = ref(null);
const failed = ref(false);
const index = computed(() => props.rows.findIndex(row => row.id === selected.value));
const current = computed(() => props.rows[index.value]);
const action = row => row.change === 'add' ? t('На разбор') : t('Снять с разбора');

// A refreshed preview may drop a newly private example or reorder the list.
// Never silently switch to a different file or reopen it when it reappears.
watch(() => current.value && image(current.value, 'preview'), url => {
  failed.value = false;
  if (!url) selected.value = null;
});
function step(offset) {
  const row = props.rows[index.value + offset];
  if (row) selected.value = row.id;
}
</script>

<template>
  <ul class="rule-examples" :aria-label="t('Примеры изменений')">
    <li v-for="row in rows" :key="row.id">
      <button type="button" aria-haspopup="dialog" @click="selected = row.id">
        <img :src="image(row)" alt="" width="56" height="48" loading="lazy" />
        <span class="caption">
          <strong :class="row.change">{{ action(row) }}</strong>
          <span class="filename" :title="row.name">
            <Video v-if="row.kind === 'video'" :size="14" :aria-label="t('Видео')" />
            {{ row.name }}
          </span>
        </span>
        <Expand :size="15" aria-hidden="true" />
      </button>
    </li>
  </ul>
  <Modal v-if="current" wide :title="t('Примеры изменений')" @close="selected = null"
    @keydown.left.prevent="step(-1)" @keydown.right.prevent="step(1)">
    <div class="example-image">
      <span v-if="failed" role="alert">{{ t('Превью недоступно.') }}</span>
      <img v-else :key="current.id" :src="image(current, 'preview')" :alt="current.name" @error="failed = true" />
    </div>
    <div class="example-nav">
      <button class="icon-button" :disabled="index === 0" :aria-label="t('Предыдущий снимок')" @click="step(-1)">
        <ChevronLeft :size="20" />
      </button>
      <span class="caption" aria-live="polite">
        <strong :class="current.change">{{ action(current) }}</strong> · {{ index + 1 }} / {{ rows.length }}
        <span class="filename" :title="current.name">{{ current.name }}</span>
      </span>
      <button class="icon-button" :disabled="index === rows.length - 1" :aria-label="t('Следующий снимок')" @click="step(1)">
        <ChevronRight :size="20" />
      </button>
    </div>
  </Modal>
</template>

<style scoped>
.rule-examples {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: 10px;
  margin: 16px 0;
  padding: 0;
  list-style: none;
}
.rule-examples button, .example-nav {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  font-size: 13px;
}
.rule-examples button {
  width: 100%;
  text-align: left;
  color: var(--muted);
  background: var(--raised);
  border-radius: 8px;
  border: 1px solid transparent;
}
.rule-examples button:hover { border-color: var(--accent); }
.rule-examples img { flex: none; object-fit: contain; background: #101115; border-radius: 5px; }
.caption { flex: 1; min-width: 0; }
.filename { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--muted); margin-top: 3px; }
.add { color: var(--accent); }
.remove { color: var(--green); }
.example-image { display: grid; place-items: center; background: #101115; height: min(68dvh, 760px); }
.example-image img { width: 100%; height: 100%; object-fit: contain; min-height: 0; min-width: 0; }
.example-nav { text-align: center; }
</style>
