// The same evidence is used for cataloguing and for shortlisting personal
// rules. A brand or model number alone is not a measurement.
export const instrument =
  /велокомпьютер|(?:экран|дисплей|табло) (?:\S+ ){0,2}(?:тренаж[её]р|беговой дорожк|(?:электро)?(?:велосипед|самокат))|\b(?:bike computer|treadmill display|treadmill screen|exercise bike display)\b/iu;
export const dashboard = /приборн\S* панел|панел\S* приборов|спидометр|одометр|манометр|тахометр|\b(?:dashboard|speedometer|odometer|pressure gauge|tachometer)\b/iu;
// A pressure sensor can be a dial, a bare electronic probe or a valve.
// Its name is only a reason to inspect the image.
export const pressureSensor = /(?:^|\s)датчик[а-яё]* (?:давления|температуры)(?![а-яё])|\b(?:(?:pressure|temperature) sensor)\b/iu;
const reading =
  /\d\s*(?:km\b|mph\b|miles?\b|kcal\b|bpm\b|watts?\b|км|миль|мили|милю|к?калори[йяию]|ккал|мин\/км|уд\/мин|ватт|вт)(?![а-яё])/iu;

export function hasReadout(label) {
  return (instrument.test(label) || dashboard.test(label)) && reading.test(label);
}

// The model often describes a results screen without transcribing the
// values. A device name alone can also be a menu, logo or error dialog.
export function workoutDisplay(label) {
  const match = label.match(
    /\b(?:fitness tracker|exercise bike|treadmill|smartwatch|bike computer) (?:screen|display)\b|(?:экран[ае]?|диспле[йе]|табло) (?:\S+ ){0,2}?(?:фитнес[- ](?:трекер|браслет)|(?:вело)?тренаж[её]р|беговой дорожк|велокомпьютер)[а-яё]*/iu,
  );
  // A watch may simply be an accessory. Only nominate activity displays
  // for the visual check, never a timepiece or a brand on its own.
  if (match) return match[0];
  if (/пульс|трениров|километр|ккал|уд\/мин|темп бег|шагов|vo2/iu.test(label))
    return label.match(/(?:^|\s)((?:(?:умн|спортивн)[а-яё]+ |смарт[- ])?час(?:ы|ах|ов)(?![а-яё]))/iu)?.[1];
}

export function needsWorkoutCheck(label) {
  return (
    !!workoutDisplay(label) &&
    !hasReadout(label) &&
    !/\b(?:screenshot|settings|error|logo|simulator|game)\b|скриншот|снимок экрана|ошибк|настройк|логотип|прерван|симулятор|в игре/iu.test(label)
  );
}

// Keep the literal phrase for the personal-rule evidence check.
export function weighingScale(label) {
  return label.match(/\b(?:(?:kitchen|digital|bathroom|weighing) )?scales?\b/iu)?.[0] ?? label.match(
    /(?:^|[^а-яё])((?:(?:электронн|кухонн|напольн|цифров)[а-яё]+ )?вес(?:ы|ах|ов|ами))(?![а-яё])/iu,
  )?.[1];
}
