<script setup>
import { t } from './i18n.js';
import { computed, ref, onMounted } from 'vue';
import { Check } from 'lucide-vue-next';
import Modal from './Modal.vue';
import { api, fileCount, image, formatBytes } from './library.js';

const emit = defineEmits(['close', 'done']);
const plan = ref(null);
const busy = ref(false);
const error = ref('');
const selected = computed(() => plan.value?.groups.filter((g) => g.enabled) ?? []);
const copies = computed(() => selected.value.reduce((sum, g) => sum + g.files.length - 1, 0));
const bytes = computed(() =>
  selected.value.reduce((sum, g) => sum + (g.files.length - 1) * g.files[0].size, 0),
);
async function load() {
  error.value = '';
  try {
    const data = await api('/review/copies');
    plan.value = {
      ...data,
      groups: data.groups.map((g) => ({ ...g, keep: g.files[0].id, enabled: true })),
    };
  } catch (e) {
    error.value = e.message;
  }
}
onMounted(load);
async function submit() {
  if (busy.value || !copies.value) return;
  busy.value = true;
  try {
    const result = await api('/review', {
      method: 'POST',
      body: {
        action: 'copies',
        revision: plan.value.revision,
        keep: selected.value.map((g) => g.keep),
      },
    });
    emit('done', result);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <Modal :title="t('Какую копию оставить?')" :busy="busy" @close="emit('close')" class="copy-review">
    <div class="copy-summary">
      <p>
        {{ t('Отметьте файл, который останется в библиотеке. Остальные попадут в список на удаление. На диске ничего не изменится.') }}
      </p>
      <label v-if="plan?.groups.length"
        ><input
          type="checkbox"
          :checked="selected.length === plan.groups.length"
          :indeterminate="selected.length > 0 && selected.length < plan.groups.length"
          :disabled="busy"
          @change="plan.groups.forEach((g) => (g.enabled = $event.target.checked))"
        />
        {{ t('Все группы ·') }} {{ selected.length }} {{ t('из') }} {{ plan.groups.length }}</label
      >
      <p v-if="plan?.groups.length === 500">
        {{ t('Показаны первые 500 групп. Следующие будут доступны после разбора.') }}
      </p>
    </div>
    <div class="copy-list">
      <p v-if="!plan && !error" role="status">{{ t('Проверяем совпадения…') }}</p>
      <p v-if="plan && !plan.groups.length">{{ t('Нет доступных пар. Проверьте подключение папок.') }}</p>
      <article v-for="group in plan?.groups" :key="group.files[0].id">
        <label
          ><input
            type="checkbox"
            v-model="group.enabled"
            :disabled="busy"
            :aria-label="t('Разобрать группу ') + group.files[0].path"
          />
          <img :src="image(group.files[0])" loading="lazy" alt="" />
        </label>
        <div>
          <small
            >{{ fileCount(group.files.length) }} {{ t('· совпадают байт в байт · по') }}
            {{ formatBytes(group.files[0].size) }}</small
          >
          <label
            v-for="file in group.files"
            :key="file.id"
            :class="{ keep: group.enabled && file.id === group.keep }"
          >
            <input
              type="radio"
              :name="'group' + group.files[0].id"
              :value="file.id"
              v-model="group.keep"
              :disabled="busy || !group.enabled || group.fixed"
            />
            {{ file.path }}
            <Check v-if="group.enabled && file.id === group.keep" :size="15" />
          </label>
          <small v-if="group.fixed">{{ t('Оставляем защищённый файл по вашему прежнему выбору.') }}</small>
        </div>
      </article>
    </div>
    <p v-if="error" role="alert" class="error-box">
      {{ error }} <button class="text-button" @click="load">{{ t('Обновить') }}</button>
    </p>
    <footer class="modal-footer">
      <span v-if="copies">{{ formatBytes(bytes) }}</span>
      <button class="subtle-button" @click="emit('close')" :disabled="busy">{{ t('Отмена') }}</button>
      <button class="primary-button" :disabled="!copies || busy || !!error" @click="submit">
        {{ t('В список на удаление ·') }} {{ fileCount(copies) }}
      </button>
    </footer>
  </Modal>
</template>
<style>
.modal.copy-review {
  width: min(790px, calc(100vw - 24px));
}
.copy-review .modal-shell {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 32px);
}
.copy-review input {
  accent-color: var(--accent);
  flex-shrink: 0;
  width: 16px;
  height: 16px;
}
.copy-summary,
.copy-list {
  padding: 14px 20px;
  font-size: 13px;
  line-height: 1.5;
}
.copy-summary p {
  color: var(--muted);
  margin: 0 0 9px;
}
.copy-review label {
  display: flex;
  align-items: center;
  gap: 9px;
  cursor: pointer;
}
.copy-list {
  overflow-y: auto;
  background: #121319;
  padding-block: 0;
  overscroll-behavior: contain;
}
.copy-list article {
  display: flex;
  gap: 16px;
  padding: 17px 0;
  border-top: 1px solid var(--line);
  align-items: flex-start;
  content-visibility: auto;
  contain-intrinsic-size: auto 130px;
}
.copy-list article > div {
  min-width: 0;
  flex: 1;
}
.copy-list img {
  width: 94px;
  height: 86px;
  object-fit: contain;
  border-radius: 6px;
  background: #090a10;
}
.copy-list small {
  color: var(--muted);
  font-size: 12px;
}
.copy-list div label {
  padding: 6px;
  margin-top: 4px;
  font-size: 12px;
  overflow-wrap: anywhere;
  border-radius: 6px;
}
.copy-list label.keep {
  color: var(--green);
  background: #1c302b;
}
.copy-list svg {
  margin-left: auto;
  flex-shrink: 0;
}
.copy-review footer span {
  align-self: center;
  margin-right: auto;
  color: var(--muted);
  font-size: 13px;
}
@media (max-width: 540px) {
  .copy-list article > label {
    flex-direction: column-reverse;
  }
  .copy-list img {
    width: 55px;
    height: 54px;
  }
  .copy-list article {
    gap: 8px;
  }
  .copy-list,
  .copy-summary {
    padding-inline: 10px;
  }
}
</style>
