// Search the bundled radar list by station or place name, state, radar
// number or BOM product ID, for the editor's station picker.
import { parseStationProductId } from './station-products.js';

const STATE_NAMES = Object.freeze({
  NSW: 'New South Wales',
  NT: 'Northern Territory',
  QLD: 'Queensland',
  SA: 'South Australia',
  TAS: 'Tasmania',
  VIC: 'Victoria',
  WA: 'Western Australia',
});

export function getStateName(state) {
  return STATE_NAMES[state] ?? state;
}

function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => (word === 'mount' ? 'mt' : word));
}

/**
 * Return the stations matching every word of the query, best matches first:
 * names that start with the query, then names with a word starting with it,
 * then other matches (state, place in brackets, radar number). Ties keep the
 * list's own order. An empty query returns every station.
 */
export function searchRadarStations(query, stations) {
  const words = fold(query);
  if (!words.length) return stations.slice();
  const product = parseStationProductId(String(query));
  const ranked = [];
  stations.forEach((station, index) => {
    if (product) {
      if (product.radarId === station.id) ranked.push({ station, index, rank: 0 });
      return;
    }
    const nameWords = fold(station.name);
    const haystack = [...nameWords, ...fold(station.state), ...fold(getStateName(station.state))];
    const matches = words.every((word) => (/^\d+$/.test(word)
      ? word.replace(/^0+(?=\d)/, '') === station.id
      : haystack.some((candidate) => candidate.startsWith(word))));
    if (!matches) return;
    const joined = nameWords.join(' ');
    const phrase = words.join(' ');
    const rank = joined.startsWith(phrase) ? 0 : nameWords.some((word) => word.startsWith(words[0])) ? 1 : 2;
    ranked.push({ station, index, rank });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ station }) => station);
}
