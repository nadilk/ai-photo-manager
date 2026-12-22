<script setup>
import { computed, onMounted, ref } from 'vue';
import { Images, Plus } from 'lucide-vue-next';
import Modal from './Modal.vue';
import { api, fileCount, image } from './library.js';
import { t } from './i18n.js';

const props = defineProps({ mode: String, route: Object, title: String, selection: Array, query: String });
const emit = defineEmits(['close', 'done']);
const action = ref(props.mode);
const name = ref(props.mode === 'manage' ? props.title : '');
const choices = ref([]);
const busy = ref(false);
const error = ref('');
const topic = props.route.view === 'category';
const titles = {
  create: t('Создать альбом'), add: t('Добавить в альбом'),
  manage: topic ? t('Настройки темы') : t('Настройки альбома'),
  remove: t('Убрать из альбома?'), delete: t('Удалить альбом?'),
  cover: t('Сделать обложкой?'),
};
const editing = computed(() => ['create', 'manage'].includes(action.value));
const items = props.selection.map(({ id, size, modified, decision }) => ({ id, size, modified, decision }));
const filter = Object.fromEntries(new URLSearchParams(props.query));
onMounted(async () => {
  if (action.value !== 'add') return;
  try {
    choices.value = await api('/collections/album');
    if (!choices.value.length) action.value = 'create';
  } catch (e) { error.value = e.message; }
});
async function send(command, key = props.route.key) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const result = await api('/albums', { method: 'POST', body: {
      kind: topic && !['create', 'add'].includes(command) ? 'category' : 'album',
      action: command, key, title: command === 'reset' ? '' : name.value, items, filter,
    } });
    emit('done', command, result);
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
}
</script>

<template>
  <Modal :title="titles[action]" :busy="busy" @close="emit('close')">
    <div class="modal-body">
      <p v-if="items.length">{{ fileCount(items.length) }}</p>
      <template v-if="action === 'add'">
        <button class="text-button" @click="action = 'create'"><Plus :size="15" />{{ titles.create }}</button>
        <button v-for="album in choices" :key="album.key" class="album-choice" :disabled="busy"
          @click="send('add', album.key)">
          <img v-if="album.cover" :src="image({ id: album.cover })" alt="" loading="lazy" />
          <Images v-else :size="32" />
          <span>{{ album.title }}</span><small>{{ fileCount(album.count) }}</small>
        </button>
      </template>
      <template v-else-if="editing">
        <label for="album-name">{{ t('Название') }}</label>
        <input id="album-name" autofocus class="full-input" v-model="name" maxlength="100" :disabled="busy"
          @keydown.enter.prevent="name.trim() && send(action === 'create' ? 'create' : 'rename')" />
        <template v-if="action === 'manage'">
          <p class="modal-note">{{ t('Для своей обложки нажмите «Выбрать» и отметьте один снимок. По умолчанию обложка выбирается по оценке.') }}</p>
          <button class="text-button" :disabled="busy" @click="send('auto')">{{ t('Автовыбор обложки') }}</button>
          <button v-if="topic" class="text-button" :disabled="busy" @click="send('reset')">{{ t('Вернуть название темы') }}</button>
          <button v-else class="text-button caution" :disabled="busy" @click="action = 'delete'">{{ t('Удалить альбом') }}</button>
        </template>
      </template>
      <img v-else-if="action === 'cover'" class="cover-preview" :src="image(selection[0])" :alt="title" />
      <p v-else>«{{ title }}»</p>
      <p v-if="['delete', 'remove', 'create'].includes(action)" class="modal-note">
        {{ t('Оригиналы останутся в своих папках. Другие альбомы не изменятся.') }}
      </p>
      <p v-if="error" role="alert" class="error-box">{{ error }}</p>
    </div>
    <footer class="modal-footer">
      <button class="subtle-button" :disabled="busy" @click="emit('close')">{{ t('Отмена') }}</button>
      <button v-if="action !== 'add'" class="primary-button" :disabled="busy || (editing && !name.trim())"
        @click="send(action === 'manage' ? 'rename' : action)">
        {{ action === 'delete' ? t('Удалить альбом') : action === 'remove' ? t('Убрать из альбома') :
          action === 'cover' ? t('Сделать обложкой') : action === 'create' ? titles.create : t('Сохранить') }}
      </button>
    </footer>
  </Modal>
</template>
<style scoped>
.album-choice { display:flex; align-items:center; gap:12px; padding:9px 0; width:100%; text-align:left; }
.album-choice img { width:42px; height:42px; border-radius:7px; object-fit:cover; }
.album-choice span { flex:1; overflow-wrap:anywhere; }
.album-choice small { color:var(--muted); }
.cover-preview { width:100%; max-height:42vh; object-fit:contain; }
.text-button { display:flex; margin:12px 0; }
.caution { color:#ffb2ad; }
</style>
