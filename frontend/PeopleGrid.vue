<script setup>
import { t } from './i18n.js';
import { computed, ref, watch } from 'vue';
import { Check, Eye, EyeOff, Merge, Plus, Undo2 } from 'lucide-vue-next';
import Modal from './Modal.vue';
import MoreAlbums from './MoreAlbums.vue';
import { api, count } from './library.js';

const props = defineProps({
  albums: Array,
  visible: Array,
  limit: Number,
  hidden: Boolean,
  initial: Number,
  loading: Boolean,
});
const emit = defineEmits(['open', 'hidden', 'saved', 'clear', 'more', 'reset-search']);
const selecting = ref(!!props.initial);
const selected = ref(props.initial ? [props.initial] : []);
const editing = ref(null);
const name = ref('');
const busy = ref(false);
const error = ref('');
const portraits = computed(() =>
  selected.value.map((id) => props.albums.find((p) => p.key === id)).filter(Boolean),
);
const actions = {
  merge: [t('Объединить портреты'), t('Объединить')],
  rename: [t('Имя человека'), t('Сохранить')],
  undo: [t('Разделить портреты?'), t('Отменить объединение')],
};
watch(
  () => props.initial,
  (id) => {
    if (id) {
      selecting.value = true;
      selected.value = [id];
    }
  },
);
function reset() {
  selecting.value = false;
  selected.value = [];
  editing.value = null;
  error.value = '';
  emit('clear');
}
function toggle(person) {
  if (!selecting.value) return emit('open', 'person', person.key, person.title);
  if (selected.value.includes(person.key))
    selected.value = selected.value.filter((id) => id !== person.key);
  else if (selected.value.length < 100) selected.value.push(person.key);
  else error.value = t('За один раз можно объединить до 100 портретов.');
}
async function edit(action, people) {
  editing.value = { action, people, shared: [], keep: {} };
  name.value = people.find((p) => p.title)?.title || '';
  error.value = '';
  if (action !== 'merge') return;
  const form = editing.value;
  try {
    const shared = await api('/people/merge-preview', {
      method: 'POST',
      body: { ids: people.map((p) => p.key) },
    });
    if (editing.value === form) form.shared = shared;
  } catch {
    // Optional preview only. Saving recomputes the choices inside the transaction.
  }
}
async function change(id, body, message) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await api('/people/' + id, { method: 'PATCH', body });
    reset();
    emit('saved', message);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}
function save() {
  const {
    action,
    people: [person, ...rest],
  } = editing.value;
  if (action === 'undo')
    return change(person.key, { undo: person.lastMerge }, t('Портреты разделены'));
  if (action === 'rename') return change(person.key, { name: name.value.trim() }, t('Имя сохранено'));
  return change(
    person.key,
    { merge: rest.map((p) => p.key), name: name.value.trim(), keep: editing.value.keep },
    t('Портреты объединены'),
  );
}
</script>

<template>
  <div class="people-tools">
    <template v-if="selecting">
      <strong>{{ t('Выбрано ·') }} {{ portraits.length }}</strong>
      <button class="text-button" @click="reset">{{ t('Отмена') }}</button>
      <button
        class="primary-button"
        :disabled="portraits.length < 2"
        @click="edit('merge', portraits)"
      >
        {{ t('Объединить') }}
      </button>
    </template>
    <template v-else>
      <button v-if="!hidden && albums.length > 1" class="subtle-button" @click="selecting = true">
        <Merge :size="16" /> {{ t('Объединить портреты') }}
      </button>
      <button
        class="text-button"
        @click="
          reset();
          emit('hidden', !hidden);
        "
      >
        <component :is="hidden ? Eye : EyeOff" :size="15" /> {{ hidden ? t('Все люди') : t('Скрытые') }}
      </button>
    </template>
  </div>
  <p v-if="error && !editing" class="error-box">{{ error }}</p>
  <p v-if="!albums.length && !loading" class="modal-note">
    {{ hidden ? t('Скрытых людей нет.') : t('Здесь появятся люди, найденные на нескольких снимках.') }}
  </p>
  <p v-else-if="!visible.length && !loading" class="modal-note">
    {{ t('По этому имени никого не нашли.') }}
    <button class="text-button" @click="emit('reset-search')">{{ t('Сбросить поиск') }}</button>
  </p>
  <div class="people-grid">
    <article v-for="p in visible.slice(0, limit)" :key="p.key" class="portrait">
      <button
        :data-album="p.key"
        class="portrait-photo"
        :aria-pressed="selecting ? selected.includes(p.key) : undefined"
        :aria-label="
          (selecting ? t('Выбрать') : t('Открыть')) + ' · ' + (p.title || count(p.count) + t(' фото'))
        "
        @click="hidden ? null : toggle(p)"
        :disabled="hidden"
      >
        <img :src="'/api/faces/' + p.face" alt="" loading="lazy" draggable="false" />
        <span v-if="selecting" class="check"
          ><Check v-if="selected.includes(p.key)" :size="15"
        /></span>
      </button>
      <button v-if="!hidden && !selecting" class="portrait-name" @click="edit('rename', [p])">
        <template v-if="p.title">{{ p.title }}</template>
        <template v-else><Plus :size="13" /> {{ t('Добавить имя') }}</template>
      </button>
      <strong v-else-if="p.title">{{ p.title }}</strong>
      <small>{{ count(p.count) }} {{ t('фото') }}</small>
      <button
        v-if="!selecting"
        :class="hidden ? 'restore' : 'hide'"
        :disabled="busy"
        :aria-label="hidden ? t('Вернуть в список') : t('Скрыть из списка')"
        :title="
          hidden ? t('Вернуть в список') : t('Скрыть из списка людей. Фотографии останутся в библиотеке.')
        "
        @click="
          change(
            p.key,
            { hidden: !hidden },
            hidden ? t('Портрет снова в списке') : t('Портрет перемещён в «Скрытые»'),
          )
        "
      >
        <component :is="hidden ? Eye : EyeOff" :size="16" />
        <span v-if="hidden">{{ t('Вернуть') }}</span>
      </button>
      <button v-if="!selecting && !hidden && p.lastMerge" class="undo" @click="edit('undo', [p])">
        <Undo2 :size="13" /> {{ t('Разделить') }}
      </button>
    </article>
  </div>
  <MoreAlbums v-if="limit < visible.length" :key="limit" @more="emit('more')" />
  <Modal
    v-if="editing"
    :title="actions[editing.action][0]"
    @close="
      editing = null;
      error = '';
    "
  >
    <form @submit.prevent="save">
      <div class="modal-body">
        <div class="portraits">
          <img
            v-for="p in editing.people"
            :key="p.key"
            :src="'/api/faces/' + p.face"
            :alt="p.title || ''"
          />
        </div>
        <p v-if="editing.action === 'undo'" class="modal-note">
          {{ t('Последнее объединение будет отменено. Новые снимки останутся в текущей группе.') }}
        </p>
        <template v-else>
          <input
            v-model="name"
            maxlength="60"
            class="full-input"
            :aria-label="t('Имя человека')"
            :placeholder="editing.action === 'merge' ? t('Общее имя (необязательно)') : t('Имя')"
            autofocus
          />
          <section v-if="editing.shared.length" class="shared">
            <p class="modal-note">
              {{ t('На общих фото отмечено самое похожее лицо. Нажмите на другое, чтобы изменить выбор.') }}
            </p>
            <div v-for="group in editing.shared" :key="group.photo" class="choices">
              <img
                :src="'/api/photos/' + group.photo + '/thumb'"
                :alt="t('Общий снимок')"
                loading="lazy"
              />
              <button
                v-for="(face, index) in group.faces"
                :key="face"
                type="button"
                :aria-label="t('Выбрать лицо ') + (index + 1)"
                :aria-pressed="(editing.keep[group.photo] ?? group.keep) === face"
                :disabled="busy"
                @click="editing.keep[group.photo] = face"
              >
                <img :src="'/api/faces/' + face" alt="" loading="lazy" />
                <Check v-if="(editing.keep[group.photo] ?? group.keep) === face" :size="16" />
              </button>
            </div>
          </section>
        </template>
        <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      </div>
      <footer class="modal-footer">
        <button
          type="button"
          class="subtle-button"
          :disabled="busy"
          @click="
            editing = null;
            error = '';
          "
        >
          {{ t('Отмена') }}
        </button>
        <button
          class="primary-button"
          :disabled="busy || (editing.action === 'rename' && !name.trim())"
        >
          {{ actions[editing.action][1] }}
        </button>
      </footer>
    </form>
  </Modal>
</template>

<style scoped>
.people-tools {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  position: sticky;
  top: 68px;
  background: #111217;
  padding: 10px 0;
  margin-bottom: 18px;
  z-index: 3;
  font-size: 13px;
}
.portrait {
  position: relative;
  text-align: center;
  min-width: 0;
}
.people-grid .portrait-photo {
  position: relative;
  padding: 0;
  width: min(100%, 174px);
  margin: 0 auto 10px;
}
.portrait-photo img {
  display: block;
}
.portrait-photo[aria-pressed='true'] img {
  outline: 3px solid var(--accent);
  outline-offset: 3px;
}
.check {
  position: absolute;
  right: 4%;
  bottom: 4%;
  display: grid;
  place-items: center;
  width: 25px;
  height: 25px;
  background: var(--raised);
  border: 1px solid #787882;
  border-radius: 50%;
}
[aria-pressed='true'] .check {
  background: var(--accent);
  color: #201b12;
}
.people-grid .portrait-name,
.people-grid .restore,
.people-grid .undo {
  display: flex;
  flex-direction: row;
  justify-content: center;
  margin: 0 auto;
  padding: 4px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.people-grid .portrait-name:hover,
.people-grid .restore:hover,
.people-grid .undo:hover {
  color: var(--accent);
}
.people-grid .hide {
  position: absolute;
  top: 0;
  right: 0;
  padding: 7px;
  border-radius: 50%;
  background: #181920e6;
  color: var(--muted);
}
.people-grid .hide:hover {
  color: white;
}
.people-grid .undo {
  color: var(--muted);
  font-size: 11px;
}
.portrait small {
  display: block;
}
.portraits {
  max-height: 31vh;
  overflow-y: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 10px;
}
.portraits img {
  width: 76px;
  height: 76px;
  border-radius: 50%;
}
.shared {
  margin-top: 16px;
  max-height: 26vh;
  overflow-y: auto;
}
.choices {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 8px 4px;
  overflow-x: auto;
}
.choices > img {
  width: 76px;
  height: 56px;
  border-radius: 6px;
  object-fit: contain;
  background: #111217;
}
.choices button {
  position: relative;
  padding: 2px;
  border: 2px solid transparent;
  border-radius: 50%;
}
.choices button[aria-pressed='true'] {
  border-color: var(--accent);
}
.choices button img {
  display: block;
  width: 48px;
  height: 48px;
  border-radius: 50%;
}
.choices svg {
  position: absolute;
  bottom: 0;
  right: 0;
  border-radius: 50%;
  background: var(--accent);
  color: #201b12;
}
</style>
