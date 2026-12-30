<script setup>
import { computed } from 'vue';
import { Check } from 'lucide-vue-next';
import { t } from './i18n.js';
import { count } from './library.js';
import RuleExamples from './RuleExamples.vue';
import { ruleMedia } from '../shared/rule-media.js';

const props = defineProps({ preview: Object, busy: Boolean, paused: Boolean, delayed: Number });
const medium = computed(() => ruleMedia(props.preview.prompt));
defineEmits(['cancel', 'expand', 'apply']);
</script>

<template>
  <div class="rule-preview">
    <div class="rule-row">
      <strong v-if="preview.limit">{{ preview.ready ? t('Проба готова') : t('Пробная проверка') }}</strong>
      <strong v-else>{{ preview.ready ? t('Предпросмотр готов') : t('Предпросмотр правила') }}</strong>
      <span role="status">{{ t('Проверено') }} <b>{{ count(preview.done) }}</b> {{ t('из') }} {{ count(preview.total) }}</span>
    </div>
    <progress v-if="preview.total" :aria-label="t('Предпросмотр правила')"
      :value="preview.done" :max="preview.total" />
    <p class="rule-text">{{ preview.prompt }}</p>
    <p v-if="preview.visual">{{ medium === 'photo' ? t('Только фотографии')
      : medium === 'video' ? t('Только кадры видео') : t('Фото и кадры видео') }}</p>
    <p v-else>
      <strong>{{ t('По описаниям') }}.</strong>
      {{ t('Если правило касается показаний приборов, ИИ может сверить замер со снимком.') }}
    </p>
    <template v-if="!preview.ready">
      <p v-if="paused" role="status">{{ t('Анализ на паузе. Продолжите его в меню прогресса.') }}</p>
      <p v-else-if="!delayed && preview.issue" class="error-box" role="alert">{{ t('Не удалось проверить часть файлов. Попробуем снова.') }}</p>
      <p v-else>{{ t('Проверка идёт в фоне. Можно закрыть вкладку и вернуться позже.') }}</p>
      <p v-if="delayed" role="status">{{ t('Ждут повторной попытки') }} · {{ count(delayed) }}</p>
    </template>
    <template v-else>
      <div v-if="preview.matches" class="rule-matches">
        <strong>{{ t('Совпадения в общей ленте') }}</strong>
        <span>{{ t('На разбор') }} · <b>{{ count(preview.matches.review) }}</b></span>
        <span>{{ t('Оставить') }} · <b>{{ count(preview.matches.keep) }}</b></span>
      </div>
      <p>
        <span v-if="preview.limit">{{ t('В пробе') }} · {{ count(preview.total) }} {{ t('из') }} {{ count(preview.eligible) }}. </span>
        {{ t('Изменения в разделе «На разбор» по текущим данным') }}
      </p>
      <div class="rule-changes">
        <div><b>+{{ count(preview.added) }}</b>{{ t('Добавится') }}</div>
        <div><b>−{{ count(preview.removed) }}</b>{{ t('Уйдёт с разбора') }}</div>
      </div>
      <p v-if="!preview.added && !preview.removed">
        {{ t('Состав раздела останется прежним.') }}
      </p>
      <p v-if="preview.matches && (preview.matches.review !== preview.added || preview.matches.keep !== preview.removed)">
        {{ t('На очередь также влияют ваши решения, избранное, копии и прежние рекомендации.') }}
      </p>
      <RuleExamples v-if="preview.examples?.length" :key="preview.id" :rows="preview.examples" />
      <p v-if="preview.limit">{{ t('Для применения нужен полный предпросмотр. Повторно проверять эти файлы не придётся.') }}</p>
      <p v-else>{{ t('Показаны изменения в общей ленте. Ваши решения и приватность сохранятся. Файлы не удаляются.') }}</p>
    </template>
    <div class="settings-actions">
      <button class="subtle-button" :disabled="busy" @click="$emit('cancel')">
        {{ t('Отменить предпросмотр') }}
      </button>
      <button v-if="preview.limit" class="primary-button" :disabled="busy || !preview.ready" @click="$emit('expand')">
        {{ t('Проверить всю библиотеку') }}
      </button>
      <button v-else class="primary-button" :disabled="busy || !preview.ready" @click="$emit('apply')">
        <Check :size="16" />{{ t('Применить ко всей библиотеке') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.rule-preview { border-color: #534630; }
.rule-matches {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  font-size: 13px;
  margin: 16px 0 8px;
}
.rule-matches strong { flex: 1 0 100%; }
.rule-matches span { color: var(--muted); }
.rule-matches b { color: #eeedf1; }
.rule-changes {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  font-size: 13px;
}
.rule-changes div {
  border-radius: 8px;
  background: var(--raised);
  padding: 10px 12px;
}
.rule-changes b { display: block; font-size: 19px; overflow-wrap: anywhere; }
.rule-changes div:first-child b { color: var(--accent); }
.rule-changes div:last-child b { color: var(--green); }
</style>
