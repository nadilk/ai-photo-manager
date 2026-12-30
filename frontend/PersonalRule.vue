<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ruleMedia } from '../shared/rule-media.js';
import { Eye } from 'lucide-vue-next';
import { t } from './i18n.js';
import { api, count } from './library.js';
import Modal from './Modal.vue';
import RulePreview from './RulePreview.vue';

const props = defineProps({ stats: Object });
const emit = defineEmits(['saved', 'updated']);
// Keep only user edits across navigation. A clean form always follows the server.
const draft = defineModel('draft');
const busy = defineModel('busy');
const current = ref(null);
const preview = ref(null);
const sampleSize = ref(150);
const dialog = ref('');
const error = ref('');
const loadError = ref('');
const promptUrl = '/settings/prompt';
const previewUrl = promptUrl + '/preview';
let request = 0;
onBeforeUnmount(() => request++);

const form = computed(() => draft.value ?? current.value ?? { prompt: '', visual: true });
function matches(a, b) {
  return a?.prompt.trim() === b?.prompt && (!b?.prompt || a.visual === b.visual);
}
const dirty = computed(() => current.value && !matches(form.value, current.value));
const outdated = computed(() => dirty.value && draft.value?.revision !== current.value.revision);
const locked = computed(() => busy.value || !current.value || !!loadError.value);
function edit(change) {
  const { prompt, visual, revision } = { ...form.value, ...change };
  draft.value = prompt === current.value.prompt && visual === current.value.visual
    ? null : { prompt, visual, revision };
}
// Counts in /status are live. Don't mix them with an older or newer rule.
const coverage = computed(() => {
  const s = props.stats;
  if (s.personalRevision !== current.value?.revision || s.personalEligible == null)
    return current.value;
  return { total: s.personalEligible, checked: s.personalChecked,
    skipped: s.personalSkipped, pending: s.personalPending, scope: s.personalScope };
});

async function sync(force = false) {
  if (busy.value) return;
  const s = props.stats;
  const reload = force || !current.value || current.value.revision !== s.personalRevision;
  const id = ++request;
  if (!reload && !s.personalPreviewId && !preview.value && !loadError.value) return;
  // The status stream carries progress. Fetch examples only when the run
  // finishes, when the library changes afterwards or when switching runs.
  if (!reload && !loadError.value && preview.value && preview.value.id === s.personalPreviewId &&
      !s.personalPreviewReady) {
    Object.assign(preview.value, { done: s.personalPreviewDone, total: s.personalPreviewTotal,
      issue: s.personalPreviewIssue, ready: false });
    return;
  }
  try {
    const [rule, result] = await Promise.all([
      reload ? api(promptUrl) : current.value,
      api(previewUrl),
    ]);
    if (id !== request) return;
    if (rule.revision !== current.value?.revision || result.preview?.id !== preview.value?.id)
      dialog.value = '';
    current.value = rule;
    preview.value = result.preview;
    if (draft.value && matches(draft.value, rule) && rule.prompt) draft.value = null;
    loadError.value = '';
  } catch (e) {
    if (id === request) loadError.value = e.message;
  }
}
watch(() => props.stats, () => sync(), { immediate: true });

async function submit(action) {
  if (locked.value || (outdated.value && !preview.value)) return;
  const active = preview.value;
  if (action === 'apply' && (!active?.ready || active.limit)) return;
  const { prompt, visual, revision } = active ?? form.value;
  const id = ++request;
  busy.value = true;
  dialog.value = '';
  error.value = '';
  try {
    if (['preview', 'expand', 'cancel'].includes(action)) {
      const body = active
        ? { action, id: active.id, revision }
        : { prompt, visual, revision, limit: sampleSize.value || undefined };
      const result = await api(previewUrl, { method: 'POST', body });
      if (id !== request) return;
      preview.value = result.preview;
      if (action === 'cancel' && !draft.value && !matches(active, current.value))
        draft.value = { prompt, visual, revision };
    } else {
      const result = await api(promptUrl, { method: 'PUT',
        body: { prompt, visual, revision, action, id: active?.id } });
      if (id !== request) return;
      current.value = result;
      preview.value = null;
      if (!active || matches(draft.value, result)) draft.value = null;
      if (action !== 'stop' && action !== 'resume') return emit('saved', result);
    }
    emit('updated');
  } catch (e) {
    if (id === request) {
      error.value = e.message;
      emit('updated');
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section id="personal-rule" class="settings-section" tabindex="-1">
    <header>
      <h2>{{ t('Мои правила отбора') }}</h2>
    </header>
    <p v-if="loadError" class="error-box" role="alert">
      {{ loadError }}
      <button class="text-button" @click="sync(true)">{{ t('Повторить') }}</button>
    </p>
    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <RulePreview
      v-if="preview && !loadError"
      :preview="preview"
      :paused="stats.paused"
      :delayed="stats.personalDelayed"
      :busy="locked"
      @cancel="dialog = 'cancel'"
      @expand="submit('expand')"
      @apply="submit('apply')"
    />
    <p v-if="preview && dirty && !matches(draft, preview)">
      {{ t('В этой вкладке есть другой черновик. Он сохранится до конца предпросмотра.') }}
    </p>
    <div v-if="current?.prompt && coverage.total != null" class="rule-coverage">
      <div class="rule-row">
        <strong>{{ t('Действующее правило') }}</strong>
        <span role="status">{{ t('Проверено') }} <b>{{ count(coverage.checked) }}</b> {{ t('из') }} {{ count(coverage.total) }}</span>
      </div>
      <progress v-if="coverage.total" :aria-label="t('Проверка по вашему правилу')"
        :value="coverage.checked" :max="coverage.total" />
      <div class="rule-row">
        <span>{{ t('Ожидают проверки') }} · {{ count(coverage.pending) }}</span>
        <span v-if="coverage.skipped">{{ t('Вне очереди') }} · {{ count(coverage.skipped) }}</span>
      </div>
      <p v-if="(!preview || preview.ready) && stats.personalDelayed" role="status">
        {{ t('Из них ждут повторной попытки') }} · {{ count(stats.personalDelayed) }}
      </p>
      <p v-if="coverage.scope === 'new'">{{ t('Правило действует только для новых файлов. Старые можно проверить отдельно.') }}</p>
      <p v-else-if="coverage.scope === 'stopped'">{{ t('Проверка остановлена. Готовые результаты сохранены. Новые файлы будут проверяться по правилу.') }}</p>
      <p v-if="coverage.pending && preview && !preview.ready">{{ t('Сначала завершим предпросмотр.') }}</p>
      <p v-else-if="stats.paused && coverage.pending">{{ t('Проверка начнётся после снятия паузы.') }}</p>
      <template v-if="!dirty && !preview">
        <button v-if="coverage.skipped"
          class="subtle-button" :disabled="locked" @click="submit('resume')">
          {{ t('Проверить оставшиеся файлы') }}
        </button>
        <button v-else-if="coverage.pending" class="subtle-button" :disabled="locked" @click="submit('stop')">
          {{ t('Остановить повторную проверку') }}
        </button>
      </template>
      <details v-if="dirty || preview">
        <summary>{{ t('Показать действующее правило') }}</summary>
        <p class="rule-text">{{ current.prompt }}</p>
      </details>
    </div>
    <form v-if="!preview" @submit.prevent="dirty && !outdated && (dialog = 'save')">
      <p><label for="personal-prompt">{{ t('Какие кадры отправлять на разбор, а какие оставлять?') }}</label></p>
      <textarea
        id="personal-prompt"
        class="full-input"
        :value="form.prompt"
        maxlength="1500"
        rows="4"
        :disabled="busy || !current"
        :placeholder="t('Например, предлагай на удаление фото показаний счётчиков. Оставляй снимки с концертов, даже если они тёмные.')"
        @input="edit({ prompt: $event.target.value })"
      />
      <div class="counter">
        <button type="button" class="text-button" :disabled="busy || !form.prompt" @click="edit({ prompt: '' })">
          {{ t('Очистить') }}
        </button>
        <span>{{ form.prompt.length }} / 1 500</span>
      </div>
      <label class="rule-mode">
        <input type="checkbox" :checked="form.visual" :disabled="busy || !current"
          @change="edit({ visual: $event.target.checked })" />
        {{ t('Проверять сами фото и кадры видео') }}
      </label>
      <p v-if="form.visual">{{ t('ИИ увидит детали, которых нет в описании. Для видео проверяются отдельные кадры без звука.') }}</p>
      <p v-else>
        <strong>{{ t('По описаниям') }}.</strong>
        {{ t('Если правило касается показаний приборов, ИИ может сверить замер со снимком.') }}
      </p>
      <p v-if="ruleMedia(form.prompt)" class="rule-text">
        {{ ruleMedia(form.prompt) === 'photo'
          ? t('По тексту правила будут проверены только фотографии.')
          : t('По тексту правила будут проверены только видео.') }}
        {{ t('Для проверки обоих типов укажите «фото и видео».') }}
      </p>
      <p v-if="outdated" role="alert">
        {{ t('Правило изменилось в другой вкладке. Сверьте его с черновиком перед сохранением.') }}
        <button type="button" class="text-button" @click="edit({ revision: current.revision })">
          {{ t('Продолжить с черновиком') }}
        </button>
      </p>
      <div v-else-if="form.prompt.trim()" class="preview-options">
        <div class="rule-row">
          <select v-model="sampleSize" :aria-label="t('Объём предпросмотра')" :disabled="locked">
            <option :value="150">{{ t('Проба на 150 файлах') }}</option>
            <option :value="0">{{ t('Вся библиотека') }}</option>
          </select>
          <button type="button" class="subtle-button" :disabled="locked" @click="submit('preview')">
            <Eye :size="16" />{{ t('Начать предпросмотр') }}
          </button>
        </div>
        <p>{{ sampleSize
          ? t('Проверим до 150 случайных файлов без изменения рекомендаций.')
          : t('Проверка всей библиотеки может занять время. До применения рекомендации не изменятся.') }}</p>
      </div>
      <div class="settings-actions">
        <span v-if="dirty" class="unsaved" role="status">{{ t('Есть несохранённые изменения') }}</span>
        <button v-if="draft" type="button" class="text-button" :disabled="busy" @click="draft = null">
          {{ t('Отменить') }}
        </button>
        <button class="primary-button" :disabled="locked || !dirty || outdated">
          {{ busy ? t('Сохраняем…') : dirty && !form.prompt.trim() ? t('Отключить правило') : t('Сохранить правило') }}
        </button>
      </div>
    </form>
    <Modal v-if="dialog === 'save'" :title="form.prompt.trim() ? t('Проверить всю библиотеку заново?') : t('Отключить правило?')" @close="dialog = ''">
      <div class="modal-body">
        <template v-if="form.prompt.trim()">
          <p>{{ t('Файлов в библиотеке') }} · {{ count(stats.total) }}</p>
          <p>{{ t('Новые рекомендации заменят прежние. Ручные решения и приватность сохранятся. Проверка может занять много времени.') }}</p>
          <p class="modal-note">{{ t('Если выбрать только новые файлы, для уже добавленных вернётся обычный отбор.') }}</p>
        </template>
        <p v-else>{{ t('Вернётся обычный отбор. Ваши решения и приватность сохранятся.') }}</p>
      </div>
      <footer class="modal-footer">
        <button class="subtle-button" @click="dialog = ''">{{ t('Отмена') }}</button>
        <button v-if="form.prompt.trim()" class="subtle-button" @click="submit('new')">{{ t('Только новые') }}</button>
        <button class="primary-button" @click="submit('all')">{{ form.prompt.trim() ? t('Вся библиотека') : t('Отключить правило') }}</button>
      </footer>
    </Modal>
    <Modal v-if="dialog === 'cancel'" :title="t('Отменить предпросмотр?')" @close="dialog = ''">
      <div class="modal-body">{{ t('Результаты предпросмотра будут удалены. Действующие рекомендации сохранятся.') }}</div>
      <footer class="modal-footer">
        <button class="subtle-button" @click="dialog = ''">{{ t('Назад') }}</button>
        <button class="primary-button" @click="submit('cancel')">{{ t('Отменить предпросмотр') }}</button>
      </footer>
    </Modal>
  </section>
</template>

<style>
#personal-rule { scroll-margin-top: 90px; }
#personal-rule button { white-space: normal; }
.rule-mode, .rule-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}
.rule-mode { margin-top: 14px; cursor: pointer; }
.rule-mode input { accent-color: var(--accent); }
.rule-coverage, .rule-preview, .preview-options {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
  margin: 16px 0;
  padding: 16px;
  font-variant-numeric: tabular-nums;
}
.preview-options .rule-row { justify-content: flex-start; }
.preview-options p { margin-bottom: 0; }
@media (max-width: 520px) {
  #personal-rule .settings-actions button, .preview-options .rule-row > * { width: 100%; }
}
.rule-row {
  justify-content: space-between;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 13px;
}
.rule-row strong { font-size: 15px; color: #eeedf1; }
.rule-row b { color: var(--accent); }
#personal-rule progress { margin: 12px 0; }
.rule-coverage button, .rule-coverage details { margin-top: 12px; }
.settings-section p.rule-text {
  color: #eeedf1;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 10em;
  overflow: auto;
}
</style>
