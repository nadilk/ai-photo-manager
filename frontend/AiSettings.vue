<script setup>
import { onMounted, ref } from 'vue';
import Modal from './Modal.vue';
import { api } from './library.js';

defineProps({ desktop: Boolean, model: String, embedded: Boolean, paused: Boolean });
const emit = defineEmits(['close', 'saved', 'model']);
const value = ref('');
const original = ref(null);
const saving = ref(false);
const error = ref('');
onMounted(async () => {
  try {
    const { prompt } = await api('/settings/prompt');
    value.value = original.value = prompt;
  } catch (e) {
    error.value = e.message;
  }
});
async function save() {
  if (saving.value || original.value === null || value.value.trim() === original.value) return;
  error.value = '';
  saving.value = true;
  try {
    const result = await api('/settings/prompt', { method: 'PUT', body: { prompt: value.value } });
    emit('saved', result);
  } catch (e) {
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <Modal title="Настройки ИИ" @close="emit('close')">
    <form @submit.prevent="save">
      <div class="modal-body">
        <div class="model-row">
          <span
            ><strong>{{ model }}</strong
            ><small>{{ embedded ? 'Встроенная модель' : 'Ollama' }}</small></span
          >
          <button v-if="desktop" type="button" class="subtle-button" @click="emit('model')">
            Сменить модель
          </button>
        </div>
        <label for="personal-prompt">Личный промпт</label>
        <p class="modal-note" id="prompt-help">
          Какие кадры предлагать на удаление, а какие оставлять? Модель сверит пожелания с
          описаниями фото и видео.
        </p>
        <textarea
          id="personal-prompt"
          class="full-input"
          v-model="value"
          maxlength="1500"
          rows="6"
          :disabled="saving || original === null"
          aria-describedby="prompt-help"
          placeholder="Например, предлагай на удаление фото ценников. Оставляй снимки с концертов, даже если они тёмные."
        />
        <div class="counter">
          <button
            type="button"
            class="text-button"
            :disabled="saving || !value"
            @click="value = ''"
          >
            Очистить
          </button>
          <span>{{ value.length }} / 1 500</span>
        </div>
        <p class="modal-note">
          Действует на всю библиотеку.
          {{ paused ? 'Проверка начнётся после снятия паузы.' : '' }} Приватность и ваши решения
          сохранятся. Файлы удаляете только вы.
        </p>
        <p v-if="error" role="alert" class="error-box">{{ error }}</p>
      </div>
      <footer class="modal-footer">
        <button class="subtle-button" type="button" @click="emit('close')">Отмена</button>
        <button
          class="primary-button"
          :disabled="saving || original === null || original === value.trim()"
        >
          Сохранить
        </button>
      </footer>
    </form>
  </Modal>
</template>
<style scoped>
.model-row,
.counter {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.model-row {
  padding-bottom: 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
}
.model-row small {
  display: block;
  font-size: 12px;
  margin-top: 4px;
  color: var(--muted);
}
label {
  display: block;
  font-size: 14px;
  margin-bottom: 6px;
  font-weight: 600;
}
textarea.full-input {
  display: block;
  margin-top: 10px;
  resize: vertical;
  min-height: 110px;
  max-height: 40vh;
  font: inherit;
  font-size: 14px;
  line-height: 1.55;
  color: inherit;
  padding: 12px;
}
textarea:focus {
  outline: 1px solid var(--accent);
}
.counter {
  margin: 4px 0 10px;
  font-size: 12px;
  color: var(--muted);
}
.counter .text-button {
  padding: 4px 0;
  font-size: 12px;
}
</style>
