import { dashboard, hasReadout, instrument, pressureSensor } from './instruments.js';
import { coversClip } from './video-quality.js';

// Grace period for ordinary readings and corroborated equipment records.
// Use the same clock for all rows in a grouping pass. A filesystem timestamp
// is not a capture date, and an unset camera clock is not evidence of age.
export const readoutGraceDays = 90;
const earliestCapture = Date.UTC(2000, 0, 1);

const paperwork =
  /документ|квитанци|платеж|оплат|договор|лицев\p{L}* счет|счет на |тариф|задолж|кассов|паспорт|бланк|гаранти|инструкци|(?:^|\s)(?:чек|акт)[аеу]?(?!\p{L})|\b(?:document|receipt|bill|invoice|payment|contract|account|warranty|instructions?)\b/u;
// A visible number is not by itself evidence of a serial or account identifier.
const identification =
  /серийн|заводск|инвентарн|регистрационн|номер\p{L}* (?:прибора|счетчика|модели|договора|лицевого)|(?:^|\s)модел|маркировк|(?:штрих|qr)[ -]?код|шильд|этикетк|наклейк|номинал|диапазон|характеристик|максимальн|\b(?:serial|model|nameplate|label|barcode|qr|rating|range|maximum|specifications?)\b/u;
const digitalMedium = /скриншот|снимок экрана|приложени|телефон|смартфон|\b(?:screenshot|app|phone)\b/u;
const notMeasurement =
  /симулятор|в игре|меню|настройк|логотип|ошибк|неисправ|прерван|выключ|погас|неразбор|нечитаб|неразлич|отсутству|не (?:видн|чита|показыва)|без (?:цифр|показани)|(?:^|\s)цел(?:ь|ев)|\b(?:game|simulator|menu|settings|target|goal|logo|error|broken|off|unreadable|no readings?)\b/u;
const achievementOrTrip =
  /рекорд|достижен|лучш\p{L}* (?:результат|врем)|соревнован|марафон|медал|побед|финиш|поездк|путешеств|маршрут|за рулем|на трассе|в движении|пробег|одометр|\b(?:record|personal best|achievement|race|marathon|medal|finish|trip|journey|route|driving|mileage|odometer)\b/u;
const health =
  /медицин|врач|пациент|больниц|кров|артериальн|напольн|похуден|экг|\b(?:medical|patient|hospital|blood|body|bathroom|ecg)\b/u;
// Personal results are records even if the visual classifier calls the
// close-up an inspection. Require a metric and output, never a device alone.
const personalMetrics = [
  [/тонометр|артериальн\p{L}* давлен|\bblood pressure\b/u, /\d\s*(?:\/\s*\d+|мм рт|mmhg)(?!\p{L})/u],
  [/глюкометр|глюкоз|сахар\p{L}* в крови|\b(?:glucometer|glucose|blood sugar)\b/u, /\d\s*(?:ммоль\/л|mmol\/l|mg\/dl|мг\/дл)(?!\p{L})/u],
  [/пульсоксиметр|сатурац|\b(?:pulse oximeter|oxygen saturation|spo2)\b/u, /\d\s*%/u],
  [/пульс в покое|\bresting heart rate\b/u, /\d\s*(?:уд\/мин|bpm)(?!\p{L})/u],
  [/температур\p{L}* тела|медицинск\p{L}* термометр|\b(?:body temperature|(?:body|medical) thermometer)\b/u, /\d\s*°\s*[сcf](?!\p{L})/u],
  [/вес\p{L}* тела|напольн\p{L}* вес|\b(?:body weight|bathroom scales?)\b/u, /\d\s*(?:кг|kg|lbs?)(?!\p{L})/u],
  [/индекс масс\p{L}* тела|(?:^|\s)имт(?!\p{L})|\b(?:body mass index|bmi)\b/u, /(?:имт|\bbmi)\s*[:=]?\s*\d/u],
];
const specification = /диапазон|максимальн|нагрузк|предел измерени|скидк|уценк|\b(?:range|maximum|capacity|rated|discount)\b/u;
const displayedNumber = /(?:показывает|отображает|показани[ея]|\b(?:reading|shows|displays))\s*[:=]?\s*\d/u;
// An abbreviated caption can name the result without transcribing the digits.
// Require an affirmative display statement and a measured quantity. A device
// name, an advertised feature or a unit on the casing is not a result.
const displayedMetric = /(?:показыва[ею]т|отобража[ею]т|на (?:дисплее|экране|табло))\s+(?:текущ\p{L}* )?(?:уровень (?:глюкозы|сахара|кислорода)|результат измерения|показания|сатураци|артериальное давление|температуру тела|вес тела|пульс в покое|индекс массы тела)|\b(?:shows?|displays?|showing|displaying) (?:the |a )?(?:current )?(?:results?|readings?|blood pressure|blood sugar|glucose level|oxygen saturation|body temperature|body weight|resting heart rate|bmi)\b/u;
const unreliable = /не (?:показыва|отобража)|разбит|поврежд|трещин|неисправ|не (?:вид|различ)|\b(?:no|not|failed|cracked|damaged|unavailable|missing)\b/u;

function personalValue(label) {
  if (specification.test(label) || unreliable.test(label) || identification.test(label)) return false;
  return personalMetrics.some(([metric, value]) => metric.test(label) &&
    (value.test(label) || displayedNumber.test(label) || displayedMetric.test(label)));
}

// A close-up can be taken at a gym or after a workout. Protect views of
// the surroundings and people actually doing the activity.
const surroundings =
  /пейзаж|панорам|закат|рассвет|вид из окна|(?:вид(?: на)?|на фоне|общий план|интерьер) (?:\S+ ){0,2}(?:(?:спорт)?зал|парк|город|лес|озер|мор[ея]|рек[уиа])|(?:^|\s)гор(?:ы|а|ах|е|н\p{L}*)?(?!\p{L})|\b(?:landscape|panorama|mountains?|sunset|scenery|view of (?:the )?gym|gym interior)\b/u;
const activity =
  /трениру[ею]тся|бежит|бегут|крут(?:ит|ят) педали|занима[ею]тся|выполня[ею]т упражнен|(?:бегун|спортсмен|велосипедист)|\b(?:runner|athlete|cyclist|exercising|working out|person running)\b/u;

// Match the kind of instrument and its output together. A model number,
// the bare dial, or a unit printed next to it is insufficient.
const meter = /счетчик|водомер|\b(?:water|gas|electric(?:ity)?|energy|heat) meter\b/u;
const utility = /электро(?:счетчик|энерги)|электрич|водомер|воды|водян|газ[ао]|тепл[ао]|\bmeter\b/u;
const consumption =
  /\d\s*(?:[мm]3|кубометр\p{L}*|куб\.?\s*м|квт\s*[·⋅*.-]?\s*ч|kwh|cubic meters?)(?!\p{L})/u;
const displayedConsumption =
  /(?:показывает|отображает|на (?:табло|дисплее)(?: (?:водомера|(?:электро)?счетчика))?) (?:текущ\p{L}* )?(?:потребление|расход) (?:воды|газа|тепла|электроэнергии|электричества)|\b(?:shows|displays) (?:current )?(?:consumption|usage)\b/u;
const reading =
  /(?:^|[^\p{L}])показани(?:я|ями|ем|е)(?!\p{L})|(?:показывает|отображает|на табло|на дисплее|на циферблате)\s*[:–+-]?\s*\d|\b(?:readings?\b|(?:shows|displays) \d)/u;
const pressure = /манометр|\bpressure gauge\b/u;
const pressureValue = /\d\s*(?:бар[аов]*|[кмг]?па|bars?|[kmh]?pa|psi)(?!\p{L})/u;
const ambient = /комнатн|уличн|наружн|воздуха|метеостанц|\b(?:room|outdoor|ambient|weather station)\b/u;
const temperature = /\d\s*°\s*[сcf](?!\p{L})/u;
const electrical = /мультиметр|вольтметр|амперметр|\b(?:multi|volt|am)meter\b/u;
const electricalValue = /\d\s*(?:м?[ва]|m?[va]|вольт\p{L}*|ампер\p{L}*|volts?|amps?)(?!\p{L})/u;

function measuredValue(label, checks) {
  // These checks already saw the physical display and digits. The caption
  // need not reproduce them. Respect an explicit negative on the same frame.
  if (checks.workout === 'other' || checks.scale === 'other') return false;
  if (checks.workout === 'readout' || checks.scale === 'readout') return true;
  if (personalValue(label)) return true;
  if (meter.test(label))
    return consumption.test(label) || (utility.test(label) && (reading.test(label) || displayedConsumption.test(label)));
  if (pressure.test(label) || (pressureSensor.test(label) && /давления|pressure/u.test(label)))
    return pressureValue.test(label) && reading.test(label);
  if (electrical.test(label)) return electricalValue.test(label) && reading.test(label);
  if (ambient.test(label) && /термометр|метеостанц|датчик температуры|thermometer|weather station|temperature sensor/u.test(label))
    return temperature.test(label) && reading.test(label);
  if (!hasReadout(label)) return false;
  // Distances and calories on an exercise display are results. A power
  // rating or a speed limit on a dashboard need explicit output evidence.
  if (dashboard.test(label)) return reading.test(label) && /\d\s*(?:км\/ч|km\/h|mph)/u.test(label);
  return instrument.test(label) && (reading.test(label) ||
    /\d\s*(?:км|к?калори\p{L}*|ккал|мин\/км|уд\/мин|km|miles?|kcal|bpm)(?!\p{L})/u.test(label));
}

export function pastGracePeriod(p, nowMs) {
  return Number.isSafeInteger(p.taken_ms) && p.taken_ms >= earliestCapture &&
    Number.isSafeInteger(nowMs) && nowMs - p.taken_ms >= readoutGraceDays * 86400000;
}

// Store evidence independently of personal rules, favourites and decisions.
// The catalog applies those overrides immediately, including on undo.
export function readoutReason(p, facts, nowMs) {
  if (!pastGracePeriod(p, nowMs) ||
      !['record', 'memory'].includes(facts.selection?.purpose)) return null;
  if (p.manual_category || !['screens', 'tech', 'everyday'].includes(p.category) ||
      (facts.pose && facts.pose !== 'not_posed') || p.topics?.includes('documents') ||
      facts.extraTopics?.includes('documents') || !isMeasurement(p, facts)) return null;
  const checks = facts.topicChecks ?? {};
  if (checks.scenery === 'landscape' || checks.park === 'park') return null;
  // Context can justify retention, but cannot supply the measurement.
  const context = normalize(p.label + ' ' + (facts.event ?? ''));
  return retainedContext(context) || identification.test(context) ? null : 'readout';
}

const normalize = text => text.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ');

function conflictingMedium(checks) {
  return checks?.desktop === 'desktop' || checks?.mobile === 'mobile' || checks?.article === 'article' ||
    checks?.editor === 'editor' || checks?.textCard === 'card';
}

function retainedContext(text, screen = false) {
  return (!screen && digitalMedium.test(text)) || notMeasurement.test(text) || paperwork.test(text) || achievementOrTrip.test(text) ||
    health.test(text) || personalMetrics.some(([metric]) => metric.test(text)) ||
    surroundings.test(text) || activity.test(text);
}

// A serial number can appear next to a result, on a bill or in a manual.
// None of those are standalone equipment labels.
export function protectedRecord(p, facts, screen = false) {
  const label = normalize(p.label);
  return conflictingMedium(facts.topicChecks) || retainedContext(label, screen) ||
    measuredValue(label, facts.topicChecks ?? {});
}

// Restrict practical video recommendations to short, well-sampled clips.
// A display seen during a longer event may be incidental.
export function shortRecord(p, facts) {
  return p.kind === 'photo' || (p.kind === 'video' && p.duration <= 30 &&
    coversClip(p.duration, facts.sampleTimes, facts.sampleTimes, 2));
}

// A verified measurement may be a record even when it should never expire.
export function isMeasurement(p, facts) {
  if (!p.label || !shortRecord(p, facts) || conflictingMedium(facts.topicChecks)) return false;
  const checks = facts.topicChecks ?? {};
  if (p.kind === 'video' && !['record', 'inspection'].includes(facts.selection?.purpose)) return false;
  const label = normalize(p.label);
  return measuredValue(label, checks) && !digitalMedium.test(label) && !notMeasurement.test(label);
}
