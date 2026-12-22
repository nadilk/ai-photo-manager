<script setup>
import { t } from './i18n.js';
import { computed, ref } from 'vue';
import { Bell, ChevronRight, CircleAlert, Info } from 'lucide-vue-next';
import HeaderMenu from './HeaderMenu.vue';
import { api } from './library.js';

const props = defineProps({ items: { type: Array, default: () => [] } });
const emit = defineEmits(['model', 'folders', 'errors', 'error', 'read']);
const labels = { folders: t('Папки библиотеки'), errors: t('Показать файлы'), model: t('Настройки ИИ') };
const menu = ref();
const unread = computed(() => props.items.filter((item) => !item.read));
function act(action) {
  menu.value.close();
  emit(action);
}
async function markRead() {
  const ids = unread.value.map((item) => item.id);
  if (!ids.length) return;
  try {
    await api('/notifications', { method: 'POST', body: { action: 'read', ids } });
    emit('read', ids);
  } catch (error) {
    emit('error', error.message);
  }
}
</script>

<template>
  <HeaderMenu
    ref="menu"
    button-class="bell"
    :label="t('Уведомления, новых ') + unread.length"
    @open="markRead"
  >
    <template #button>
      <Bell :size="18" />
      <span v-if="unread.length" class="unread">{{ unread.length }}</span>
    </template>
    <div class="task-heading"><strong>{{ t('Уведомления') }}</strong></div>
    <p v-if="!items.length" class="modal-note">{{ t('Всё в порядке. Новых уведомлений нет.') }}</p>
    <ul v-else class="incidents">
      <li v-for="item in items" :key="item.id">
        <component
          :is="item.urgent ? CircleAlert : Info"
          :size="17"
          :class="{ urgent: item.urgent }"
        />
        <div>
          <strong>{{ item.title }}</strong>
          <p>{{ item.message }}</p>
          <button v-if="labels[item.action]" class="text-button" @click="act(item.action)">
            {{ labels[item.action] }} <ChevronRight :size="14" />
          </button>
        </div>
      </li>
    </ul>
  </HeaderMenu>
</template>

<style scoped>
.incidents {
  padding: 0;
  list-style: none;
  margin: 0;
  font-size: 13px;
  max-height: min(440px, 65dvh);
  overflow: auto;
}
.incidents li {
  padding: 13px 0;
  display: flex;
  gap: 10px;
  line-height: 1.4;
  border-top: 1px solid var(--line);
}
.incidents li:last-child {
  padding-bottom: 0;
}
.incidents p {
  color: var(--muted);
  margin: 4px 0;
}
.incidents svg {
  color: var(--muted);
}
.incidents svg.urgent {
  color: var(--accent);
}
.unread {
  position: absolute;
  top: 1px;
  right: 0;
  border-radius: 12px;
  background: var(--accent);
  color: #211b12;
  font-size: 10px;
  min-width: 15px;
  line-height: 15px;
  text-align: center;
  font-weight: 700;
}
</style>
