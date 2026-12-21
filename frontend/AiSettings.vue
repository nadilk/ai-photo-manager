<script setup>
import { ref, onMounted, computed } from 'vue';
import { api } from './library.js';
import ModelSettings from './ModelSettings.vue';

defineProps({ stats: Object, model: String });
const draft = defineModel('draft');
const emit = defineEmits(['saved', 'updated']);
const original = ref(null);
const saving = ref(false);
const error = ref('');
const dirty = computed(
  () => original.value !== null && (draft.value ?? '').trim() !== original.value,
);

async function load() {
  error.value = '';
  try {
    const { prompt } = await api('/settings/prompt');
    if (draft.value == null) draft.value = prompt;
    original.value = prompt;
  } catch (e) {
    error.value = e.message;
  }
}
onMounted(load);
async function save() {
  if (saving.value || !dirty.value) return;
  error.value = '';
  saving.value = true;
  try {
    const result = await api('/settings/prompt', { method: 'PUT', body: { prompt: draft.value } });
    draft.value = original.value = result.prompt;
    emit('saved', result);
  } catch (e) {
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="settings-page">
    <ModelSettings
      v-if="stats.desktop != null"
      :desktop="stats.desktop"
      :model="model"
      :active="stats.embedded ? 'embedded' : stats.selectedModel"
      :issue="stats.modelProblem ? stats.issue : ''"
      @updated="emit('updated')"
    />
    <form class="settings-section" @submit.prevent="save">
      <header>
        <h2><label for="personal-prompt">Личный промпт</label></h2>
      </header>
      <p id="prompt-help">
        Какие кадры предлагать на удаление, а какие оставлять? Правило применяется ко всей
        библиотеке. Ваши решения и приватность сохранятся.
      </p>
      <textarea
        id="personal-prompt"
        class="full-input"
        v-model="draft"
        maxlength="1500"
        rows="5"
        :disabled="saving || original === null"
        aria-describedby="prompt-help"
        placeholder="Например, предлагай на удаление фото показаний счётчиков. Оставляй снимки с концертов, даже если они тёмные."
      />
      <div class="counter">
        <button type="button" class="text-button" :disabled="saving || !draft" @click="draft = ''">
          Очистить
        </button>
        <span>{{ draft?.length || 0 }} / 1 500</span>
      </div>
      <p v-if="stats.paused">Проверка начнётся после снятия паузы.</p>
      <p v-if="error" class="error-box" role="alert">
        {{ error }}
        <button v-if="original === null" type="button" class="text-button" @click="load">
          Повторить
        </button>
      </p>
      <div class="settings-actions">
        <span v-if="dirty" class="unsaved" role="status">Есть несохранённые изменения</span>
        <button
          type="button"
          v-if="dirty"
          class="subtle-button"
          :disabled="saving"
          @click="draft = original"
        >
          Отменить
        </button>
        <button class="primary-button" :disabled="saving || !dirty">
          {{ saving ? 'Сохраняем…' : 'Сохранить правило' }}
        </button>
      </div>
    </form>
  </div>
</template>

<style>
.settings-page {
  max-width: 780px;
  margin-bottom: 32px;
}
.settings-section + .settings-section {
  border-top: 1px solid var(--line);
  padding-top: 25px;
  margin-top: 28px;
}
.settings-section header,
.settings-actions,
.settings-section .counter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 9px;
  flex-wrap: wrap;
}
.settings-section h2 {
  font-size: 19px;
  margin: 0;
  letter-spacing: -0.35px;
}
.settings-section p {
  color: var(--muted);
  font-size: 14px;
  line-height: 1.55;
  margin: 9px 0 15px;
}
.settings-section p.error-box {
  color: #ffb2ad;
}
.settings-actions {
  justify-content: flex-end;
  margin-top: 14px;
}
.settings-actions span {
  margin-right: auto;
  font-size: 13px;
  color: var(--green);
}
.settings-actions span.unsaved {
  color: var(--accent);
}
.settings-section textarea.full-input {
  display: block;
  width: 100%;
  min-height: 115px;
  resize: vertical;
  max-height: 50vh;
  font: inherit;
  font-size: 14px;
  line-height: 1.55;
  color: inherit;
  padding: 12px;
}
.settings-section textarea:focus {
  outline: 1px solid var(--accent);
}
.settings-section .counter {
  color: var(--muted);
  font-size: 12px;
  margin: 5px 0;
}
.settings-section .counter .text-button {
  padding: 4px 0;
  font-size: 12px;
}
</style>
