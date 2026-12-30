<script setup>
import { locale, t } from './i18n.js';
import { computed, ref } from 'vue';
import { ChevronDown, ChevronRight, CircleAlert, Settings, Pause, Play } from 'lucide-vue-next';
import { analysisProgress } from './progress.js';
import HeaderMenu from './HeaderMenu.vue';
import { count } from './library.js';

const props = defineProps({ stats: { type: Object, required: true } });
const emit = defineEmits(['control', 'review', 'errors', 'model', 'rule']);
const queue = ref();
const progress = computed(() => analysisProgress(props.stats));
const skipped = computed(() => (props.stats.errors || 0) + (props.stats.offline || 0));
const showBar = computed(
  () =>
    progress.value.total &&
    (progress.value.left ||
      (!skipped.value &&
        !props.stats.personalPending &&
        !props.stats.issue &&
        !props.stats.naming)),
);
const label = computed(() => progress.value.label);
const updated = new Intl.DateTimeFormat(locale, {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const percentage = computed(() =>
  progress.value.done && !progress.value.percent ? '<1%' : progress.value.percent + '%',
);
const canPause = computed(
  () =>
    progress.value.left || props.stats.personalPending || props.stats.paused || props.stats.naming ||
    (props.stats.personalPreviewId && !props.stats.personalPreviewReady),
);

defineExpose({ close: () => queue.value?.close() });
</script>

<template>
  <HeaderMenu
    ref="queue"
    button-class="status-button"
    :label="label + (showBar ? ' · ' + percentage : '')"
  >
    <template #button>
      <span class="status-copy">
        <span class="status-title">{{ label }}</span>
        <b v-if="showBar">{{ percentage }}</b>
        <progress v-if="showBar" :value="progress.done" :max="progress.total" aria-hidden="true" />
      </span>
      <ChevronDown :size="14" />
    </template>
    <div class="task-heading">
      <strong>{{ label }}</strong>
      <b v-if="showBar">{{ percentage }}</b>
    </div>
    <template v-if="progress.total">
      <progress
        v-if="showBar"
        :value="progress.done"
        :max="progress.total"
        :aria-label="t('Ход анализа')"
      />
      <p class="task-caption">
        {{ progress.comparing ? t('Сравнено пар') : t('Обработано') }} {{ count(progress.done) }} {{ t('из') }}
        {{ count(progress.total) }}
      </p>
      <p v-if="progress.eta" class="task-eta">{{ progress.eta }}</p>
    </template>
    <p v-if="stats.selectionFailed" class="task-warning" role="alert">
      {{ t('Не удалось обновить рекомендации. Повторим при следующем сканировании.') }}
    </p>
    <p v-else-if="progress.selection" class="task-caption">
      {{ t('Используем сохранённые оценки фото и видео.') }}
    </p>
    <div v-else-if="stats.total && stats.recommendationsAt && !stats.updatingSelection" class="selection-time">
      <span>{{ t('Рекомендации обновлены') }}</span>
      <time :datetime="new Date(stats.recommendationsAt).toISOString()">{{ updated.format(stats.recommendationsAt) }}</time>
    </div>
    <p v-if="stats.personalPending && stats.progress?.stage !== 'personal'" class="task-caption">
      {{ t('Ожидают проверки по правилу ·') }} {{ count(stats.personalPending) }}
    </p>
    <p v-if="stats.personalDelayed" class="task-warning">
      {{ t('Ждут повторной попытки') }} · {{ count(stats.personalDelayed) }}
    </p>
    <button v-if="stats.personalPreviewId" class="text-button rule-shortcut" @click="emit('rule')">
      {{ stats.personalPreviewReady ? t('Предпросмотр готов') : t('Предпросмотр правила') }}
      · {{ count(stats.personalPreviewDone) }} {{ t('из') }} {{ count(stats.personalPreviewTotal) }}
    </button>
    <button v-else-if="stats.personalSkipped" class="text-button rule-shortcut rule-coverage-link" @click="emit('rule')">
      <span>
        {{ t('Личное правило') }} · {{ count(stats.personalChecked) }} {{ t('из') }} {{ count(stats.personalEligible) }}
        <small>{{ stats.personalScope === 'new' ? t('Только новые файлы') : t('Повторная проверка остановлена') }}</small>
      </span>
      <ChevronRight :size="15" />
    </button>
    <p v-if="progress.checkingVideos && stats.originSkipped" class="task-caption">
      {{ t('Проверка не требуется ·') }} {{ count(stats.originSkipped) }}
    </p>
    <p v-if="stats.originInsufficient" class="task-caption">
      {{ t('Недостаточно кадров ·') }} {{ count(stats.originInsufficient) }}
    </p>
    <p v-if="stats.originDeferred" class="task-warning">
      {{ t('Повторим проверку видео позже ·') }} {{ count(stats.originDeferred) }}
    </p>
    <p v-if="stats.offline" class="task-warning">
      {{ t('Недоступно на компьютере ·') }} {{ count(stats.offline) }}
    </p>
    <button v-if="stats.errors" class="text-button task-warning" @click="emit('errors')">
      <CircleAlert :size="15" /> {{ t('Показать ошибки (') }}{{ count(stats.errors) }})
    </button>
    <p v-if="stats.visionIssue || stats.visionErrors" class="task-warning">
      {{ stats.visionIssue || t('Ошибки сравнения · ') + stats.visionErrors }}
    </p>
    <p v-if="stats.issue" class="task-warning"><CircleAlert :size="16" />{{ stats.issue }}</p>
    <div v-if="canPause || stats.issue || stats.review" class="task-actions">
      <button
        v-if="canPause"
        class="subtle-button"
        @click="emit('control', stats.paused ? 'resume' : 'pause')"
      >
        <component :is="stats.paused ? Play : Pause" :size="15" />
        {{ stats.paused ? t('Продолжить') : t('Пауза') }}
      </button>
      <button v-if="stats.issue && stats.desktop" class="subtle-button" @click="emit('model')">
        <Settings :size="15" /> {{ t('Настройки ИИ') }}
      </button>
      <button v-else-if="stats.review" class="subtle-button" @click="emit('review')">
        {{ t('На разбор (') }}{{ count(stats.review) }})
      </button>
    </div>
  </HeaderMenu>
</template>

<style scoped>
.selection-time, .rule-coverage-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 8px;
  width: 100%;
}
.selection-time, .rule-coverage-link small {
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted);
  font-weight: 400;
}
.selection-time { margin-top: 9px; }
.selection-time time { font-variant-numeric: tabular-nums; }
.rule-coverage-link { border-top: 1px solid #343642; padding-top: 11px; }
.rule-coverage-link small { display: block; }
</style>
