import { categories } from '../shared/library.js';

// Backfill existing observations locally. Keep the first topic as the card label.
const previousNames = { family: 'together', friends: 'together', pets: 'animals', work: 'tech' };
const animal =
  /(?:^|[^а-яё])(?:дельфин|кит[ауыое]?(?![а-яё])|морск\S+ (?:котик|лев|льв|свинк)|тюлен|карп[аыуое]?(?![а-яё])|рыб(?:к|ок|а|ы|у|ой|ами)|черепах|акул|кои(?![а-яё])|кошк|котён|котен|котят|кот(?:а|ом|у|ы|ов|ик\S*)?(?![а-яё])|собак|щен|пёс|песик|птиц|попуга|голуб[ьяеи]|утк|уток|лебед|аист|чаек|чайк|орёл|лошад|кон[ьяею]|олен|коров|енот|белк|обезьян|медвед|кролик|животн|насеком|бабочк|ящериц|зме[яию]|пингвин)/iu;
const imitation =
  /игруш|стату[яиэ]|скульптур|памятник|резинов|плюшев|рисунок|логотип|фигурк|чучел|изображени[ея] |принт|мультфильм|мем\s|мемн/iu;
const party =
  /день рождения|дня рождения|юбилей|свадьб|свадеб|именин|новогодн|новый год|выпускн|праздн|торжеств|воздушн\S* шар|со свеч/iu;
const screen =
  /скриншот|снимок экрана|экран (?:ноутбука|компьютера|телефона|монитора|смартфона)|интерфейс|настройки bios|рабочий стол windows|окно программы|результаты матча в игре/iu;

export function topicsFor(category, label = '', extra = []) {
  let main = previousNames[category] ?? category;
  const tags = new Set(extra.filter((key) => Object.hasOwn(categories, key) && key !== 'everyday'));
  // Limit secondary tags to visible subjects, not incidental props or inferred intentions.
  for (const tag of ['food', 'tech', 'screens', 'documents']) tags.delete(tag);
  if (!party.test(label)) tags.delete('celebrations');
  if (/бассейн|дельфин|аквариум/iu.test(label)) tags.delete('outdoors');
  if (/пруд|дельфин|бассейн/iu.test(label) && !/дворец|храм|город|здани/iu.test(label))
    tags.delete('travel');
  if (screen.test(label)) main = 'screens';
  if (/зубн\S+ паст|шампун|косметик|моющ\S+ средств/iu.test(label) && main === 'food')
    main = 'everyday';
  if (/селфи|портрет/iu.test(label)) tags.add('portraits');
  if (
    /(?:^|\s)(?:пара|вдвоём|вдвоем|группа (?:друзей|людей)|два человека|две девушки|семья)(?:\s|[.,]|$)/iu.test(
      label,
    )
  )
    tags.add('together');
  if (
    main === 'celebrations' &&
    !party.test(label) &&
    /шоу|бассейн|бассейне|концерт|сцене/iu.test(label)
  )
    main = 'everyday';
  if (imitation.test(label) || main === 'screens') {
    tags.delete('animals');
    if (main === 'animals') main = 'everyday';
  } else if (main === 'animals' || tags.has('animals') || (main !== 'food' && animal.test(label))) {
    if (main === 'outdoors' || (main === 'travel' && !/дельфин|бассейн/iu.test(label)))
      tags.add(main);
    if (main === 'animals' || /дельфин|морск\S+ котик|тюлен/iu.test(label) || main === 'everyday')
      main = 'animals';
    tags.add('animals');
  }
  if (main === 'everyday' && tags.size) main = tags.values().next().value;
  tags.delete(main);
  return [main, ...tags];
}

// Extend to missing frames only inside a tight, strongly supported animal sequence.
// Never propagate the subject across a whole trip, date or event.
export function completeAnimalSequence(series) {
  const examples = series.filter((p) => p.topics?.includes('animals') && !p.manual_category);
  if (!examples.length) return;
  for (const p of series) {
    if (
      !p.topics ||
      p.manual_category ||
      p.topics.includes('animals') ||
      !['everyday', 'outdoors', 'travel', 'together', 'portraits'].includes(p.topics[0])
    )
      continue;
    const nearby = examples.filter((other) => Math.abs(other.taken_ms - p.taken_ms) <= 20000);
    if (nearby.length >= 2 || (nearby.length && /бассейн|пруд|аквариум|вольер/iu.test(p.label)))
      p.topics.push('animals');
  }
}
