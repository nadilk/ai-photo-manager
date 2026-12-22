<script setup>
import { t } from './i18n.js';
import { computed } from 'vue';
import { Copy, Focus, Wrench, ListChecks } from 'lucide-vue-next';
import { count, formatBytes } from './library.js';

const props = defineProps({ reason: String, stats: Object });
const emit = defineEmits(['reason']);
const labels = computed(() => [
  ['copies', t('Точные копии'), Copy],
  ['quality', t('Дефекты'), Focus],
  ['utility', t('Временные'), Wrench],
  ...(summary('learned').n || props.reason === 'learned'
    ? [['learned', t('По вашим решениям'), ListChecks]] : []),
]);
const summary = (key) => props.stats.breakdown?.find((r) => r.reason === key) || { n: 0, bytes: 0 };
</script>
<template>
  <div class="reason-grid" :class="{ personalized: labels.length === 4 }">
    <button
      v-for="[key, title, icon] in labels"
      :key="key"
      :aria-pressed="reason === key"
      @click="emit('reason', reason === key ? '' : key)"
    >
      <component :is="icon" :size="19" /><span
        >{{ title }}<small>{{ formatBytes(summary(key).bytes) }}</small></span
      ><strong>{{ count(summary(key).n) }}</strong>
    </button>
  </div>
</template>
