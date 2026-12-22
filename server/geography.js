import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import pointInPolygon from '@turf/boolean-point-in-polygon';

const countriesEn = new Intl.DisplayNames('en', { type: 'region' });
const countriesRu = new Intl.DisplayNames('ru', { type: 'region' });
const radians = Math.PI / 180;

export function distance(lat, lon, otherLat, otherLon) {
  const angle =
    Math.sin(((lat - otherLat) * radians) / 2) ** 2 +
    Math.cos(lat * radians) *
      Math.cos(otherLat * radians) *
      Math.sin(((lon - otherLon) * radians) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, angle)));
}

export async function loadGeography(directory, language = () => 'ru') {
  const [boundaries, archive] = await Promise.all([
    readFile(path.join(directory, 'countries.geojson'), 'utf8'),
    readFile(path.join(directory, 'cities1000.zip')),
  ]);
  const countries = JSON.parse(boundaries).features;
  const cities = strFromU8(unzipSync(archive)['cities1000.txt'])
    .trimEnd()
    .split('\n')
    .flatMap((line) => {
      const fields = line.split('\t');
      if (fields[7] === 'PPLX') return [];
      return [
        {
          english: fields[2] || fields[1],
          name:
            fields[3].split(',').find((alias) => /^[А-ЯЁ][А-ЯЁа-яё .-]+$/.test(alias)) || fields[1],
          lat: Number(fields[4]),
          lon: Number(fields[5]),
          code: fields[8],
        },
      ];
    });
  const byCountry = Map.groupBy(cities, (city) => city.code);

  return (lat, lon) => {
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      return {};
    }
    const feature = countries.find((entry) => pointInPolygon([lon, lat], entry));
    const code = feature?.properties.ISO_A2_EH ?? feature?.properties.ISO_A2;
    let closest;
    let nearest = code ? 35 : 8;
    for (const city of byCountry.get(code) ?? cities) {
      if (Math.abs(city.lat - lat) > nearest / 110) continue;
      const km = distance(lat, lon, city.lat, city.lon);
      if (km < nearest) {
        closest = city;
        nearest = km;
      }
    }
    const region = /^[A-Z]{2}$/.test(code) ? code : closest?.code;
    const en = language() === 'en';
    return {
      country: region ? (en ? countriesEn : countriesRu).of(region) : null,
      city: (en ? closest?.english : closest?.name) ?? null,
    };
  };
}
