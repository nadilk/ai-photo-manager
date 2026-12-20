// The same evidence is used for cataloguing and for shortlisting personal
// rules. A brand or model number alone is not a measurement.
export const instrument =
  /велокомпьютер|(?:экран|дисплей|табло) (?:\S+ ){0,2}(?:тренаж[её]р|беговой дорожк|(?:электро)?(?:велосипед|самокат))/iu;
export const dashboard = /приборн\S* панел|панел\S* приборов|спидометр|одометр|манометр|тахометр/iu;
// A pressure sensor can be a dial, a bare electronic probe or a valve.
// Its name is only a reason to inspect the image.
export const pressureSensor = /(?:^|\s)датчик[а-яё]* (?:давления|температуры)(?![а-яё])/iu;
const reading =
  /\d\s*(?:км|миль|мили|милю|к?калори[йяию]|ккал|мин\/км|уд\/мин|ватт|вт)(?![а-яё])/iu;

export function hasReadout(label) {
  return (instrument.test(label) || dashboard.test(label)) && reading.test(label);
}

// The model often describes a results screen without transcribing the
// values. A device name alone can also be a menu, logo or error dialog.
export function workoutDisplay(label) {
  const match = label.match(
    /(?:экран[ае]?|диспле[йе]|табло) (?:\S+ ){0,2}?(?:фитнес[- ](?:трекер|браслет)|(?:вело)?тренаж[её]р|беговой дорожк|велокомпьютер)[а-яё]*/iu,
  );
  return match?.[0];
}

export function needsWorkoutCheck(label) {
  return (
    !!workoutDisplay(label) &&
    !hasReadout(label) &&
    !/скриншот|снимок экрана|ошибк|настройк|логотип|прерван|симулятор|в игре/iu.test(label)
  );
}

// Keep the literal phrase for the personal-rule evidence check.
export function weighingScale(label) {
  return label.match(
    /(?:^|[^а-яё])((?:(?:электронн|кухонн|напольн|цифров)[а-яё]+ )?вес(?:ы|ах|ов|ами))(?![а-яё])/iu,
  )?.[1];
}
