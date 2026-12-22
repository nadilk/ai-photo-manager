import { createHash } from 'node:crypto';
import { getSetting } from './db.js';
import { collections } from './catalog.js';

const hour = 3600000;
const localTime = (value) => Date.parse(value + 'Z');
const isOuting = (episode) => episode.scenic >= episode.count / 2;

function nearby(a, b) {
  if (a.country && b.country && a.country !== b.country) return false;
  if (a.lat == null || b.lat == null) {
    return a.city && b.city ? a.city === b.city : a.latest.slice(0, 10) === b.first.slice(0, 10);
  }
  const east = (a.lon - b.lon) * Math.cos(((a.lat + b.lat) * Math.PI) / 360);
  return Math.hypot(a.lat - b.lat, east) * 111 <= 45;
}

function continues(group, next) {
  const last = group.at(-1);
  if (!last || next.custom || last.custom || !nearby(last, next)) return false;
  const gap = localTime(next.first) - localTime(last.latest);
  const span = localTime(next.latest) - localTime(group[0].first);
  if (isOuting(last) && isOuting(next)) return gap <= 30 * hour && span <= 5 * 24 * hour;
  return gap <= 3 * hour && span <= 12 * hour && Boolean(last.social) === Boolean(next.social);
}

function summarize(episodes, language) {
  const count = episodes.reduce((sum, episode) => sum + episode.count, 0);
  const ranked = episodes.toSorted(
    (a, b) => b.favourite - a.favourite || b.score - a.score || b.count - a.count,
  );
  const cities = new Map();
  for (const episode of episodes) {
    if (episode.city) cities.set(episode.city, (cities.get(episode.city) || 0) + episode.count);
  }
  const places = [...cities].sort((a, b) => b[1] - a[1]).map(([city]) => city);
  const lead = ranked[0];
  const travel = episodes.some(isOuting);
  let title = lead.custom || lead.title;
  if (!lead.custom && episodes.length > 1 && travel && places.length) {
    title = places.slice(0, 2).join(language === 'en' ? ' and ' : ' и ');
  } else if (!lead.custom && !lead.named) {
    title = lead.social >= 2 ? (language === 'en' ? 'Together' : 'Вместе')
      : lead.city || (language === 'en' ? 'Moments of the day' : 'Моменты дня');
  }
  // Prefer different episodes, then different series within each episode.
  const covers = [
    ...new Set([
      ...ranked.map((episode) => episode.cover),
      ...ranked.flatMap((episode) => episode.picks?.split(',').map(Number) || []),
    ]),
  ].slice(0, 3);
  return {
    key: episodes.map((episode) => episode.key).join(','),
    title,
    count,
    covers,
    episodes,
    travel,
    location:
      travel && places.length && title.startsWith(places[0])
        ? lead.country
        : places[0] || lead.country,
    first: episodes[0].first,
    latest: episodes.at(-1).latest,
  };
}

export function buildStories(albums, language = 'ru') {
  const groups = [];
  for (const episode of albums.toSorted((a, b) => a.first.localeCompare(b.first))) {
    if (
      !episode.custom &&
      !episode.favourite &&
      (episode.count < 2 || (episode.scenic < 2 && episode.social < 2 && episode.named < 2))
    )
      continue;
    const group = groups.at(-1);
    if (group && continues(group, episode)) group.push(episode);
    else groups.push([episode]);
  }
  return groups
    .map(group => summarize(group, language))
    .filter((story) => story.count >= 3 || story.episodes[0].custom || story.episodes[0].favourite)
    .reverse();
}

function storySignature(story) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        story.episodes.map((episode) => [
          episode.key,
          episode.samples,
          episode.city,
          episode.country,
        ]),
      ),
    )
    .digest('hex');
}

export function storiesFor(db) {
  const saved = db.prepare('SELECT * FROM story_titles WHERE key=?');
  return buildStories(collections(db, 'event'), getSetting(db, 'language', 'ru')).map((story) => {
    const signature = storySignature(story);
    const row = saved.get(story.key);
    const title =
      row?.manual || story.episodes[0].custom || (row?.signature === signature ? row.title : null);
    return { ...story, signature, title: title || story.title, needsTitle: !title };
  });
}

export async function nameStories(db, generate, signal, limit = Infinity) {
  const save = db.prepare(`
    INSERT INTO story_titles(key,signature,title) VALUES (?,?,?)
    ON CONFLICT(key) DO UPDATE SET signature=excluded.signature,title=excluded.title
  `);
  for (const story of storiesFor(db)) {
    if (limit <= 0) break;
    if (!story.needsTitle) continue;
    signal.throwIfAborted();
    const samples = story.episodes.slice(0, 10).map((episode) => ({
      place: [episode.city, episode.country].filter(Boolean).join(', '),
      images: JSON.parse(episode.samples).slice(0, 3),
    }));
    const title = await generate(samples, signal);
    signal.throwIfAborted();
    save.run(story.key, story.signature, title);
    limit--;
  }
}
