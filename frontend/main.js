import { createApp } from 'vue';
import { locale, t } from './i18n.js';
import App from './App.vue';
import './style.css';
import './archive.css';
import './review.css';

document.documentElement.lang = locale;
document.title = 'AI Photo Manager · ' + t('Библиотека');
createApp(App).mount('#app');
