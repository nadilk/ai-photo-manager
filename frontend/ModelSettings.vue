<script setup>
import { t } from './i18n.js';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Check, RefreshCw, HardDrive, Cpu } from 'lucide-vue-next';
import { api } from './library.js';

const props = defineProps({ desktop: Boolean, active: String, model: String, issue: String });
const emit = defineEmits(['updated']);
const state = ref({ choices: [] });
const selected = ref('');
const error = ref('');
const sending = ref(false);
const selectedOption = computed(() => state.value.choices.find((c) => c.id === selected.value));
const activeId = computed(() => state.value.active || props.active);
const busy = computed(() => sending.value || state.value.busy);
const action = computed(() => {
  const option = selectedOption.value;
  if (option?.setup) return option.download ? t('Скачать и подключить') : t('Скопировать и подключить');
  return option?.id === activeId.value ? t('Проверить модель') : t('Использовать модель');
});
let timer,
  closed = false;
async function request(command) {
  if (sending.value || closed) return;
  clearTimeout(timer);
  sending.value = true;
  error.value = '';
  try {
    const previous = state.value;
    const next = await api('/settings/models', command ? { method: 'POST', body: command } : {});
    if (closed) return;
    state.value = next;
    if (next.busy) {
      selected.value = next.target || selected.value;
      timer = setTimeout(() => request(), 500);
    } else {
      selected.value = next.choices.some((c) => c.id === next.active) ? next.active : '';
      if (previous.target || command?.action === 'apply') emit('updated');
    }
  } catch (e) {
    error.value = e.message;
    state.value = { choices: [] };
  } finally {
    sending.value = false;
  }
}
async function reload() {
  if (!props.desktop) return;
  await request();
  if (!closed && !state.value.busy && !error.value) await request({ action: 'inspect' });
}
onMounted(reload);
onBeforeUnmount(() => {
  closed = true;
  clearTimeout(timer);
});
</script>

<template>
  <section class="settings-section">
    <header>
      <h2>{{ t('Модель анализа') }}</h2>
      <button v-if="desktop" type="button" class="text-button" :disabled="busy" @click="reload">
        <RefreshCw :size="14" /> {{ t('Обновить список') }}
      </button>
    </header>
    <p v-if="!desktop">{{ model }} {{ t('· Модель задана при запуске сервера.') }}</p>
    <template v-else>
      <p>{{ t('Фото и видео обрабатываются на этом компьютере. Смена модели сохранит готовые оценки.') }}</p>
      <p v-if="issue" role="alert" class="error-box">{{ issue }}</p>
      <div
        v-if="state.choices.length"
        class="choices"
        role="radiogroup"
        :aria-label="t('Модель анализа')"
      >
        <label
          v-for="option in state.choices"
          :key="option.id"
          :class="{ chosen: selected === option.id }"
        >
          <input type="radio" name="model" v-model="selected" :value="option.id" :disabled="busy" />
          <component :is="option.embedded ? Cpu : HardDrive" :size="20" />
          <span class="choice-copy">
            <strong>{{ option.name }}</strong>
            <small>{{ option.embedded ? t('Встроенная · рекомендуется') : t('Системная Ollama') }}</small>
          </span>
          <span v-if="option.id === activeId && !option.setup" class="current"
            ><Check :size="14" /> {{ t('Активна') }}</span
          >
        </label>
      </div>
      <p v-if="!busy && !selectedOption && state.choices.length" role="alert">
        {{ t('Текущая модель недоступна. Выберите другую или восстановите её в Ollama.') }}
      </p>
      <p v-if="state.choices.length === 1 && !issue && !busy">
        {{ t('В системной Ollama не найдено других совместимых моделей.') }}
      </p>
      <p v-if="selectedOption?.setup" class="plan">{{ selectedOption.summary }}</p>
      <p v-if="selectedOption?.blocked" role="alert" class="error-box">
        {{ t('Недостаточно места на диске.') }}
      </p>
      <p v-if="error || state.error" role="alert" class="error-box">{{ error || state.error }}</p>
      <div v-if="state.busy" class="running" role="status">
        <span>{{ state.stage || t('Проверяем модели…') }}</span>
        <progress
          v-if="state.percent >= 0"
          :value="state.percent"
          max="100"
          :aria-label="state.stage"
        />
        <button
          v-if="state.target"
          class="subtle-button"
          :disabled="state.cancelling || sending"
          @click="request({ action: 'cancel' })"
        >
          {{ t('Отменить') }}
        </button>
      </div>
      <div v-else-if="selectedOption" class="settings-actions">
        <span role="status">{{ selected === activeId ? state.message : '' }}</span>
        <button
          :class="
            selected === activeId && !selectedOption.setup ? 'subtle-button' : 'primary-button'
          "
          :disabled="busy || selectedOption.blocked"
          @click="request({ action: 'apply', id: selected, revision: state.revision })"
        >
          {{ action }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.choices {
  display: grid;
  gap: 8px;
  margin: 18px 0 12px;
}
.choices label {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 15px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  cursor: pointer;
  font-size: 14px;
}
.choices label:hover {
  border-color: var(--quiet);
}
.choices label.chosen {
  border-color: #b79152;
  background: #27231e;
}
.choices input {
  accent-color: var(--accent);
  margin: 0;
  width: 16px;
  height: 16px;
}
.choice-copy {
  flex: 1;
}
.choice-copy small {
  display: block;
  margin-top: 3px;
  color: var(--muted);
  font-size: 12px;
}
.current {
  color: var(--green);
  font-size: 12px;
  display: flex;
  gap: 4px;
}
.plan {
  white-space: pre-line;
}
.running {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 14px;
}
.running progress {
  accent-color: var(--accent);
  flex: 1;
}
@media (max-width: 560px) {
  .choices label {
    padding: 12px;
    gap: 9px;
  }
  .choices label > svg {
    display: none;
  }
}
</style>
