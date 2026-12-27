<script setup>
import { t } from './i18n.js';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Check, RefreshCw, HardDrive, Cpu, Download, X } from 'lucide-vue-next';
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
const builtInOnly = computed(() => state.value.choices.every((c) => c.embedded));
const size = (option) =>
  (option.size / 1e9).toLocaleString(document.documentElement.lang, {
    maximumFractionDigits: 1,
  }) +
  ' ' +
  t('ГБ');
function manage() {
  return request({ action: confirm.value, id: selected.value, revision: state.value.revision });
}
const busy = computed(() => sending.value || state.value.busy);
const action = computed(() => {
  const option = selectedOption.value;
  return option?.id === activeId.value ? t('Проверить модель') : t('Использовать модель');
});
const activeJob = (option) => state.value.busy && state.value.target === option.id;
const cancelling = ref(false);
let serial = 0;
let timer,
  closed = false;
function cancel() {
  if (cancelling.value || state.value.cancelling) return;
  const { target: id, revision } = state.value;
  // Cancel what was on screen even when a progress poll is still in flight.
  void request({ action: 'cancel', id, revision });
}
async function request(command) {
  const stop = command?.action === 'cancel';
  if (closed || (sending.value && !stop)) return;
  const sequence = ++serial;
  cancelling.value = stop;
  clearTimeout(timer);
  sending.value = true;
  error.value = '';
  confirm.value = '';
  try {
    const previous = state.value;
    const next = await api('/settings/models', command ? { method: 'POST', body: command } : {});
    if (closed || serial !== sequence) return;
    state.value = next;
    if (next.busy) {
      if (!selected.value && next.active)
        selected.value = next.choices.find((c) => c.id === next.active && !c.setup)?.id || '';
      timer = setTimeout(() => request(), 500);
    } else {
      const id = command?.action === 'apply' ? command.id : selected.value || next.active;
      selected.value =
        next.choices.find((c) => c.id === id && !c.setup)?.id ||
        next.choices.find((c) => c.id === next.active && !c.setup)?.id ||
        '';
      if (previous.target || command?.action === 'apply') emit('updated');
    }
  } catch (e) {
    if (closed || serial !== sequence) return;
    error.value = e.message;
    if (state.value.busy) timer = setTimeout(() => request(), 1000);
    else state.value = { choices: [] };
  } finally {
    if (serial === sequence) {
      sending.value = false;
      cancelling.value = false;
    }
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
      <p>
        {{
          t('Фото и видео обрабатываются на этом компьютере. Смена модели сохранит готовые оценки.')
        }}
      </p>
      <p v-if="issue" role="alert" class="error-box">{{ issue }}</p>
      <div
        v-if="state.choices.length"
        class="choices"
        role="radiogroup"
        :aria-label="t('Модель анализа')"
      >
        <div
          v-for="option in state.choices"
          :key="option.id"
          class="choice"
          :class="{
            chosen: selected === option.id && !option.setup,
            missing: option.setup,
            working: activeJob(option),
          }"
        >
          <label>
            <input
              type="radio"
              name="model"
              v-model="selected"
              :value="option.id"
              :disabled="busy || option.setup"
              @change="confirm = ''"
            />
            <component :is="option.embedded ? Cpu : HardDrive" :size="20" />
            <span class="choice-copy">
              <strong>{{ option.name }}</strong>
              <small v-if="option.embedded">
                {{ t('Встроенная') }} ·
                {{ option.installed && !option.setup ? t('Установлена') : size(option) }}
              </small>
              <small v-else>{{ t('Системная Ollama') }}</small>
              <small v-if="option.blocked" class="disk-warning">{{
                t('Недостаточно места на диске.')
              }}</small>
            </span>
            <span v-if="option.id === activeId && !option.setup" class="current">
              <Check :size="14" /> {{ t('Активна') }}
            </span>
          </label>
          <button
            v-if="activeJob(option) && state.action !== 'remove'"
            type="button"
            class="subtle-button model-action"
            :disabled="state.cancelling || cancelling"
            @click="cancel"
          >
            <X :size="15" /> {{ state.cancelling || cancelling ? t('Отменяем…') : t('Отменить') }}
          </button>
          <button
            v-else-if="option.setup"
            type="button"
            class="subtle-button model-action download"
            :title="option.summary"
            :disabled="busy || option.blocked"
            @click="request({ action: 'download', id: option.id, revision: state.revision })"
          >
            <Download :size="15" /> {{ t('Скачать') }}
          </button>
          <div v-if="activeJob(option)" class="running" role="status">
            <span>{{ state.stage || t('Проверяем модели…') }}</span>
            <b v-if="state.percent >= 0">{{ state.percent }}%</b>
            <progress
              :value="state.percent >= 0 ? state.percent : undefined"
              max="100"
              :aria-label="option.name"
            />
          </div>
          <div
            v-else-if="option.id === selected && !option.setup && !state.busy"
            class="model-tools"
          >
            <div v-if="confirm && selectedOption" class="confirm-model" role="group">
              <strong>{{
                confirm === 'remove' ? t('Удалить встроенную модель?') : t('Скачать модель заново?')
              }}</strong>
              <p>
                {{ selectedOption.name }} · {{ size(selectedOption) }}
                <br />
                <template v-if="confirm === 'remove'">
                  {{
                    t(
                      'Удалится только копия приложения. Системная Ollama, снимки и оценки сохранятся.',
                    )
                  }}
                  <template v-if="selected === activeId">
                    {{ t('Анализ продолжится, когда вы подключите модель.') }}
                  </template>
                </template>
                <template v-else>
                  {{
                    t(
                      'Программа скачает новую копию из Ollama. Текущая останется на месте до проверки загрузки.',
                    )
                  }}
                </template>
              </p>
              <div class="settings-actions">
                <button class="subtle-button" @click="confirm = ''">{{ t('Отмена') }}</button>
                <button
                  :class="confirm === 'remove' ? 'subtle-button remove-model' : 'primary-button'"
                  @click="manage"
                >
                  {{ confirm === 'remove' ? t('Удалить модель') : t('Начать загрузку') }}
                </button>
              </div>
            </div>
            <div v-else-if="selectedOption" class="settings-actions">
              <template v-if="selectedOption.embedded && selectedOption.installed">
                <button
                  class="text-button remove-model"
                  :disabled="busy"
                  @click="confirm = 'remove'"
                >
                  {{ t('Удалить') }}
                </button>
                <button
                  class="subtle-button"
                  :disabled="busy || !selectedOption.canDownload"
                  @click="confirm = 'redownload'"
                >
                  {{ t('Скачать заново') }}
                </button>
              </template>
              <button
                :class="
                  selected === activeId && !selectedOption.setup
                    ? 'subtle-button'
                    : 'primary-button'
                "
                :disabled="busy || selectedOption.blocked"
                @click="request({ action: 'apply', id: selected, revision: state.revision })"
              >
                {{ action }}
              </button>
            </div>
          </div>
        </div>
      </div>
      <p v-if="state.busy && !state.target" role="status">
        {{ state.stage || t('Проверяем модели…') }}
      </p>
      <p v-else-if="state.message" role="status" class="success">{{ state.message }}</p>
      <p v-if="error || state.error" role="alert" class="error-box">{{ error || state.error }}</p>
      <p
        v-if="
          !busy &&
          !selectedOption &&
          state.choices.length &&
          !state.choices.some((c) => c.id === activeId)
        "
        role="alert"
      >
        {{ t('Текущая модель недоступна. Выберите другую или восстановите её в Ollama.') }}
      </p>
      <p v-if="state.choices.length && builtInOnly && !issue && !busy">
        {{ t('В системной Ollama не найдено других совместимых моделей.') }}
      </p>
      <p v-if="selectedOption?.installed && !selectedOption.setup && !selectedOption.canDownload">
        {{ t('Для повторной загрузки освободите место под ещё одну копию модели.') }}
      </p>
    </template>
  </section>
</template>

<style scoped>
.confirm-model {
  margin-top: 14px;
}
.settings-actions .remove-model,
.choice-copy .disk-warning {
  color: #ffb2ad;
}
.choices {
  display: grid;
  gap: 8px;
  margin: 18px 0 12px;
}
.choice {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 12px;
  padding: 15px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  font-size: 14px;
}
.choice label {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  cursor: pointer;
}
.choice:not(.missing):hover {
  border-color: var(--quiet);
}
.choice.chosen {
  border-color: #b79152;
  background: #27231e;
}
.choice.missing label {
  cursor: default;
  color: var(--muted);
}
.choice.working {
  border-color: var(--accent);
}
.choice.working strong {
  color: var(--text);
}
.choice input {
  accent-color: var(--accent);
  margin: 0;
  width: 16px;
  height: 16px;
  flex: none;
}
.choice-copy {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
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
  align-items: center;
}
.model-action {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
}
.model-action.download {
  color: var(--accent);
}
.model-tools,
.running {
  grid-column: 1 / -1;
}
.running {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  font-size: 13px;
}
.running b {
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.running progress {
  grid-column: 1/-1;
  width: 100%;
  height: 5px;
  accent-color: var(--accent);
}
@media (max-width: 560px) {
  .choice {
    padding: 12px;
    column-gap: 8px;
  }
  .choice label {
    gap: 9px;
  }
  .choice label > svg,
  .model-action > svg {
    display: none;
  }
  .model-action {
    padding: 0 9px;
  }
  .model-tools .settings-actions {
    gap: 6px;
  }
}
</style>
