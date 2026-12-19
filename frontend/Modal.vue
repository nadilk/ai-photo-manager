<script setup>
import { onMounted, ref } from 'vue';
import { X } from 'lucide-vue-next';

defineProps({ title: String, wide: Boolean });
const emit = defineEmits(['close']);
const dialog = ref();
onMounted(() => dialog.value.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    class="modal"
    :class="{ 'modal-wide': wide }"
    :aria-label="title"
    @close="emit('close')"
    @click.self="emit('close')"
  >
    <section class="modal-shell">
      <header class="modal-heading">
        <h2>{{ title }}</h2>
        <button class="icon-button" type="button" aria-label="Закрыть" @click="emit('close')">
          <X :size="20" />
        </button>
      </header>
      <slot />
    </section>
  </dialog>
</template>
