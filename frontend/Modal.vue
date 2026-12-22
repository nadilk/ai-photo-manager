<script setup>
import { t } from './i18n.js';
import { onMounted, ref } from 'vue';
import { X } from 'lucide-vue-next';

const props = defineProps({ title: String, wide: Boolean, busy: Boolean });
const emit = defineEmits(['close']);
const dialog = ref();
onMounted(() => dialog.value.showModal());

// Both the native backdrop and the dialog border target <dialog>. A drag
// from a child to the backdrop can also produce a click on their ancestor.
let press = null;
function onBackdrop(event) {
  if (event.target !== dialog.value) return false;
  const { left, right, top, bottom } = dialog.value.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right ||
    event.clientY < top || event.clientY >= bottom;
}

function startPress(event) {
  press = !props.busy && event.isPrimary && event.button === 0 && onBackdrop(event)
    ? { id: event.pointerId, x: event.clientX, y: event.clientY }
    : null;
}

function dismiss(event) {
  const start = press;
  press = null;
  if (!start || props.busy || !onBackdrop(event)) return;
  if (event.pointerId != null && event.pointerId !== start.id) return;
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 8) emit('close');
}
</script>

<template>
  <dialog
    ref="dialog"
    class="modal"
    :class="{ 'modal-wide': wide }"
    :aria-label="title"
    @cancel="busy && $event.preventDefault()"
    @close="emit('close')"
    @pointerdown.capture="startPress"
    @pointercancel.capture="press = null"
    @click.self="dismiss"
  >
    <section class="modal-shell">
      <header class="modal-heading">
        <h2>{{ title }}</h2>
        <button
          class="icon-button"
          type="button"
          :disabled="busy"
          :aria-label="t('Закрыть')"
          @click="emit('close')"
        >
          <X :size="20" />
        </button>
      </header>
      <slot />
    </section>
  </dialog>
</template>
