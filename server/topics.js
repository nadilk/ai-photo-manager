import { categories } from '../shared/library.js';
import { hasReadout } from './instruments.js';

// Backfill existing observations locally. Keep the first topic as the card label.
const previousNames = { family: 'together', friends: 'together', pets: 'animals', work: 'tech' };
const animal =
  /(?:^|[^а-яё])(?:дельфин|кит[ауыое]?(?![а-яё])|морск\S+ (?:котик|лев|льв|свинк)|тюлен|карп[аыуое]?(?![а-яё])|рыб(?:к|ок|а|ы|у|ой|ами)|черепах|акул|кои(?![а-яё])|кошк|котён|котен|котят|кот(?:а|ом|у|ы|ов|ик\S*)?(?![а-яё])|собак|щен|пёс|песик|птиц|попуга|голуб[ьяеи]|утк|уток|лебед|аист|чаек|чайк|орёл|лошад|кон[ьяею]|олен|коров|енот|белк|обезьян|медвед|кролик|хомяк|животн|насеком|бабочк|ящериц|зме[яию]|пингвин)|\b(?:dolphins?|whales?|seals?|fish|koi|turtles?|sharks?|cats?|kittens?|dogs?|pupp(?:y|ies)|birds?|ducks?|swans?|parrots?|pigeons?|eagles?|horses?|deer|cows?|squirrels?|monkeys?|bears?|rabbits?|hamsters?|animals?|insects?|butterfl(?:y|ies)|lizards?|snakes?|penguins?)\b/iu;
const imitation =
  /игруш|стату[яиэ]|скульптур|памятник|резинов|плюшев|рисун(?:ок|к)|логотип|фигурк|чучел|изображени(?:ем|[ея]) |принт|в виде |мультфильм|мем\s|мемн|скелет|муми[яиюе]|реконструкци[яиюе] .*динозавр|\b(?:toys?|stuffed|statues?|sculptures?|rubber|plush|drawing|logo|figurines?|print|cartoon|meme|skeleton|taxidermy)\b/iu;

// A toy beside an animal and a toy shaped like one require different verdicts.
// Only independent visual confirmation can override the imitation filter.
export function animalBesideProp(label) {
  const prop = imitation.exec(label);
  return Boolean(prop && animal.test(label.slice(0, prop.index)));
}
const party =
  /(?:день|дн[яею]|дн[её]м) рождения|юбилей|свадьб|свадеб|именин|новогодн|новый год|выпускн|праздн|торжеств|воздушн\S* шар|со свеч|фейерверк|салют|\b(?:birthday|anniversary|wedding|new year|christmas|graduation|celebration|party|balloons?|fireworks)\b/iu;
// A possible occasion is a reason to inspect a posed portrait, never
// proof by itself. In particular, a stage may just be a performance.
const eventSetting =
  /мероприяти|фотозон|выпуск|баннер|вечеринк|диплом|декор[а-яё]* арк|арк[а-яё]* с цвет|украшенн[а-яё]* [её]лк|шапк[а-яё]* сант|\b(?:event|photo booth|banner|diploma|decorated arch|santa hat)\b/iu;
const screen =
  /скриншот|снимок экрана|(?:экран|дисплей|табло) тренаж[её]ра|экран[ае]? (?:ноутбука|компьютера|телефона|монитора|смартфона|телевизора)|интерфейс|(?:настройк[аи]|меню|экран|параметры) (?:bios|uefi)\b|рабочий стол windows|окно программы|результаты матча в игре|\b(?:screenshot|screen capture|computer screen|phone screen|laptop screen|user interface|windows desktop|application window)\b/iu;
const record = /прейскурант|меню (?:ресторана|кафе|с ценами)|меню .*цен|кассовый чек|квитанци|\b(?:price list|restaurant menu|receipts?|invoices?)\b/iu;
const landscape =
  /(?:^|[^а-яё])(?:лес[ауе]?|лесн\S+|пруд\S*|рек(?:[аиуе]|о[йю]|ам|ами|ах)|холм(?:[аеуы]|ом|ов|ам|ами|ах|ист[а-яё]+)?|озер\S*|озёр\S*|мор[еяю]|побереж\S*|пляж\S*|гор(?:[ауы]|ой|ам|ами|ах)?|горн\S+|водопад\S*|вулкан\S*|пейзаж\S*|пол[ея]|долин\S+|скал\S*|роща|парк[аеу]?|деревь\S+|океан\S*|природ\S*|закат\S*|рассвет\S*|пальм\S*|тропическ\S+ растительност\S*|снежн\S+ склон\S*)(?![а-яё])|\b(?:forests?|ponds?|rivers?|hills?|lakes?|seas?|coast(?:line)?|beach|mountains?|waterfalls?|volcano|landscape|fields?|valleys?|cliffs?|parks?|trees|ocean|nature|sunset|sunrise|palm trees|meadows?)\b/iu;
const interior =
  /(?:^|\s)(?:в (?:комнате|квартире|офисе|спальне|ванной|помещении|гостиной|коридоре)|на кухне|за (?:рабочим столом|компьютером)|интерьер\S*|на (?:диване|кровати))(?![а-яё])|\b(?:indoors|in (?:a |the )?(?:room|apartment|office|bedroom|bathroom|kitchen|living room)|interior)\b/iu;
// A room may be the subject rather than a prepositional phrase in a caption.
const room =
  /(?:^|\s)(?:комната|спальня|гостиная|прихожая|кухня|диван(?:а|ом|е)?|кровать|кроватями|кроватью|гостиничный номер)(?![а-яё])|\b(?:room|bedroom|kitchen|sofa|couch|bed)\b/iu;
const personalItem =
  /(?:^|\s)(?:рюкзак|чемодан|сумк|кошел[её]к|обув|кроссово?к|туфл|ботино?к|стельк|одежд|куртк|пальто|футболк|флаг(?:[аиу]|ом|ов)?(?![а-яё]))|\b(?:backpack|suitcase|bag|wallet|shoes|boots|clothes|jacket|coat|t-shirt|flag)\b/iu;
const workplace =
  /(?:^|\s)(?:офис(?:а|е|ом)?(?![а-яё])|офисн\S* (?:пространств|холл|комнат|помещени)|коворкинг|переговорн\S* комнат)|\b(?:office|coworking|meeting room)\b/iu;
const cityView =
  /(?:^|[^а-яё])(?:фасад|архитектур|небоскр[её]б|здани|башн|город|улиц|площадь|панорама|вид из окна)|\b(?:facade|architecture|skyscrapers?|buildings?|tower|city|street|square|skyline|cityscape)\b/iu;
const residential =
  /(?:^|\s)(?:у дома|возле дома|во дворе дома|на даче|(?:частн|дачн)(?:ый дом|ого дома|ом доме))(?![-а-яё])|\b(?:backyard|private house|driveway)\b/iu;
const landmark =
  /музе[йяеюи]|памятник|достопримечательност|историческ|дворе?ц|храм|собор|замок|замк[аеу]|крепост|\b(?:museum|monument|landmark|palace|temple|cathedral|castle|fortress|lighthouse)\b/iu;
const builtScene = /(?:^|[^а-яё])(?:мост(?:а|у|ом|ы|ов|е)?|набережн[а-яё]+|жилые дома|крыши домов|авеню|проспект|аквапарк|площад[ьи]|мечеть|церков[ьи]|колокольн[а-яё]+)(?![а-яё])|\b(?:bridge|avenue|mosque|church|bell tower|promenade)\b/iu;

export function urbanScene(label) {
  return cityView.test(label) || landmark.test(label) || builtScene.test(label);
}

// Model tags are independent evidence for quality checks. For browsing, choose
// one people composition and one setting, preserving unrelated subjects.
export function browseTopics(raw, label, paired) {
  if (!raw || (!raw.includes('"portraits"') && !raw.includes('"travel"'))) return raw;
  const tags = JSON.parse(raw);
  let setting;
  if (tags.includes('travel') && tags.includes('outdoors')) {
    const caption = label ?? '';
    const [subject] = caption.split(/ на фоне | вдали | на заднем плане /iu);
    const city = urbanScene(subject);
    const nature = landscape.test(subject);
    setting = city !== nature ? (city ? 'travel' : 'outdoors')
      : landmark.test(subject) ? 'travel'
      : tags.find((tag) => tag === 'travel' || tag === 'outdoors');
  }
  const group = tags.includes('together') ||
    (tags.includes('portraits') && groupPortrait(label ?? '', paired));
  if (!setting && !group) return raw;
  const result = new Set();
  for (const tag of tags) {
    if (group && tag === 'portraits') result.add('together');
    else if (setting && (tag === 'travel' || tag === 'outdoors')) result.add(setting);
    else result.add(tag);
  }
  return JSON.stringify([...result]);
}

function groupPortrait(label, paired) {
  if (/коллаж|отражени|плакат|постер|портретн[а-яё]* фото|две фотографии|на заднем плане|на экране/iu.test(label))
    return false;
  if (paired) return true;
  // The face of a carried infant can be much smaller than the adult's.
  // Require both roles to avoid promoting a solo baby portrait.
  if (
    /(?:^|\s)(?:мать|отец|мама|папа|женщина|мужчина|девушка|парень|молодой человек)(?![а-яё])/iu.test(label) &&
    /(?: и | с |держит [^.!?]*|обнимает [^.!?]*)(?:младенц[а-яё]*|младенец|малыш[а-яё]*|реб[её]н[а-яё]*)/iu.test(label)
  ) return true;
  return /(?:двое|трое|четверо|два|две|двух|три|четыре) (?:друз[а-яё]+|друга|подруг[а-яё]*|людей|человек[а-яё]*|мужчин[а-яё]*|девуш[а-яё]+|лыжник[а-яё]+)|молодож[её]н|селфи пары|муж и жена|селфи с младенцем/iu.test(label);
}
const excursion =
  /(?:^|[^а-яё])(?:турист|поход[аеуы]?(?![а-яё])|смотров|троп[аеыу](?![а-яё])|крепост|перевал|канатн|фуникул|экскурс)|\b(?:tourist|hiking|trail|excursion|cable car|viewpoint)\b/iu;

// A technical object on display can be the subject of a museum visit.
export function museumExhibit(label) {
  if (/\b(?:shop|store|repair|price tag|sale)\b|магазин|продаж|ценник|ремонт|поломк|поврежден|неисправ|ярмарк/iu.test(label)) return false;
  const exhibit = /\b(?:exhibition|exhibit|display case)\b|выставк|экспозиц|экспонат/iu.test(label);
  const historic = /\b(?:antique|ancient|archaeological)\b|старинн|древн|античн|археологическ/iu.test(label);
  return (exhibit && historic) || ((exhibit || historic) && /\bmuseum\b|музе[йяеюи]/iu.test(label));
}
const selfie = /селфи|фотографиру(?:ет|ют) себя|снима(?:ет|ют) себя в зеркале|\b(?:selfie|self-portrait)\b/iu;
const gathering =
  /(?:^|\s)(?:пара|вдво[её]м|группа (?:друзей|людей|детей|взрослых|девушек|женщин|мужчин|парней|мальчиков|девочек|выпускников)|(?:два|три|четыре) (?:человека|мужчины|парня|мальчика|реб[её]нка)|(?:две|три|четыре) (?:девушки|женщины|девочки)|семья)(?![а-яё])|\b(?:couple|family|group of (?:friends|people|children|women|men)|(?:two|three|four) (?:[a-z-]+ ){0,2}(?:friends|people|children|women|men|girls|boys|adults))\b/iu;
// A plural subject alone could be an incidental crowd. Require evidence
// of a shared activity, such as a group pose or a meal at the same table.
const pluralPeople =
  /(?:^|\s)(?:дети|мальчики|девочки|парни|девушки|женщины|мужчины|друзья|взрослые|люди)(?![а-яё])|\b(?:children|boys|girls|women|men|friends|adults|people)\b/iu;
const sharedActivity =
  /позируют|позировали|делают селфи|обнимаются|(?:сидят|едят|ужинают|обедают|завтракают)\s[^.!?]*за (?:одним |общим |праздничным )?столом|вместе (?:едят|обедают|ужинают|завтракают)|\b(?:posing|pose|taking a selfie|hugging|eating together)\b/iu;
const subject =
  /(?:^|\s)(?:парень|мужчина|женщина|девушка|мальчик|девочка|реб[её]нок|мама|папа|сын|дочь|молодой человек)(?![а-яё])|\b(?:man|woman|boy|girl|child|mother|father|person)\b/iu;
const companion =
  /\s+с\s+(?:парнем|мужчиной|женщиной|девушкой|мальчиком|девочкой|реб[её]нком|младенцем|малышом|детьми|мамой|папой|сыном|дочерью|друзьями|подругой|другом|молодым человеком)(?![а-яё])|\b(?:with (?:a |an |the )?(?:man|woman|boy|girl|baby|child|friend))\b/iu;

// Require two human roles. A selfie supplies the photographer, but a
// generic "портрет с девушкой" alone does not imply a second person.
function together(label) {
  if (/\b(?:man|woman|boy|girl|mother|father)\b.{0,32}\b(?:and|with|holding|hugging) (?:a |an |the )?(?:man|woman|child|baby|boy|girl)\b/iu.test(label)) return true;
  if (gathering.test(label)) return true;
  if (pluralPeople.test(label) && sharedActivity.test(label)) return true;
  // A workshop is a shared activity even when everyone works on a
  // separate canvas. An illustration of a group is not a workshop.
  if (
    pluralPeople.test(label) &&
    /(?:^|\s)(?:рисуют|лепят|раскрашивают|пишут картины)\s/iu.test(label) &&
    /студи[ия]|заняти|мастер-класс|мастерско|мольберт|холст/iu.test(label) &&
    !/картин[ае] изображен|нарисован|иллюстраци|на экран/iu.test(label)
  )
    return true;
  // Captions can place the second person behind or next to the first.
  // Each side still needs a human subject, not a car, pet or reflection.
  const parts = label.split(/\s+(?:и|(?:рядом с|за|перед) н(?:им|ей)|позади н(?:его|е[её]))\s+/iu);
  if (parts.length > 1 && parts.filter((part) => subject.test(part)).length > 1) return true;
  const at = label.search(companion);
  if (at < 0) return false;
  const before = label.slice(0, at);
  return (
    (subject.test(before) || selfie.test(before)) &&
    !/плакат|рисунок|картин[аыуе]|фотографи[юя]|изображени[ея]|принт/iu.test(before)
  );
}
const performance = /концерт|лазерн\S+ шоу|на сцене|сцена с |\b(?:concert|on stage|stage lights|laser show)\b/iu;
// An empty stage, concert ticket or photo zone is not a live performance.
function livePerformance(label) {
  if (/билет|афиш|плакат|реклам|трансляци|по телевизору|на экране|пустая сцена/iu.test(label) ||
      /\b(?:tickets?|poster|broadcast|on TV|on screen|empty stage)\b/iu.test(label)) return false;
  if (/\b(?:concert|live music)\b/iu.test(label) ||
      (/\bstage\b/iu.test(label) && /\b(?:band|singer|perform\w*|musicians?)\b/iu.test(label))) return true;
  return (
    (/концертн[а-яё]+ площадк[а-яё]*/iu.test(label) && /толп[а-яё]* зрител/iu.test(label)) ||
    (/сценой|перед сцен[а-яё]*/iu.test(label) &&
      /толп|зрител|публик/iu.test(label) &&
      /выступлен|концертн|ночн[а-яё]+ мероприяти/iu.test(label)) ||
    /концертн[а-яё]+ площадк[а-яё]* с живой музыкой/iu.test(label) ||
    /(?:^|\s)концерт(?:а|е|у|ом|ы|ов)?(?![а-яё])/iu.test(label) ||
    (/(?:сцене|сценическ|концертн|под [а-яё]+ светом)/iu.test(label) &&
      /музыкант|исполнитель|певец|певиц|по[её]т|выступа|выступлени|игра[ею]т|артист/iu.test(label))
  );
}
// An event held outside does not imply natural scenery.
const playArea =
  /(?:^|\s)(?:(?:батутн|вер[её]вочн|игров)[а-яё]+ (?:парк|центр)[аеу]?|(?:игровой|детской) площадке)(?![а-яё])|\b(?:playground|trampoline park|play area)\b/giu;
const amusementVenue =
  /(?:^|\s)(?:(?:парк|центр)[аеу]? (?:развлечений|аттракционов)|развлекательн[а-яё]+ (?:парк|центр)[аеу]?)(?![а-яё])|\b(?:amusement park|theme park)\b/giu;
const venue =
  /автодром|гоночн\S+ (?:трек|трасс)|гонк\S* на (?:треке|трассе)|(?:ледов\S+|спортивн\S+) арен|на (?:открытом )?катке|стадион|аттракцион|на батуте|в спортивном зале|мероприяти\S* на (?:открытой )?площадке|\b(?:stadium|arena|race track|skating rink|gym)\b/iu;

// Only shortlist ambiguous captions. An unmentioned second person can
// still be clearly visible and must be checked against the image.
const humanRole =
  /(?:^|\s)(?:младен[а-яё]*|реб[её]н[а-яё]*|малыш[а-яё]*|мальчик[а-яё]*|девочк[а-яё]*|мужчин[а-яё]*|женщин[а-яё]*|парень|парня|парнем|девушк[а-яё]*|взросл[а-яё]*|человек[а-яё]*|мать|отец|мам[а-яё]*|пап[а-яё]*)(?![а-яё])|\b(?:baby|infant|child|toddler|boy|girl|man|woman|adult|person|mother|father|mom|dad)\b/giu;

export function mentionsOnePerson(label) {
  return (
    !together(label) &&
    !pluralPeople.test(label) &&
    !/двое|трое|четверо/iu.test(label) &&
    label.match(humanRole)?.length === 1
  );
}

export function mentionsPeople(label) {
  return Boolean(label?.match(humanRole) || pluralPeople.test(label) || gathering.test(label));
}

// A singular, stationary vehicle may be the subject. A road trip, traffic
// or a row of parked cars in a city view is not enough to trigger a check.
export function parkedVehicleCandidate(label) {
  // Model names often replace the noun in captions. A singular parking
  // verb is enough to request the same visual check, never to assign a tag.
  if (/\b(?:museum|exhibit|toy|model car|parked cars)\b|музе[йяеюи]|экспонат|игруш|макет|парковке стоят|стоят на парковке/iu.test(label))
    return false;
  if (/\bparked\b|(?:^|\s)(?:припаркован[ао]?|стоит на (?:парковке|стоянке))(?![а-яё])/iu.test(label))
    return true;
  return (
    /(?:^|\s)(?:автомобиль|машина|пикап|джип|внедорожник|седан|кроссовер|грузовик|легковушка|микроавтобус|фургон|кабриолет|спорткар|лимузин)(?![а-яё])/iu.test(
      label,
    ) && /(?:^|\s)(?:припаркован(?:ный|ная)|на (?:парковке|стоянке))(?![а-яё])/iu.test(label)
  );
}

export function topicsFor(category, label = '', extra = [], pose, checks = {}) {
  if (checks.editor === 'editor') return ['screens'];
  if (checks.article === 'article') return ['documents'];
  if (checks.painting === 'painting') return ['travel'];
  if (checks.textCard === 'card') return ['screens'];
  if (checks.equipmentPortrait === 'portrait' || checks.standingPortrait === 'portrait')
    return ['portraits'];
  if (checks.screenPortrait === 'clearFace' || checks.screenPortrait === 'softFace')
    return ['portraits'];
  if (checks.parkedVehicle === 'vehicle') return ['tech'];
  if (checks.meal === 'meal') return ['food'];
  if (checks.mobile === 'mobile')
    return category === 'documents' ? ['documents', 'screens'] : ['screens'];
  if (checks.surface === 'fragment') return ['everyday'];
  if (checks.desktop === 'desktop') return ['screens'];
  if (checks.workout === 'readout') return ['screens', 'tech'];
  if (checks.scale === 'readout') return ['tech'];
  const topics = inferTopics(category, label, extra, pose, checks).filter(
    (topic) =>
      !(topic === 'animals' && checks.animals === 'none') &&
      !(topic === 'together' && checks.together === 'solo') &&
      !(topic === 'screens' && checks.screens === 'physical') &&
      !(topic === 'tech' && checks.tech === 'belongings') &&
      !(topic === 'celebrations' && (checks.occasion ?? checks.celebrations) === 'ordinary') &&
      !(topic === 'food' && ['cleaning', 'flowers'].includes(checks.food)) &&
      !(topic === 'outdoors' && checks.outdoors === 'backdrop'),
  );
  if (checks.together === 'group' && topics.includes('portraits') && !topics.includes('together'))
    topics.push('together');
  if (checks.soloPortrait === 'closeUp' && topics.length === 1 && topics[0] === 'everyday')
    topics[0] = 'portraits';
  if (checks.park === 'park' && !topics.includes('outdoors')) {
    if (topics[0] === 'everyday') topics[0] = 'outdoors';
    else topics.push('outdoors');
  }
  if (
    (checks.portraits === 'closePair' || checks.groupPose === 'posed') &&
    topics.includes('together') &&
    !topics.includes('portraits')
  )
    topics.push('portraits');
  return topics.length ? topics : ['everyday'];
}

// A product's intended use does not establish that the animal is in frame.
// Keep an independent mention ("кошка у пакета корма для кошек") intact.
export function animalProductOnly(label) {
  const rest = label.replace(
    /\b(?:dog|cat|pet|bird|fish) (?:food|supplies|treats)|\bfor (?:cats|dogs|pets|birds)\b|(?:^|\s)(?:для|от|против)\s+(?:домашних\s+)?(?:насеком|комар|животн|кошк|кошек|котят|котов|собак|щенк|птиц|рыб)[а-яё]*/giu,
    ' ',
  );
  return rest !== label && !animal.test(rest);
}

export const heldSubject = /(?:в руке|в руках|на ладони|на руках) человека(?![а-яё])|\b(?:in (?:a |the )?person.s hand)\b/iu;

// An unknown species is not evidence of an empty scene. Only revisit a
// rejected primary subject, never an incidental tag or a product check.
export function wildlifeCandidate(primary, label) {
  return (
    primary === 'animals' &&
    !animalProductOnly(label) &&
    !imitation.test(label) &&
    !/скелет|череп(?:а|ы|ов)?(?![а-яё])|таксидерм|костюм|муляж|ископаем|вскрыт|разрезан/iu.test(
      label,
    ) &&
    !label.replace(heldSubject, '').match(humanRole) &&
    !pluralPeople.test(label)
  );
}

// A secondary tag with no matching subject in the caption can be genuine,
// especially on wide shots. Inspect it independently instead of requiring a keyword.
export function ambiguousTopics(topics, label, checks = {}, isPublic = false, posedEvent = false) {
  const pending = [];
  // A bag or clothing can also appear beside a device. Only drop the
  // primary hardware tag if a separate look confirms what is being shown.
  if (isPublic && topics[0] === 'tech' && !checks.tech && personalItem.test(label))
    pending.push('tech');
  if (
    isPublic &&
    topics.includes('screens') &&
    !checks.screens &&
    !screen.test(label) &&
    /игра(?:ет|ют) |аттракцион|интерактивн|прыга(?:ет|ют)|ката(?:ется|ются)|на площадке/iu.test(
      label,
    )
  )
    pending.push('screens');
  if (!party.test(label) && !checks.occasion && checks.celebrations !== 'celebration') {
    if (isPublic && posedEvent && eventSetting.test(label) && topics.includes('portraits'))
      pending.push('occasion');
    else if (topics.includes('celebrations') && !checks.celebrations) pending.push('celebrations');
  }
  if (topics.includes('food') && !checks.food && checks.meal !== 'meal') pending.push('food');
  if (
    topics.includes('animals') &&
    !checks.animals &&
    (topics[0] !== 'animals' || !animal.test(label) || (isPublic && animalProductOnly(label)))
  )
    pending.push('animals');
  if (
    topics.includes('outdoors') &&
    !checks.outdoors &&
    (topics.includes('celebrations') ||
      interior.test(label) ||
      performance.test(label) ||
      (isPublic && /декораци|задник|фотозон/iu.test(label)))
  )
    pending.push('outdoors');
  return pending;
}

export function needsSceneryCheck(primary, extras, topics, label, checks = {}) {
  if (checks.scenery || checks.outdoors) return false;
  if (primary === 'outdoors' && /на открытом воздухе/iu.test(label) && !landscape.test(label))
    return topics.includes('outdoors');
  // A waterfall in a swimming pool may be a shower or an artificial jet.
  // Retain explicit independent scenery, otherwise verify the surroundings.
  if (topics.includes('outdoors') && /бассейн/iu.test(label))
    return (
      !landscape.test(label.replace(/водопад[а-яё]*/giu, ' ')) &&
      !/(?:^|\s)сад(?:у|а|ом)?(?![а-яё])/iu.test(label)
    );
  return (
    primary === 'travel' &&
    extras.includes('outdoors') &&
    topics.includes('travel') &&
    !topics.includes('outdoors') &&
    (excursion.test(label) || /обочин|на трассе|за городом|загородн/iu.test(label))
  );
}

function inferTopics(category, label, extra, pose, checks) {
  let main = previousNames[category] ?? category;
  const tags = new Set(extra.filter((key) => Object.hasOwn(categories, key) && key !== 'everyday'));
  // A toy family or a face on a product isn't a group of people.
  const toy = /\b(?:toy|stuffed|plush)\b|игрушечн|игрушк|плюшев/iu.test(label) &&
    !label.match(humanRole) && !pluralPeople.test(label) &&
    !/(?:группа|компания) (?:людей|друзей|детей|взрослых)|семья с (?:детьми|реб[её]нком)/iu.test(label);
  if (toy) {
    if (main === 'together' || main === 'portraits') main = 'everyday';
    tags.delete('together');
    tags.delete('portraits');
  }
  if (main === 'documents' && /^(?:электро|газовый |водяной )?сч[её]тчик(?: |$)/iu.test(label) &&
      /показани|кубометр|квт/iu.test(label) && !record.test(label)) return ['tech'];
  if (main === 'tech' && /открыт[а-яё]* (?:браузер|програм|приложени)/iu.test(label) &&
      /ноутбук|монитор|компьютер/iu.test(label)) return ['screens', 'tech'];
  // Distinguish a screen mounted on stage from a concert watched on a device.
  if (
    main === 'screens' &&
    !screen.test(label) &&
    livePerformance(label) &&
    /больш[а-яё]+ экран/iu.test(label) &&
    /лазер|прожектор|сцене|толп/iu.test(label)
  )
    main = 'concerts';
  // Distinguish the medium from the scene it depicts. A photographed photo
  // can retain a clearly identified animal, but film characters are not portraits.
  const screenText =
    main === 'tech' &&
    tags.has('screens') &&
    /(?:надпись|текст)[^.!?]{0,120}на экране|на экране[^.!?]{0,80}(?:надпись|текст)/iu.test(label);
  if (main === 'screens' || screen.test(label) || screenText) {
    // A measured result on a physical device is also useful under hardware.
    const dash = tags.has('tech') && /приборн\S* панел|панел\S* приборов/iu.test(label);
    if ((hasReadout(label) || dash) && !/скриншот|снимок экрана|в игре|приложени|симулятор/iu.test(label))
      return ['screens', 'tech'];
    const wildlife =
      animal.test(label) &&
      !imitation.test(label) &&
      !/\b(?:game|interface|cartoon)\b|игр[аыеу]|интерфейс|мультфильм/iu.test(label);
    return wildlife ? ['screens', 'animals'] : ['screens'];
  }
  if (main === 'documents' || record.test(label)) return ['documents'];
  // The subject is the drawing itself, even if it depicts a meal.
  if (
    main === 'food' &&
    /^(?:ручн[а-яё]* |детск[а-яё]* )?(?:рисунок|иллюстрация|зарисовка|нарисованн[а-яё]*)(?![а-яё])/iu.test(
      label,
    )
  )
    return ['everyday'];
  if (
    main === 'outdoors' &&
    /(?:^|\s)зал(?:е|а)?(?![а-яё])/iu.test(label) &&
    /экспонат|музе[йяеюи]|экспозиц|выставочн/iu.test(label)
  )
    main = 'travel';
  if (['tech', 'everyday'].includes(main) && museumExhibit(label)) main = 'travel';
  // Limit secondary tags to visible subjects, not incidental props or inferred intentions.
  for (const tag of ['food', 'tech', 'screens', 'documents']) tags.delete(tag);
  if (!party.test(label) && checks.occasion !== 'celebration') tags.delete('celebrations');
  // Strip the entire venue name so that "парк" within it cannot count as
  // scenery. A separate forest, lake or urban park remains valid evidence.
  const withoutPlayArea = label.replace(playArea, ' ');
  const surroundings = withoutPlayArea.replace(amusementVenue, ' ');
  if (/бассейн|на открытом воздухе/iu.test(label) && checks.scenery === 'incidental') {
    if (main === 'outdoors') main = 'everyday';
    tags.delete('outdoors');
  }
  const blossom =
    /цветущ[а-яё]+ (?:куст|дерев|сад|клумб)/iu.test(surroundings) &&
    !/искусствен|декораци|фотозон|рисун|принт|в горшке/iu.test(label);
  const scenery = landscape.test(surroundings) || blossom || checks.scenery === 'landscape';
  const furnishedRoom = !scenery && room.test(label);
  if (!scenery) {
    tags.delete('outdoors');
    if (
      main === 'outdoors' &&
      (surroundings !== label ||
        furnishedRoom ||
        performance.test(label) ||
        interior.test(label) ||
        venue.test(label))
    )
      main = 'everyday';
  }
  if (/\b(?:pond|dolphin|pool)\b|пруд|дельфин|бассейн/iu.test(label) && !/дворец|храм|город|здани/iu.test(label))
    tags.delete('travel');
  // A routine setting can otherwise promote a weak secondary travel tag
  // to the primary category when an unsupported landscape tag is removed.
  const routineSetting =
    withoutPlayArea !== label || workplace.test(label) || residential.test(label) || furnishedRoom;
  if (routineSetting && !cityView.test(label) && !landmark.test(label)) {
    tags.delete('travel');
    if (main === 'travel') main = 'everyday';
  }
  if (/зубн\S+ паст|шампун|косметик|моющ\S+ средств/iu.test(label) && main === 'food')
    main = 'everyday';
  // A rejected statue tag should not suppress independent pose evidence.
  const posedAtExhibit = main === 'animals' && imitation.test(label) && mentionsPeople(label) &&
    !(checks.animals && checks.animals !== 'none' && animalBesideProp(label));
  // A rejected animal prediction must not suppress an independently posed
  // human subject. "In a person's hand" alone is not a portrait.
  const posedPerson =
    main === 'animals' &&
    checks.animals === 'none' &&
    mentionsOnePerson(label) &&
    (subject.test(label) || /^(?:младенец|малыш(?:ка)?|человек)(?![а-яё])/iu.test(label));
  // A posed person and the vehicle or equipment they stand beside can
  // both be subjects. A person operating a device isn't enough.
  const posedWithGear =
    main === 'tech' &&
    pose === 'clear' &&
    mentionsOnePerson(label) &&
    /(?:^|\s)(?:стоит|позирует) (?:у|с|перед|рядом с|возле|на фоне) /iu.test(label) &&
    !/игруш|манекен|рисунок|плакат|изображени/iu.test(label);
  if (
    posedWithGear ||
    selfie.test(label) ||
    /\bportrait\b|портрет|позиру(?:ет|ют) (?:перед камерой|для фото)/iu.test(label) ||
    (pose &&
      pose !== 'not_posed' &&
      (posedAtExhibit || posedPerson || !['tech', 'food', 'animals'].includes(main)))
  )
    tags.add('portraits');
  if (!toy && together(label)) tags.add('together');
  // A decorated venue alone isn't evidence for a secondary travel tag.
  if (
    (main === 'celebrations' || tags.has('celebrations')) &&
    (party.test(label) || (checks.occasion ?? checks.celebrations) === 'celebration') &&
    (main === 'portraits' || tags.has('portraits')) &&
    eventSetting.test(label) &&
    !cityView.test(label) &&
    !landmark.test(label) &&
    !excursion.test(label)
  )
    tags.delete('travel');
  const live = livePerformance(label);
  if (
    main === 'celebrations' &&
    checks.occasion !== 'celebration' &&
    !party.test(label) &&
    (live || /\b(?:show|pool|stage|concert)\b|шоу|бассейн|концерт|сцене/iu.test(label))
  )
    main = 'everyday';
  if (imitation.test(label) && !(animalBesideProp(label) && checks.animals && checks.animals !== 'none')) {
    tags.delete('animals');
    if (main === 'animals') main = 'everyday';
  } else if (main === 'animals' || tags.has('animals') || (main !== 'food' && animal.test(label))) {
    if (main === 'outdoors' || (main === 'travel' && !/дельфин|бассейн/iu.test(label)))
      tags.add(main);
    if (main === 'animals' || /\b(?:dolphin|seal)\b|дельфин|морск\S+ котик|тюлен/iu.test(label) || main === 'everyday')
      main = 'animals';
    tags.add('animals');
  }
  if (live && !tags.has('animals') && main !== 'animals') {
    if (main === 'everyday' || (main === 'tech' && /музыкант|игра[ею]т на/iu.test(label)))
      main = 'concerts';
    else tags.add('concerts');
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
      p.animalCheck === 'none' ||
      p.topics.includes('animals') ||
      !['everyday', 'outdoors', 'travel', 'together', 'portraits'].includes(p.topics[0])
    )
      continue;
    const nearby = examples.filter((other) => Math.abs(other.taken_ms - p.taken_ms) <= 20000);
    // Time proximity alone is not evidence. A portrait taken after the show
    // must not inherit wildlife from two neighbouring frames.
    if (nearby.length && /бассейн|пруд|аквариум|вольер/iu.test(p.label)) p.topics.push('animals');
  }
}
