import { createApp } from 'vue';
import App from './App.vue';
import './style.css';
import './archive.css';
import './review.css';

import { t } from './i18n.js';

document.title = 'AI Photo Manager · ' + t('Библиотека');
createApp(App).mount('#app');
