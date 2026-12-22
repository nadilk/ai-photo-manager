<script setup>
import { t } from './i18n.js';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Check, RefreshCw, HardDrive, Cpu } from 'lucide-vue-next';
import { api } from './library.js';

const props = defineProps({ desktop: Boolean, model: String, issue: String });
const emit = defineEmits(['updated']);
const state = ref({ choices: [] });
const selected = ref('');
const error = ref('');
const sending = ref(false);
const selectedOption = computed(() => state.value.choices.find((c) => c.id === selected.value));
const activeId = computed(() => state.value.active);
const confirm = ref('');
const builtInOnly = computed(() => state.value.choices.every(c => c.embedded));
const size = option => (option.size / 1e9).toLocaleString(document.documentElement.lang, {
  maximumFractionDigits: 1,
}) + ' ' + t('ГБ');
function manage() {
  return request({ action: confirm.value, id: selected.value, revision: state.value.revision });
}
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
  confirm.value = '';
  try {
    const previous = state.value;
    const next = await api('/settings/models', command ? { method: 'POST', body: command } : {});
    if (closed) return;
    state.value = next;
    if (next.busy) {
      selected.value = next.target || selected.value;
      timer = setTimeout(() => request(), 500);
    } else {
      const id = command?.id || previous.target || next.active;
      selected.value = next.choices.some(c => c.id === id) ? id : '';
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
          <input type="radio" name="model" v-model="selected" :value="option.id" :disabled="busy" @change="confirm = ''" />
          <component :is="option.embedded ? Cpu : HardDrive" :size="20" />
          <span class="choice-copy">
            <strong>{{ option.name }}</strong>
            <small v-if="option.embedded">
              {{ t('Встроенная') }} · {{ option.installed ? t('Установлена') : size(option) }}
            </small>
            <small v-else>{{ t('Системная Ollama') }}</small>
          </span>
          <span v-if="option.id === activeId && !option.setup" class="current"
            ><Check :size="14" /> {{ t('Активна') }}</span
          >
        </label>
      </div>
      <p v-if="!busy && !selectedOption && state.choices.length" role="alert">
        {{ t('Текущая модель недоступна. Выберите другую или восстановите её в Ollama.') }}
      </p>
      <p v-if="state.choices.length && builtInOnly && !issue && !busy">
        {{ t('В системной Ollama не найдено других совместимых моделей.') }}
      </p>
      <p v-if="selectedOption?.setup" class="plan">{{ selectedOption.summary }}</p>
      <p v-if="selectedOption?.blocked" role="alert" class="error-box">
        {{ t('Недостаточно места на диске.') }}
      </p>
      <p v-if="selectedOption?.installed && !selectedOption.setup && !selectedOption.canDownload">
        {{ t('Для повторной загрузки освободите место под ещё одну копию модели.') }}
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
          v-if="state.target && state.action !== 'remove'"
          class="subtle-button"
          :disabled="state.cancelling || sending"
          @click="request({ action: 'cancel' })"
        >
          {{ t('Отменить') }}
        </button>
      </div>
      <div v-else-if="confirm && selectedOption" class="confirm-model" role="group">
        <strong>{{ confirm === 'remove' ? t('Удалить встроенную модель?') : t('Скачать модель заново?') }}</strong>
        <p>
          {{ selectedOption.name }} · {{ size(selectedOption) }}
          <br />
          <template v-if="confirm === 'remove'">
            {{ t('Удалится только копия приложения. Системная Ollama, снимки и оценки сохранятся.') }}
            <template v-if="selected === activeId">
              {{ t('Анализ продолжится, когда вы подключите модель.') }}
            </template>
          </template>
          <template v-else>
            {{ t('Программа скачает новую копию из Ollama. Текущая останется на месте до проверки загрузки.') }}
          </template>
        </p>
        <div class="settings-actions">
          <button class="subtle-button" @click="confirm = ''">{{ t('Отмена') }}</button>
          <button :class="confirm === 'remove' ? 'subtle-button remove-model' : 'primary-button'" @click="manage">
            {{ confirm === 'remove' ? t('Удалить модель') : t('Начать загрузку') }}
          </button>
        </div>
      </div>
      <div v-else-if="selectedOption" class="settings-actions">
        <span role="status" v-if="state.message">{{ state.message }}</span>
        <template v-if="selectedOption.embedded && selectedOption.installed">
          <button class="text-button remove-model" :disabled="busy" @click="confirm = 'remove'">
            {{ t('Удалить') }}
          </button>
          <button class="subtle-button" :disabled="busy || !selectedOption.canDownload" @click="confirm = 'redownload'">
            {{ t('Скачать заново') }}
          </button>
        </template>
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
.confirm-model {
  padding: 16px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
}
.settings-actions .remove-model {
  color: #ffb2ad;
}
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
