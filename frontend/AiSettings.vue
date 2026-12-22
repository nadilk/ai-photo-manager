<script setup>
import { t, locale } from './i18n.js';
import { ref, onMounted, computed, watch } from 'vue';
import { api } from './library.js';
import ModelSettings from './ModelSettings.vue';

const props = defineProps({ stats: Object, model: String });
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
const learning = ref(null);
const learningBusy = ref(false);
const learningError = ref('');
async function updateLearning(enabled) {
  learningBusy.value = true;
  learningError.value = '';
  try {
    const change = typeof enabled === 'boolean';
    learning.value = await api('/settings/learning',
      change ? { method: 'PUT', body: { enabled } } : {});
    if (change) emit('updated');
  } catch (e) {
    learningError.value = e.message;
  } finally {
    learningBusy.value = false;
  }
}
onMounted(() => updateLearning());
watch(() => props.stats.review, () => {
  if (!learningBusy.value) updateLearning();
});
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
async function changeLanguage(event) {
  const field = event.target;
  field.disabled = true;
  try {
    await api('/settings/language', { method: 'PUT', body: { language: field.value } });
    if (import.meta.env.DEV) localStorage.setItem('apm-dev-language', field.value);
    location.reload();
  } catch (e) {
    field.value = locale;
    field.disabled = false;
    error.value = e.message;
  }
}
</script>

<template>
  <div class="settings-page">
    <section class="settings-section">
      <header>
        <h2><label for="language">{{ t('Язык') }} · {{ locale === 'ru' ? 'Language' : 'Язык' }}</label></h2>
        <select id="language" :value="locale" :disabled="dirty || saving" @change="changeLanguage">
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </header>
      <p>{{ t('Интерфейс и новые описания. Сохранённые записи останутся на прежнем языке.') }}</p>
    </section>
    <ModelSettings
      v-if="stats.desktop != null"
      :desktop="stats.desktop"
      :model="model"
      :active="stats.embedded ? 'embedded' : stats.selectedModel"
      :issue="stats.modelProblem ? stats.issue : ''"
      @updated="emit('updated')"
    />
    <section class="settings-section">
      <header>
        <h2><label for="learn-review">{{ t('Учитывать мои решения') }}</label></h2>
        <input id="learn-review" type="checkbox" role="switch" :disabled="!learning || learningBusy"
          :checked="learning?.enabled" @change="updateLearning($event.target.checked)" />
      </header>
      <p>{{ t('«Оставить» и «На удаление» в ленте и на разборе помогают подобрать похожие фото и видео. Отметка на удаление весит вдвое меньше, чем перенос в корзину. Оценки и оригиналы сохраняются.') }}</p>
      <template v-if="learning?.enabled">
        <p v-if="learning.kept + learning.marked + learning.recycled" role="status">
          {{ t('Оставлено') }} {{ learning.kept }} {{ t('· На удаление') }} {{ learning.marked }} {{ t('· В корзине') }} {{ learning.recycled }}
        </p>
        <p v-if="learning.added || learning.spared">
          {{ t('Дополнительно на разборе') }} {{ learning.added }} {{ t('· Снято с разбора') }} {{ learning.spared }}
        </p>
        <p v-else>{{ t('Пока действует обычный отбор. Нужны похожие решения минимум за пять разных дней съёмки.') }}</p>
      </template>
      <p v-else-if="learning">{{ t('Обычный отбор. Новые примеры не собираются. Прежние решения можно снова учесть.') }}</p>
      <details>
        <summary>{{ t('Как меняются рекомендации') }}</summary>
        <p>{{ t('Приложение сравнивает тему, сюжет, назначение, резкость, свет, композицию, момент и дефекты. Кадры из серий сравниваются отдельно. Каждый день съёмки даёт максимум один голос. Для изменения рекомендации нужно пять голосов и согласие от 80%.') }}</p>
        <p>{{ t('Массовые действия, точные копии и приватные файлы исключены. Отмена решения убирает его вклад. Личный промпт и ручной выбор важнее рекомендаций. Всё обрабатывается на этом компьютере.') }}</p>
      </details>
      <p v-if="learningError" class="error-box" role="alert">
        {{ learningError }}
        <button class="text-button" @click="updateLearning()">{{ t('Повторить') }}</button>
      </p>
    </section>
    <form class="settings-section" @submit.prevent="save">
      <header>
        <h2><label for="personal-prompt">{{ t('Личный промпт') }}</label></h2>
      </header>
      <p id="prompt-help">
        {{ t('Какие кадры предлагать на удаление, а какие оставлять? Правило применяется ко всей библиотеке. Ваши решения и приватность сохранятся.') }}
      </p>
      <textarea
        id="personal-prompt"
        class="full-input"
        v-model="draft"
        maxlength="1500"
        rows="5"
        :disabled="saving || original === null"
        aria-describedby="prompt-help"
        :placeholder="t('Например, предлагай на удаление фото показаний счётчиков. Оставляй снимки с концертов, даже если они тёмные.')"
      />
      <div class="counter">
        <button type="button" class="text-button" :disabled="saving || !draft" @click="draft = ''">
          {{ t('Очистить') }}
        </button>
        <span>{{ draft?.length || 0 }} / 1 500</span>
      </div>
      <p v-if="stats.paused">{{ t('Проверка начнётся после снятия паузы.') }}</p>
      <p v-if="error" class="error-box" role="alert">
        {{ error }}
        <button v-if="original === null" type="button" class="text-button" @click="load">
          {{ t('Повторить') }}
        </button>
      </p>
      <div class="settings-actions">
        <span v-if="dirty" class="unsaved" role="status">{{ t('Есть несохранённые изменения') }}</span>
        <button
          type="button"
          v-if="dirty"
          class="subtle-button"
          :disabled="saving"
          @click="draft = original"
        >
          {{ t('Отменить') }}
        </button>
        <button class="primary-button" :disabled="saving || !dirty">
          {{ saving ? t('Сохраняем…') : t('Сохранить правило') }}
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
#learn-review {
  width: 22px;
  height: 22px;
  accent-color: var(--accent);
  cursor: pointer;
}
.settings-section summary {
  font-size: 14px;
  cursor: pointer;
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
.settings-section select {
  font: inherit;
  background: var(--surface);
  color: inherit;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 7px 12px;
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
