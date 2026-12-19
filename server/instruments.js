// The same evidence is used for cataloguing and for shortlisting personal
// rules. A brand or model number alone is not a measurement.
export const instrument =
  /велокомпьютер|(?:экран|дисплей|табло) (?:\S+ ){0,2}(?:тренаж[её]р|беговой дорожк|(?:электро)?(?:велосипед|самокат))/iu;
export const dashboard = /приборн\S* панел|панел\S* приборов|спидометр|одометр|манометр|тахометр/iu;
const reading =
  /\d\s*(?:км|миль|мили|милю|к?калори[йяию]|ккал|мин\/км|уд\/мин|ватт|вт)(?![а-яё])/iu;

export function hasReadout(label) {
  return (instrument.test(label) || dashboard.test(label)) && reading.test(label);
}
