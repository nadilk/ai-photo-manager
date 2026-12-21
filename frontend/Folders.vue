<script setup>
import { onMounted, ref } from 'vue';
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderPlus,
  HardDrive,
  ScanLine,
  FolderMinus,
} from 'lucide-vue-next';
import Modal from './Modal.vue';
import { api, fileCount } from './library.js';

const props = defineProps({ sources: Array, sample: Boolean, initial: Boolean });
const emit = defineEmits(['close', 'change']);
const removing = ref(null);
const listing = ref(null);
const input = ref('');
const error = ref('');
const pending = ref(false);
const adding = ref(props.initial || !props.sources.length);

async function browse(dist) {
  if (pending.value) return;
  error.value = '';
  pending.value = true;
  try {
    listing.value = await api('/folders' + (dist ? '?path=' + encodeURIComponent(dist) : ''));
    input.value = listing.value.path || '';
  } catch (failure) {
    error.value = failure.message;
  } finally {
    pending.value = false;
  }
}

async function change(url, options, finish = false) {
  pending.value = true;
  error.value = '';
  try {
    await api(url, options);
    removing.value = null;
    emit('change');
    if (finish) emit('close');
  } catch (failure) {
    error.value = failure.message;
  } finally {
    pending.value = false;
  }
}

function add(sample = false) {
  return change('/sources', { method: 'POST', body: { path: input.value.trim(), sample } }, true);
}

onMounted(() => {
  if (adding.value) void browse();
});
</script>

<template>
  <Modal
    v-if="removing"
    :busy="pending"
    title="Отключить папку?"
    @close="
      removing = null;
      error = '';
    "
  >
    <div class="modal-body">
      <strong style="overflow-wrap: anywhere">{{ removing.path }}</strong>
      <p class="modal-note">
        {{ fileCount(removing.count) }}. Оригиналы останутся на диске. Из каталога исчезнут снимки
        этой папки вместе с оценками и вашими решениями.
      </p>
      <p v-if="error" role="alert" class="error-box">{{ error }}</p>
    </div>
    <footer class="modal-footer">
      <button
        autofocus
        class="subtle-button"
        :disabled="pending"
        @click="
          removing = null;
          error = '';
        "
      >
        Отмена
      </button>
      <button
        class="subtle-button caution"
        :disabled="pending"
        @click="change('/sources/' + removing.id, { method: 'DELETE' }, true)"
      >
        Отключить папку
      </button>
    </footer>
  </Modal>
  <Modal v-else :title="adding ? 'Добавить папку' : 'Папки библиотеки'" @close="emit('close')">
    <div class="modal-body">
      <p class="modal-note">
        AI Photo Manager следит за выбранными папками и добавляет новые файлы в каталог.
      </p>
      <ul v-if="!adding && sources.length" class="source-list">
        <li v-for="source in sources" :key="source.id">
          <Folder :size="18" />
          <div class="source-name">
            <strong>{{ source.path }}</strong><small>{{
              source.warning || fileCount(source.count)
            }}</small>
          </div>
          <button
            class="icon-button"
            title="Отключить папку"
            :aria-label="'Отключить папку ' + source.path"
            :disabled="pending"
            @click="
              removing = source;
              error = '';
            "
          >
            <FolderMinus :size="17" />
          </button>
        </li>
      </ul>
      <div v-if="adding" class="folder-browser">
        <form class="path-row" @submit.prevent="browse(input.trim())">
          <input
            v-model="input"
            :disabled="pending"
            aria-label="Путь к папке"
            placeholder="Введите путь к папке"
          />
          <button class="subtle-button" type="submit" :disabled="pending || !input">Перейти</button>
        </form>
        <div v-if="listing" class="folders-scroll">
          <button
            v-if="listing.path"
            :disabled="pending"
            class="folder-row"
            @click="browse(listing.parent)"
          >
            <ArrowUp :size="17" /> <span>На уровень выше</span>
          </button>
          <button
            v-for="entry in listing.folders"
            :key="entry.path"
            class="folder-row"
            :disabled="pending"
            @click="browse(entry.path)"
          >
            <component :is="listing.path ? Folder : HardDrive" :size="17" /><span>{{
              entry.name
            }}</span
            ><ChevronRight :size="15" />
          </button>
          <p v-if="listing.path && !listing.folders.length" class="folder-empty">
            Вложенных папок нет
          </p>
        </div>
      </div>
      <p v-if="error" role="alert" class="error-box">{{ error }}</p>
    </div>
    <footer class="modal-footer">
      <button
        v-if="sample && !sources.length"
        class="subtle-button"
        :disabled="pending"
        @click="add(true)"
      >
        Подключить photos
      </button>
      <button
        v-else-if="adding && sources.length && !initial"
        class="subtle-button"
        :disabled="pending"
        @click="
          adding = false;
          error = '';
        "
      >
        Назад
      </button>
      <button
        v-else-if="!adding && sources.length"
        class="subtle-button"
        :disabled="pending"
        @click="change('/control', { method: 'POST', body: { action: 'scan' } }, true)"
      >
        <ScanLine :size="16" /> Проверить папки
      </button>
      <button
        v-if="adding"
        class="primary-button"
        :disabled="pending || !input.trim()"
        @click="add()"
      >
        <FolderPlus :size="17" /> Подключить папку
      </button>
      <button
        v-else
        :disabled="pending"
        class="primary-button"
        @click="
          adding = true;
          browse();
        "
      >
        <FolderPlus :size="17" /> Добавить папку
      </button>
    </footer>
  </Modal>
</template>
