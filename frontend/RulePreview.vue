<script setup>
import { Check, Video } from 'lucide-vue-next';
import { t } from './i18n.js';
import { count, image } from './library.js';

defineProps({ preview: Object, busy: Boolean, paused: Boolean, delayed: Number });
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
    <p v-if="preview.visual">{{ t('Фото и кадры видео') }}</p>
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
      <p>
        <span v-if="preview.limit">{{ t('В пробе') }} · {{ count(preview.total) }} {{ t('из') }} {{ count(preview.eligible) }}. </span>
        {{ t('Изменения в разделе «На разбор» по текущим данным') }}
      </p>
      <div class="rule-changes">
        <div><b>+{{ count(preview.added) }}</b>{{ t('Добавится') }}</div>
        <div><b>−{{ count(preview.removed) }}</b>{{ t('Уйдёт с разбора') }}</div>
      </div>
      <p v-if="!preview.limit && !preview.added && !preview.removed">
        {{ t('Состав раздела останется прежним.') }}
      </p>
      <ul v-if="preview.examples?.length" class="rule-examples" :aria-label="t('Примеры изменений')">
        <li v-for="row in preview.examples" :key="row.id">
          <img :src="image(row)" alt="" width="56" height="48" loading="lazy" />
          <div>
            <strong :class="row.change">{{ row.change === 'add' ? t('На разбор') : t('Снять с разбора') }}</strong>
            <span :title="row.name">
              <Video v-if="row.kind === 'video'" :size="14" :aria-label="t('Видео')" />
              {{ row.name }}
            </span>
          </div>
        </li>
      </ul>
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
.rule-changes, .rule-examples {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  font-size: 13px;
}
.rule-changes { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.rule-changes div {
  border-radius: 8px;
  background: var(--raised);
  padding: 10px 12px;
}
.rule-changes b { display: block; font-size: 19px; overflow-wrap: anywhere; }
.rule-changes div:first-child b, .add { color: var(--accent); }
.rule-changes div:last-child b, .remove { color: var(--green); }
.rule-examples { list-style: none; margin: 16px 0; padding: 0; }
.rule-examples li { display: flex; align-items: center; gap: 10px; }
.rule-examples img { flex: none; object-fit: contain; background: #101115; border-radius: 5px; }
.rule-examples li div { min-width: 0; }
.rule-examples span {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--muted);
  margin-top: 3px;
}
</style>
