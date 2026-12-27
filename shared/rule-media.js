// Narrow a single, explicit request about one medium. Leave compound rules,
// exceptions and descriptions of a medium inside another one to the model.
const request = /^(?:(?:предлагай|предложи|отправляй|помечай)(?: на (?:разбор|удаление))?|сохраняй|оставляй|удаляй|проверяй|keep|save|review|flag|discard|delete|suggest) (?:только |все |only |all )?(фото(?:графи[ию]|снимки)?|видео(?:ролики)?|photos?|pictures?|videos?)(?=$|\s)/u;
const photo = /(?:^|[^\p{L}])(?:фото\p{L}*|снимк\p{L}*|photos?|pictures?)(?!\p{L})/u;
const video = /(?:^|[^\p{L}])(?:видео\p{L}*|ролик\p{L}*|videos?|clips?)(?!\p{L})/u;
const compound = /[.,;:!?\n]|(?:^|\s)(?:кроме|но|если|предлагай|сохраняй|оставляй|удаляй|проверяй|except|but|unless|if|keep|save|review|discard|delete)(?=$|\s)/u;

export function ruleMedia(prompt) {
  const text = (prompt ?? '').trim().toLowerCase().replace(/[.!]$/, '').replace(/[ \t]+/g, ' ');
  const match = request.exec(text);
  if (!match || compound.test(text.slice(match[0].length)) || photo.test(text) === video.test(text)) return null;
  return photo.test(match[1]) ? 'photo' : 'video';
}
