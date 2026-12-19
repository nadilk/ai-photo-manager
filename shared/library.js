export const categories = {
  family: 'Семья',
  friends: 'Друзья',
  travel: 'Путешествия',
  celebrations: 'Праздники',
  work: 'Работа',
  outdoors: 'Природа',
  food: 'Еда',
  pets: 'Питомцы',
  everyday: 'Повседневное',
  documents: 'Документы',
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
  eyes: 'Неудачно закрыты глаза',
  exposure: 'Потеря деталей из-за экспозиции',
  framing: 'Главный объект случайно обрезан',
  obstruction: 'Главный объект перекрыт',
  noise: 'Заметный шум или артефакты',
  duplicate: 'Точная копия другого снимка',
};

export const selectionReasons = {
  inspection: 'Временный снимок для проверки деталей или замеров',
  fragment: 'В кадре только фрагмент без самостоятельного сюжета',
  accidental: 'Случайный кадр без различимого сюжета',
};

const reviewLabels = {
  inspection: 'Временный снимок',
  fragment: 'Фрагмент без сюжета',
  accidental: 'Случайный кадр',
};

export function reviewReason(photo) {
  if (photo.duplicate_of) return defects.duplicate;
  return reviewLabels[photo.purpose] || defects[photo.issue] || '';
}
