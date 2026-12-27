<script setup>
import { t, locale } from './i18n.js';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  ListMinus,
  Undo2,
  SkipForward,
  Heart,
  MapPin,
  Maximize,
  Minimize,
  Play,
  Shield,
  Star,
} from 'lucide-vue-next';
import { reviewRequest, undoTitle } from './review.js';
import {
  categories,
  reviewReason,
  criteria,
  defects,
  selectionReasons,
} from './i18n.js';
import Modal from './Modal.vue';
import VideoPlayer from './VideoPlayer.vue';
import { access, api, dateLabel, image, score, formatBytes } from './library.js';

const portraitNotes = {
  series: t('Лицо заметно менее резкое, чем на соседних кадрах серии.'),
  focus: t('На крупном плане лица заметен смаз.'),
  framing: t('Лицо у нижнего края кадра, сверху много свободного места.'),
};

const props = defineProps({
  photo: Object,
  previous: Boolean,
  next: Boolean,
  series: Boolean,
  person: Boolean,
  review: Boolean,
  remaining: Number,
  deletionCount: Number,
  undo: Object,
  undoBusy: Boolean,
  undoError: String,
});
const emit = defineEmits([
  'close',
  'move',
  'updated',
  'browse',
  'exclude',
  'decided',
  'undo',
  'open-deletions',
]);
const detail = ref(null);
const error = ref('');
const info = ref();
const decisionBusy = ref(false);
const locked = computed(() => busy.value || props.undoBusy || decisionBusy.value);
async function decide(action) {
  if (locked.value) return;
  const photo = entry.value;
  decisionBusy.value = true;
  error.value = '';
  try {
    const result = await reviewRequest(photo.visibility === 1, action, [photo]);
    emit('decided', photo, action, result);
  } catch (e) {
    error.value = e.message;
  } finally {
    decisionBusy.value = false;
  }
}
const busy = ref(false);
const playing = ref(false);
const stage = ref();
const full = ref(false);
const convert = ref(false);
const player = ref();
let startX;
function onFullscreen() {
  full.value = document.fullscreenElement === stage.value;
}
async function toggleFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (full.value) full.value = false;
  else
    try {
      await stage.value.requestFullscreen();
    } catch {
      full.value = true;
    }
}
function playVideo() {
  convert.value = !/\.(mp4|m4v|webm)$/i.test(entry.value.name);
  playing.value = true;
}
function playError() {
  if (!convert.value) {
    convert.value = true;
    return;
  }
  playing.value = false;
  error.value = t('Не удалось подготовить видео для браузера.');
}
function swipe(e) {
  if (playing.value || startX === undefined) return;
  const dx = e.changedTouches[0].clientX - startX;
  if (dx > 65 && props.previous) emit('move', -1);
  if (dx < -65 && props.next) emit('move', 1);
  startX = undefined;
}
const entry = computed(() => detail.value || props.photo);
const playable = computed(() => entry.value.kind === 'video');
function describeIssue(issue) {
  const moments = entry.value.facts?.lensCheck?.blockedAt;
  if (issue === 'obstruction' && moments?.length) {
    const times = moments.map((seconds) => seconds.toLocaleString(locale, { maximumFractionDigits: 1 }) + t(' с'));
    return t('Палец закрывает часть кадра на ') + times.join(t(' и '));
  }
  return defects[issue];
}
const reasons = computed(() => [
  ...(entry.value.personal === 'review'
    ? [t('Предложено по вашему правилу')]
    : entry.value.personal === 'keep'
      ? [t('Оставить по вашему правилу')]
      : []),
  ...(entry.value.learned_review === 1
    ? [t('Вы часто отмечали похожие кадры на удаление')]
    : entry.value.learned_review === 0
      ? [t('Вы часто оставляли похожие кадры')]
      : []),
  ...(entry.value.suggested && selectionReasons[entry.value.utilityReason ?? entry.value.purpose]
    ? [selectionReasons[entry.value.utilityReason ?? entry.value.purpose]]
    : []),
  ...(entry.value.duplicate_of ? [defects.duplicate] : []),
  ...(entry.value.facts?.issues || [])
    .filter((issue) => issue !== 'blur' || !entry.value.facts?.portrait?.motionCap)
    .map(describeIssue),
]);

watch(
  [
    () => props.photo.id,
    () => props.photo.visibility,
    () => props.photo.modified,
    () => props.photo.edit_revision,
    () => props.photo.purpose,
    () => props.photo.utilityReason,
    () => props.photo.personal,
    () => props.photo.learned_review,
    () => props.photo.score,
  ],
  async ([id, visibility, modified, revision], previous, onCleanup) => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    if (revision !== previous[3]) detail.value = null;
    if (id !== previous[0] || visibility !== previous[1] || modified !== previous[2]) {
      info.value?.scrollTo(0, 0);
      detail.value = null;
      playing.value = false;
      convert.value = false;
    }
    error.value = '';
    try {
      const result = await api('/photos/' + id + access({ visibility }), {
        signal: controller.signal,
      });
      if (
        !controller.signal.aborted &&
        id === props.photo.id &&
        visibility === props.photo.visibility &&
        modified === props.photo.modified &&
        result.modified === modified &&
        (revision == null || result.edit_revision === revision)
      ) {
        detail.value = result;
      }
    } catch (failure) {
      if (!controller.signal.aborted) error.value = failure.message;
    }
  },
  { immediate: true },
);

async function edit(values) {
  if (locked.value) return;
  const photo = entry.value;
  busy.value = true;
  error.value = '';
  try {
    const result = await api('/photos/' + photo.id + access(photo), {
      method: 'PATCH',
      body: { ...values, edit_revision: photo.edit_revision },
    });
    if (photo.id === props.photo.id) detail.value = result;
    emit('updated', result, photo.visibility);
  } catch (failure) {
    error.value = failure.message;
  } finally {
    busy.value = false;
  }
}

function keyboard(event) {
  if (event.target.closest('select,input,textarea') && !event.target.closest('.player')) return;
  if (
    props.review &&
    (event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    event.code === 'KeyZ'
  ) {
    event.preventDefault();
    if (!locked.value && props.undo && !event.repeat) emit('undo');
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || decisionBusy.value || props.undoBusy)
    return;
  if (event.code === 'KeyF') {
    event.preventDefault();
    void toggleFullscreen();
    return;
  }
  if (event.key === 'Escape' && full.value) {
    event.preventDefault();
    void toggleFullscreen();
    return;
  }
  if (event.target.matches('input[type=range]') && event.key.startsWith('Arrow')) return;
  if (player.value?.key(event)) {
    event.preventDefault();
    return;
  }
  if (event.code === 'Space' && playable.value && !playing.value) {
    event.preventDefault();
    playVideo();
    return;
  }
  if (props.review && !busy.value && !event.repeat) {
    if (event.code === 'KeyK') void decide('keep');
    if (event.code === 'KeyD' && !entry.value.favourite) void decide('discard');
  }
  if (event.key === 'ArrowLeft' && props.previous) emit('move', -1);
  if (event.key === 'ArrowRight' && props.next) emit('move', 1);
}

onMounted(() => window.addEventListener('keydown', keyboard));
onBeforeUnmount(() => window.removeEventListener('keydown', keyboard));
onMounted(() => document.addEventListener('fullscreenchange', onFullscreen));
onBeforeUnmount(() => document.removeEventListener('fullscreenchange', onFullscreen));
</script>

<template>
  <Modal
    :title="entry.name"
    :busy="decisionBusy || undoBusy"
    :class="{ 'review-viewer': review }"
    wide
    @close="emit('close')"
  >
    <div class="lightbox">
      <div
        ref="stage"
        class="lightbox-stage"
        :class="{ expanded: full }"
        @dragstart.prevent
        @selectstart.prevent
        @touchstart.passive="startX = $event.touches[0].clientX"
        @touchend.passive="swipe"
      >
        <VideoPlayer
          v-if="playing"
          ref="player"
          :key="entry.id + '-' + convert"
          :src="image(entry, 'video') + (convert ? '&convert=1' : '')"
          :poster="image(entry, 'preview')"
          :full="full"
          :convert="convert"
          @fullscreen="toggleFullscreen"
          @error="playError"
        />
        <img
          v-else
          :key="entry.id"
          :src="image(entry, 'preview')"
          :alt="entry.label || entry.name"
          draggable="false"
          @mousedown.prevent
          @click="playable && playVideo()"
          @dblclick="!playable && toggleFullscreen()"
        />
        <button
          v-if="!playing"
          class="stage-full"
          :aria-label="full ? t('Выйти из полноэкранного режима') : t('На весь экран')"
          :title="t('Во весь экран · F')"
          @click="toggleFullscreen"
        >
          <component :is="full ? Minimize : Maximize" :size="19" />
        </button>
        <button
          v-if="playable && !playing"
          class="stage-play"
          :aria-label="t('Воспроизвести видео')"
          @click="playVideo"
        >
          <Play :size="26" fill="currentColor" />
        </button>
        <button
          v-if="previous"
          class="stage-arrow stage-left"
          :aria-label="t('Предыдущий снимок')"
          @click="emit('move', -1)"
        >
          <ChevronLeft />
        </button>
        <button
          v-if="next"
          class="stage-arrow stage-right"
          :aria-label="t('Следующий снимок')"
          @click="emit('move', 1)"
        >
          <ChevronRight />
        </button>
      </div>
      <aside ref="info" class="lightbox-info">
        <strong v-if="review" class="decision-reason">{{
          reviewReason(entry) || t('Проверьте кадр')
        }}</strong>
        <p class="image-date">
          {{ dateLabel(entry.taken) }}
          <span v-if="entry.width">· {{ entry.width }} × {{ entry.height }}</span>
          <span v-if="entry.size"> · {{ formatBytes(entry.size) }}</span>
        </p>
        <p v-if="entry.label" class="image-caption">{{ entry.label }}</p>
        <p v-else class="modal-note">{{ t('Описание появится после анализа.') }}</p>

        <button v-if="person" class="text-button" @click="emit('exclude', entry.id)">
          {{ t('Здесь другой человек') }}
        </button>
        <p v-if="entry.duplicate_of" class="modal-note">
          {{ t('Такая же копия в библиотеке') }}
          <img
            class="duplicate-preview"
            :src="image({ id: entry.duplicate_of, visibility: entry.visibility })"
            :alt="t('Совпадающий файл')"
          />
        </p>
        <p v-if="entry.personal === 'keep' && entry.personalReason && !entry.decision" class="modal-note">
          {{ t('Оставить по вашему правилу') }} · {{ entry.personalReason }}
        </p>
        <div v-if="entry.score" class="score-heading">
          <Star :size="17" /><strong>{{ score(entry.score) }}</strong
          ><span>{{ t('/ 10 · для альбома') }}</span>
        </div>
        <p
          v-if="entry.personal === 'review' && !entry.favourite && !entry.decision"
          class="modal-note"
        >
          {{ t('Оценка для альбома учитывает ваше правило.') }}
        </p>
        <p v-else-if="entry.utilityReason && entry.visualScore > entry.score" class="modal-note">
          {{ t('Техническая оценка —') }} {{ score(entry.visualScore) }}{{ t('. «Оставить» или добавление в избранное вернёт полную оценку для альбома.') }}
        </p>
        <p v-else-if="entry.visualScore > entry.score" class="modal-note">
          {{ t('Техническая оценка —') }} {{ score(entry.visualScore) }}{{ t('. У документов и снимков экрана ниже приоритет в альбоме. «Оставить» или добавление в избранное снимет ограничение.') }}
        </p>
        <p v-else-if="entry.facts?.portrait?.motionCap" class="modal-note">
          {{ t('Смаз главного объекта не подтвердился.') }}
        </p>
        <p v-else-if="entry.facts?.portrait" class="modal-note">
          {{
            portraitNotes[entry.facts.portrait.source] ??
            t('До проверки качества — ') + score(entry.facts.portrait.originalScore) + t(' из 10.')
          }}
        </p>
        <p v-else-if="entry.facts?.selection?.original?.score > entry.score" class="modal-note">
          {{ t('До отбора по сюжету —') }} {{ score(entry.facts.selection.original.score) }} {{ t('из 10.') }}
        </p>
        <div v-for="(value, key) in entry.facts?.scores" :key="key" class="score-row">
          <span>{{ criteria[key] }}</span><progress :value="value" max="10" /><b>{{ value }}</b>
        </div>
        <details v-if="entry.facts?.sampleTimes || entry.analysis_model" class="analysis-info">
          <summary>{{ t('Как получена оценка') }}</summary>
          <p v-if="entry.facts?.sampleTimes">
            {{ t('Анализ кадров без звука') }}<br />
            {{ entry.facts.sampleTimes.map((seconds) => Math.round(seconds * 10) / 10 + t(' с')).join(' · ') }}
          </p>
          <p v-if="entry.analysis_model">{{ t('Модель ·') }} {{ entry.analysis_model }}</p>
          <p
            v-if="
              entry.facts?.selection?.model && entry.facts.selection.model !== entry.analysis_model
            "
          >
            {{ t('Отбор ·') }} {{ entry.facts.selection.model }}
          </p>
        </details>
        <p v-if="entry.country" class="detail-line">
          <MapPin :size="16" /> {{ [entry.city, entry.country].filter(Boolean).join(', ') }}
        </p>
        <button
          v-if="entry.event_id && entry.visibility === 0"
          class="text-button"
          @click="emit('browse', 'event', entry.event_id, entry.event_title)"
        >
          {{ entry.event_title || t('Открыть событие') }} <ChevronRight :size="15" />
        </button>
        <button
          v-if="entry.series_id && !series && entry.visibility === 0"
          class="text-button"
          @click="emit('browse', 'series', entry.series_id, t('Похожие кадры'))"
        >
          {{ t('Смотреть серию') }} <ChevronRight :size="15" />
        </button>
        <button
          v-if="detail && entry.visibility === 0 && (entry.series_id || entry.series_excluded)"
          class="text-button"
          :disabled="locked"
          @click="edit({ series_excluded: !entry.series_excluded })"
        >
          {{ entry.series_excluded ? t('Вернуть в автоматические серии') : t('Убрать из серии') }}
        </button>
        <label class="detail-select" v-if="detail">
          {{ t('Основная тема') }}
          <select
            :value="entry.category || ''"
            :disabled="locked"
            @change="edit({ manual_category: $event.target.value || null })"
          >
            <option value="">{{ t('Автоопределение') }}</option>
            <option v-for="(label, value) in categories" :key="value" :value="value">
              {{ label }}
            </option>
          </select>
        </label>
        <template v-if="entry.visibility === 0">
          <button
            v-for="topic in entry.topics?.slice(1)"
            :key="topic"
            class="text-button"
            @click="emit('browse', 'category', topic, categories[topic])"
          >
            {{ categories[topic] }} <ChevronRight :size="15" />
          </button>
        </template>
        <ul v-if="reasons.length" class="reason-list">
          <li v-for="reason in reasons" :key="reason">{{ reason }}</li>
        </ul>
        <p
          v-if="entry.visibility === 1 && entry.facts?.selection?.verification === 'underwear'"
          class="modal-note"
        >
          {{ t('Приватное · модель распознала нижнее бельё.') }}
        </p>
        <p
          v-else-if="entry.facts?.privacy === 'uncertain' && entry.visibility === 1"
          class="modal-note"
        >
          {{ t('Модель не уверена, что кадр можно показывать в общей ленте.') }}
        </p>
        <p v-if="entry.decision === 'discard'" class="modal-note">
          {{ t('В списке на удаление. Оригинал на диске.') }}
        </p>
        <div class="detail-actions">
          <button
            class="subtle-button"
            :disabled="locked"
            v-if="entry.decision !== 'discard'"
            @click="edit({ favourite: !entry.favourite })"
          >
            <Heart :size="16" :fill="entry.favourite ? 'currentColor' : 'none'" />
            {{ entry.favourite ? t('Убрать из избранного') : t('В избранное') }}
          </button>
          <button
            class="subtle-button"
            :disabled="locked"
            @click="edit({ manual_private: entry.visibility !== 1 })"
          >
            <component :is="entry.visibility === 1 ? Shield : EyeOff" :size="16" />
            {{ entry.visibility === 1 ? t('В общую ленту') : t('В приватное') }}
          </button>
          <button
            v-if="
              !review &&
              entry.decision !== 'discard' &&
              (entry.suggested || entry.duplicate_of || entry.decision || entry.visualScore > entry.score)
            "
            class="subtle-button"
            :disabled="locked"
            @click="edit({ decision: entry.decision === 'keep' ? null : 'keep' })"
          >
            <Check :size="16" />
            {{ entry.decision === 'keep' ? t('Отменить «Оставить»') : t('Оставить') }}
          </button>
          <button
            v-if="
              !review &&
              entry.visibility !== -1 &&
              (!entry.favourite || entry.decision === 'discard')
            "
            class="subtle-button caution"
            :disabled="locked"
            @click="edit({ decision: entry.decision === 'discard' ? null : 'discard' })"
          >
            {{ entry.decision === 'discard' ? t('Вернуть в ленту') : t('На удаление') }}
          </button>
        </div>
        <p v-if="!review && error" role="alert" class="error-box">{{ error }}</p>
      </aside>
    </div>
    <div v-if="review" class="decision-footer">
      <p v-if="error || undoError" role="alert" class="error-box">{{ error || undoError }}</p>
      <div class="decision-row">
        <span role="status">{{ t('Осталось') }} {{ remaining.toLocaleString(locale) }}</span>
        <button
          class="deletion-list text-button"
          :disabled="locked"
          :title="t('Посмотреть отмеченные файлы. Оригиналы остаются на диске до подтверждения')"
          @click="emit('open-deletions')"
        >
          {{ t('Список на удаление ·') }} {{ deletionCount.toLocaleString(locale) }} <ChevronRight :size="15" />
        </button>
        <button
          class="icon-button"
          :disabled="locked || !undo"
          :title="undoTitle(undo) || t('Нет решений для отмены')"
          :aria-label="t('Отменить решение')"
          @click="emit('undo')"
        >
          <Undo2 :size="17" />
        </button>
        <button
          class="subtle-button"
          :disabled="locked || !next"
          :aria-label="t('Пропустить')"
          :title="t('Следующий кадр без решения (→)')"
          @click="emit('move', 1)"
        >
          <SkipForward :size="16" /><span>{{ t('Пропустить') }}</span>
        </button>
        <button
          class="subtle-button keep"
          :aria-label="t('Оставить')"
          :disabled="locked"
          @click="decide('keep')"
        >
          <Check :size="17" />{{ t('Оставить') }} <kbd>K</kbd>
        </button>
        <button
          class="subtle-button caution"
          :aria-label="t('На удаление')"
          :title="t('Добавить в список на удаление. Оригинал останется на диске (D)')"
          :disabled="locked || !!entry.favourite"
          @click="decide('discard')"
        >
          <ListMinus :size="16" />{{ t('На удаление') }} <kbd>D</kbd>
        </button>
      </div>
    </div>
  </Modal>
</template>
