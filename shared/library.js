// Physical moves report progress between batches. Selection and reversible
// catalogue decisions are independent of this and of gallery pagination.
export const recycleBatchSize = 32;

export const categories = {
  together: 'Пары и группы',
  portraits: 'Одиночные портреты',
  travel: 'Города и достопримечательности',
  celebrations: 'Праздники',
  concerts: 'Концерты и выступления',
  tech: 'Техника',
  screens: 'Снимки экранов',
  outdoors: 'Природа',
  food: 'Еда и напитки',
  animals: 'Животные',
  everyday: 'Повседневное',
  documents: 'Документы и записи',
};

export const criteria = {
  sharpness: 'Резкость',
  lighting: 'Свет',
  composition: 'Композиция',
  moment: 'Момент',
};

export const defects = {
  truncated: 'JPEG обрывается. Видна только доступная часть снимка',
  blur: 'Смазан главный объект',
  eyes: 'Закрытые или полузакрытые глаза',
  exposure: 'Потеря деталей из-за экспозиции',
  framing: 'Главный объект случайно обрезан',
  obstruction: 'Главный объект перекрыт',
  noise: 'Заметный шум или артефакты',
  duplicate: 'Точная копия другого снимка',
};

export const selectionReasons = {
  transient: 'Информация могла понадобиться для разовой задачи. С момента съёмки прошло не менее 90 дней. Проверьте, нужна ли ещё эта запись.',
  readout: 'На снимке старые показания прибора. Проверьте, нужны ли они ещё.',
  marking: 'В кадре маркировка или серийный номер. Проверьте, нужны ли ещё эти данные.',
  condition: 'Похоже, здесь снимали повреждение или ремонт. Нужен ли ещё этот кадр?',
  playback: 'Похоже, на видео переснят фильм, передача или игра с экрана',
  diagnostic: 'На видео виден технический журнал программы',
  inspection: 'Временный снимок для проверки деталей или замеров',
  fragment: 'В кадре только фрагмент без самостоятельного сюжета',
  accidental: 'Случайный кадр без различимого сюжета',
};

const reviewLabels = {
  transient: 'Разовая запись',
  readout: 'Показания прибора',
  marking: 'Маркировка товара',
  condition: 'Состояние предмета',
  playback: 'Пересъёмка экрана',
  diagnostic: 'Журнал программы',
  inspection: 'Временный снимок',
  fragment: 'Фрагмент без сюжета',
  accidental: 'Случайный кадр',
};

export function reviewReason(photo) {
  if (photo.duplicate_of) return defects.duplicate;
  if (photo.personal === 'review') return photo.label || 'По вашему правилу';
  if (photo.learned_review === 1) return 'По вашим решениям';
  return reviewLabels[photo.utilityReason ?? photo.purpose] || defects[photo.issue] || '';
}
