<script setup>
import { t } from './i18n.js';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Maximize, Minimize, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-vue-next';

defineProps({ src: String, poster: String, full: Boolean, convert: Boolean });
const emit = defineEmits(['fullscreen', 'error']);
const media = ref();
const current = ref(0);
const length = ref(0);
const paused = ref(true);
const buffering = ref(true);
const ended = ref(false);
const idle = ref(false);
const volume = ref(1);
const muted = ref(false);
const speed = ref(1);
const speeds = [1, 1.25, 1.5, 2, 0.5, 0.75];
const playLabel = computed(() =>
  ended.value ? t('Сначала') : paused.value ? t('Воспроизвести') : t('Пауза'),
);
let hideTimer, clickTimer;

function clock(seconds) {
  const t = Math.max(0, Math.floor(seconds));
  const pair = (n) => String(n).padStart(2, '0');
  return (
    (t >= 3600 ? Math.floor(t / 3600) + ':' : '') +
    pair(Math.floor(t / 60) % 60) +
    ':' +
    pair(t % 60)
  );
}
function wake() {
  idle.value = false;
  clearTimeout(hideTimer);
  if (!paused.value && !buffering.value) hideTimer = setTimeout(() => (idle.value = true), 2500);
}
function sync() {
  const v = media.value;
  paused.value = v.paused;
  ended.value = v.ended;
  length.value = Number.isFinite(v.duration) ? v.duration : 0;
  current.value = v.currentTime;
  buffering.value = !v.paused && v.readyState < 3;
  wake();
}
function toggle() {
  const v = media.value;
  if (v.paused)
    v.play().catch(() => {
      if (media.value) sync();
    });
  else v.pause();
}
function click(event) {
  clearTimeout(clickTimer);
  if (event.detail === 2) emit('fullscreen');
  else clickTimer = setTimeout(toggle, 220);
}
function seek(seconds) {
  if (!length.value) return;
  media.value.currentTime = current.value = Math.max(0, Math.min(length.value, seconds));
  wake();
}
function sound(value, silent = false) {
  volume.value = media.value.volume = Math.min(1, Math.max(0, value));
  muted.value = media.value.muted = silent || !volume.value;
  localStorage.setItem('apm-volume', String(volume.value));
  localStorage.setItem('apm-muted', String(muted.value));
  wake();
}
function mute() {
  sound(volume.value || 1, !muted.value);
}
function faster() {
  speed.value = media.value.playbackRate =
    speeds[(speeds.indexOf(speed.value) + 1) % speeds.length];
  wake();
}
function key(event) {
  if (event.shiftKey) return false;
  switch (event.code) {
    case 'Space':
      if (!event.repeat) toggle();
      break;
    case 'KeyM':
      if (!event.repeat) mute();
      break;
    case 'ArrowRight':
      seek(current.value + 5);
      break;
    case 'ArrowLeft':
      seek(current.value - 5);
      break;
    case 'ArrowUp':
      sound(volume.value + 0.05);
      break;
    case 'ArrowDown':
      sound(volume.value - 0.05);
      break;
    default:
      return false;
  }
  return true;
}
defineExpose({ key });
onMounted(() => {
  const saved = Number(localStorage.getItem('apm-volume') ?? 1);
  sound(Number.isFinite(saved) ? saved : 1, localStorage.getItem('apm-muted') === 'true');
  toggle();
});
onBeforeUnmount(() => {
  clearTimeout(hideTimer);
  clearTimeout(clickTimer);
  media.value.pause();
});
</script>

<template>
  <div class="player" :class="{ idle }" @pointermove="wake" @focusin="wake" @pointerdown="wake">
    <video
      ref="media"
      :src="src"
      :poster="poster"
      playsinline
      preload="metadata"
      @click="click"
      @timeupdate="current = $event.target.currentTime"
      @loadedmetadata="sync"
      @durationchange="sync"
      @playing="sync"
      @pause="sync"
      @ended="sync"
      @waiting="buffering = true"
      @canplay="sync"
      @error="emit('error')"
    />
    <span v-if="buffering" class="video-wait" role="status">{{
      convert ? t('Готовим видео…') : t('Загрузка…')
    }}</span>
    <button v-else-if="paused" class="stage-play" :aria-label="playLabel" @click="toggle">
      <component :is="ended ? RotateCcw : Play" :size="26" />
    </button>
    <div class="transport" role="group" :aria-label="t('Управление видео')">
      <input
        type="range"
        class="seek"
        min="0"
        :max="length || 1"
        step="0.05"
        :value="current"
        :disabled="!length"
        :style="{ '--fill': (100 * current) / (length || 1) + '%' }"
        :aria-label="t('Перемотка')"
        :aria-valuetext="clock(current)"
        @input="seek($event.target.valueAsNumber)"
      />
      <div class="video-row">
        <button :aria-label="playLabel" :title="playLabel + t(' · Пробел')" @click="toggle">
          <component :is="paused ? Play : Pause" :size="19" fill="currentColor" />
        </button>
        <output
          >{{ clock(current) }} <span>/ {{ clock(length) }}</span></output
        >
        <button
          :aria-label="muted ? t('Включить звук') : t('Выключить звук')"
          :title="t('Звук · M')"
          @click="mute"
        >
          <component :is="muted ? VolumeX : Volume2" :size="19" />
        </button>
        <input
          type="range"
          class="volume"
          min="0"
          max="1"
          step="0.01"
          :value="muted ? 0 : volume"
          :style="{ '--fill': (muted ? 0 : 100 * volume) + '%' }"
          :aria-label="t('Громкость')"
          @input="sound($event.target.valueAsNumber)"
        />
        <button
          class="speed"
          :title="t('Скорость воспроизведения')"
          :aria-label="t('Скорость ') + speed"
          @click="faster"
        >
          {{ speed }}×
        </button>
        <button
          :aria-label="full ? t('Выйти из полноэкранного режима') : t('На весь экран')"
          :title="t('Во весь экран · F')"
          @click="emit('fullscreen')"
        >
          <component :is="full ? Minimize : Maximize" :size="18" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.player {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  container-type: inline-size;
}
video {
  cursor: pointer;
}
.transport {
  position: absolute;
  inset: auto 14px 12px;
  padding: 0 13px 6px;
  background: #16171eea;
  backdrop-filter: blur(14px);
  border: 1px solid #ffffff1a;
  border-radius: 12px;
  transition: opacity 0.18s;
}
.idle:not(:has(:focus-visible)) .transport:not(:hover),
:global(.lightbox-stage:has(.player.idle) .stage-arrow:not(:hover, :focus-visible)) {
  opacity: 0;
  pointer-events: none;
}
.idle video {
  cursor: none;
}
.video-row {
  display: flex;
  align-items: center;
  gap: 7px;
}
.video-row button {
  border: 0;
  padding: 0 6px;
  height: 32px;
  min-width: 30px;
  border-radius: 6px;
  background: transparent;
  font-weight: 600;
  font-size: 13px;
  color: #f2f2f5;
}
.video-row button:hover {
  background: #ffffff15;
  color: var(--accent);
}
.video-row .speed {
  width: 54px;
}
output {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  margin-right: auto;
}
output span {
  color: #b2b4bf;
}
input[type='range'] {
  --track: linear-gradient(to right, var(--accent) var(--fill), #52545e var(--fill));
  appearance: none;
  background: var(--track) center / 100% 4px no-repeat;
  padding: 0;
  margin: 0;
  display: block;
  height: 23px;
  cursor: pointer;
  accent-color: var(--accent);
  touch-action: none;
}
input::-webkit-slider-thumb {
  appearance: none;
  height: 12px;
  width: 12px;
  border-radius: 50%;
  background: var(--accent);
}
input::-moz-range-thumb {
  background: var(--accent);
  border: 0;
}
.seek {
  width: 100%;
}
.volume {
  width: clamp(52px, 12cqw, 95px);
}
@container (max-width: 480px) {
  .video-row {
    gap: 2px;
  }
  .transport {
    inset: auto 6px 6px;
    padding: 0 6px 4px;
  }
  .video-row .volume {
    display: none;
  }
}
@container (max-width: 345px) {
  .video-row .speed {
    display: none;
  }
}
</style>
