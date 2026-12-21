<script setup>
import { computed, ref } from 'vue';
import { ChevronDown, CircleAlert, Settings, Pause, Play } from 'lucide-vue-next';
import { analysisProgress } from './progress.js';
import HeaderMenu from './HeaderMenu.vue';
import { count } from './library.js';

const props = defineProps({ stats: { type: Object, required: true } });
const emit = defineEmits(['control', 'review', 'errors', 'model']);
const queue = ref();
const progress = computed(() => analysisProgress(props.stats));
const percentage = computed(() =>
  progress.value.done && !progress.value.percent ? '<1%' : progress.value.percent + '%',
);
const canPause = computed(() => progress.value.left || props.stats.paused || props.stats.naming);

defineExpose({ close: () => queue.value?.close() });
</script>

<template>
  <HeaderMenu ref="queue" button-class="status-button" :label="progress.label + ' · ' + percentage">
    <template #button>
      <span class="status-copy">
        <span class="status-title">{{ progress.label }}</span>
        <b v-if="progress.total">{{ percentage }}</b>
        <progress
          v-if="progress.total"
          :value="progress.done"
          :max="progress.total"
          aria-hidden="true"
        />
      </span>
      <ChevronDown :size="14" />
    </template>
    <div class="task-heading">
      <strong>{{ progress.label }}</strong>
      <b v-if="progress.total">{{ percentage }}</b>
    </div>
    <template v-if="progress.total">
      <progress :value="progress.done" :max="progress.total" aria-label="Ход анализа" />
      <p class="task-caption">
        {{ progress.comparing ? 'Сравнено пар' : 'Обработано' }} {{ count(progress.done) }} из {{ count(progress.total) }}
      </p>
      <p v-if="progress.eta" class="task-eta">{{ progress.eta }}</p>
    </template>
    <p v-if="stats.personalPending" class="task-caption">
      Ожидают проверки по промпту · {{ count(stats.personalPending) }}
    </p>
    <p v-if="stats.offline" class="task-warning">
      Недоступно на компьютере · {{ count(stats.offline) }}
    </p>
    <button v-if="stats.errors" class="text-button task-warning" @click="emit('errors')">
      <CircleAlert :size="15" /> Показать ошибки ({{ count(stats.errors) }})
    </button>
    <p v-if="stats.visionIssue || stats.visionErrors" class="task-warning">
      {{ stats.visionIssue || 'Ошибки сравнения · ' + stats.visionErrors }}
    </p>
    <p v-if="stats.issue" class="task-warning"><CircleAlert :size="16" />{{ stats.issue }}</p>
    <div v-if="canPause || stats.issue || stats.review" class="task-actions">
      <button
        v-if="canPause"
        class="subtle-button"
        @click="emit('control', stats.paused ? 'resume' : 'pause')"
      >
        <component :is="stats.paused ? Play : Pause" :size="15" />
        {{ stats.paused ? 'Продолжить' : 'Пауза' }}
      </button>
      <button v-if="stats.issue && stats.desktop" class="subtle-button" @click="emit('model')">
        <Settings :size="15" /> Настройки ИИ
      </button>
      <button v-else-if="stats.review" class="subtle-button" @click="emit('review')">
        На разбор ({{ count(stats.review) }})
      </button>
    </div>
  </HeaderMenu>
</template>
