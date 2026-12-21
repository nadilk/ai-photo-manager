<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
defineProps({ label: String, buttonClass: String });
const emit = defineEmits(['open']);
const queue = ref();
function close() {
  queue.value.open = false;
}
function dismiss(event) {
  if (queue.value?.open && !queue.value.contains(event.target)) close();
}
function keyboard(event) {
  if (event.key === 'Escape' && queue.value?.open) {
    event.preventDefault();
    close();
    queue.value.querySelector('summary').focus();
  }
}
onMounted(() => {
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('keydown', keyboard);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismiss);
  document.removeEventListener('keydown', keyboard);
});
defineExpose({ close });
</script>

<template>
  <details ref="queue" class="task-menu" name="header-menu" @toggle="queue?.open && emit('open')">
    <summary :class="buttonClass" :aria-label="label"><slot name="button" /></summary>
    <div class="task-popover"><slot /></div>
  </details>
</template>
