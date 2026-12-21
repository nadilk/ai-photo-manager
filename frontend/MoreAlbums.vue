<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
const target = ref();
const emit = defineEmits(['more']);
let observer;
onMounted(() => {
  observer = new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting && target.value) emit('more');
    },
    { rootMargin: '0px 0px 800px' },
  );
  observer.observe(target.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>
<template><div ref="target" class="load-more" role="status">Загрузка…</div></template>
