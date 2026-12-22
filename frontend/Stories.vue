<script setup>
import { t, locale } from './i18n.js';
import { computed } from 'vue';
import { ChevronRight, MapPin } from 'lucide-vue-next';
import { fileCount, image } from './library.js';
import MoreAlbums from './MoreAlbums.vue';

const props = defineProps({ albums: Array, limit: Number });
const emit = defineEmits(['open', 'more']);
const filter = defineModel('filter', { default: 'all' });
const dateFormat = new Intl.DateTimeFormat(locale, {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
function dateRange(story) {
  const start = new Date(story.first.slice(0, 10));
  const end = new Date(story.latest.slice(0, 10));
  return dateFormat.formatRange(start, end).replace(/\s*г\.$/, '');
}
const tabs = computed(() => [
  { key: 'all', label: t('Все'), items: props.albums },
  { key: 'travel', label: t('Поездки и прогулки'), items: props.albums.filter((item) => item.travel) },
  { key: 'life', label: t('Встречи и праздники'), items: props.albums.filter((item) => !item.travel) },
]);
const visible = computed(() => tabs.value.find(({ key }) => key === filter.value).items);
const feature = computed(
  () => visible.value.toSorted((a, b) => b.covers.length - a.covers.length || b.count - a.count)[0],
);
const ordered = computed(() =>
  feature.value ? [feature.value, ...visible.value.filter((item) => item !== feature.value)] : [],
);
</script>

<template>
  <div class="story-tabs">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      :aria-pressed="filter === tab.key"
      @click="filter = tab.key"
    >
      {{ tab.label }} <b>{{ tab.items.length }}</b>
    </button>
  </div>
  <div v-if="ordered.length" class="stories">
    <button
      v-for="(story, index) in ordered.slice(0, limit)"
      :key="story.key"
      :data-album="story.key"
      class="story"
      :class="{ featured: index === 0, single: story.covers.length === 1 }"
      @click="emit('open', 'story', story.key, story.title)"
    >
      <span class="story-images" :class="{ pair: story.covers.length === 2 }">
        <img
          v-for="(cover, slot) in story.covers"
          :key="cover"
          :src="image({ id: cover }, !index && !slot ? 'preview' : 'thumb')"
          alt=""
          :loading="index === 0 ? 'eager' : 'lazy'"
        />
      </span>
      <span class="story-info">
        <span class="story-date">{{ dateRange(story) }}</span>
        <strong>{{ story.title }}</strong>
        <span class="story-meta">
          <template v-if="story.location"
            ><MapPin :size="14" /> {{ story.location }} <i>·</i></template
          >
          {{ fileCount(story.count) }}
        </span>
      </span>
      <ChevronRight class="story-arrow" :size="20" />
    </button>
  </div>
  <p v-else class="modal-note">{{ t('В этой подборке пока нет событий.') }}</p>
  <MoreAlbums v-if="limit < ordered.length" :key="limit" @more="emit('more')" />
</template>

<style scoped>
.story-tabs {
  display: flex;
  gap: 7px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}
.story-tabs button {
  border: 1px solid var(--line);
  border-radius: 20px;
  background: var(--surface);
  padding: 8px 14px;
  font-size: 13px;
  color: var(--muted);
}
.story-tabs b {
  margin-left: 5px;
  font-size: 11px;
  font-weight: 500;
}
.story-tabs button[aria-pressed='true'] {
  color: #231c12;
  background: var(--accent);
}
.stories {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px 18px;
}
.story {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding: 0;
  text-align: left;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--surface);
  min-width: 0;
}
.story:hover {
  border-color: #a88b57;
}
.story-images {
  display: grid;
  gap: 3px;
  grid-template-columns: 2fr 1fr;
  grid-template-rows: repeat(2, minmax(0, 1fr));
  aspect-ratio: 2.15;
}
.story-images img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  min-width: 0;
}
.story-images img:first-child,
.story-images.pair img {
  grid-row: span 2;
}
.single .story-images img {
  grid-column: 1/-1;
}
.story-info {
  display: grid;
  gap: 5px;
  padding: 17px 42px 19px 20px;
}
.story-info strong {
  font-size: clamp(20px, 1.7vw, 28px);
  letter-spacing: -0.025em;
  font-weight: 600;
}
.story-date {
  font-size: 12px;
  color: var(--accent);
}
.story-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 13px;
}
.story-meta i {
  margin: 0 3px;
  font-style: normal;
}
.story-arrow {
  position: absolute;
  right: 18px;
  bottom: 47px;
  color: var(--muted);
}
.featured {
  grid-column: 1/-1;
}
.featured .story-images {
  aspect-ratio: auto;
  height: clamp(265px, 29vw, 440px);
  grid-template-columns: 2.25fr 1fr;
}
.featured .story-info {
  position: absolute;
  inset: 0 30.8% 0 0;
  align-content: end;
  padding: clamp(20px, 3vw, 48px);
  background: linear-gradient(0deg, #080910f0, transparent 75%);
}
.featured.single .story-info {
  right: 0;
}
.featured strong {
  font-size: clamp(26px, 3.3vw, 52px);
  line-height: 1.1;
  margin-bottom: 7px;
}
.featured .story-meta {
  color: #eae9ec;
}
.featured .story-arrow {
  display: none;
}
@media (max-width: 850px) {
  .stories {
    grid-template-columns: 1fr;
    gap: 15px;
  }
  .story-tabs button {
    padding: 7px 10px;
    font-size: 12px;
  }
}
@media (max-width: 530px) {
  .featured .story-info {
    inset: 0;
    background: linear-gradient(0deg, #080910f5, transparent 85%);
  }
  .featured .story-images {
    height: 240px;
  }
}
</style>
