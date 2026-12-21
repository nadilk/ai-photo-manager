export const albumPage = 60;

const normalize = (value) => value.toLocaleLowerCase('ru').replaceAll('ё', 'е');
export function filterAlbums(albums, query, view, formatDate) {
  const words = normalize(query.trim()).split(/\s+/);
  if (!words[0]) return albums;
  return albums.filter((album) => {
    const fields = [album.title, album.city, album.location, album.latest, album.first];
    if (view === 'places') fields.push(album.key);
    if (album.latest) fields.push(formatDate(album.latest));
    const text = normalize(fields.join(' '));
    return words.every((word) => text.includes(word));
  });
}
