import { formatDataAge } from './radar-frames.js';

// HA replaces state objects on updates. Keep the last reference for each
// configured entity, including entities that cannot currently be plotted.
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export function normalizeMarkerEntities(value, warn = () => {}) {
  if (value === undefined) return [];
  const entries = [];
  const seen = new Set();
  let invalid = !Array.isArray(value);
  for (const item of Array.isArray(value) ? value : []) {
    const { entity, name, color } = typeof item === 'string' ? { entity: item } : item ?? {};
    if (typeof entity !== 'string' || !ENTITY_ID.test(entity) ||
        (name !== undefined && (typeof name !== 'string' || !name.trim())) ||
        (color !== undefined && (typeof color !== 'string' || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)))) {
      invalid = true;
      continue;
    }
    if (seen.has(entity)) continue;
    seen.add(entity);
    entries.push({ entity, ...(name && { name: name.trim() }), ...(color && { color }) });
  }
  if (invalid) warn();
  return entries;
}

function coordinate(value, max) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= max ? number : null;
}

function pictureUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, window.location.href);
    return /^https?:$/.test(url.protocol) && url.origin === window.location.origin &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null; // Malformed picture URLs use the initials.
  }
}

function releasePicture(entry) {
  entry.request?.abort();
  entry.request = null;
  entry.image?.remove();
  entry.image = null;
  if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
  entry.objectUrl = null;
}

async function updatePicture(entry, url) {
  releasePicture(entry);
  entry.picture = url;
  if (!url) return;
  const request = new AbortController();
  entry.request = request;
  try {
    // Enforce the origin even if a local URL redirects to another server.
    const response = await fetch(url, { mode: 'same-origin', referrerPolicy: 'no-referrer', signal: request.signal });
    if (!response.ok) return;
    const blob = await response.blob();
    if (request.signal.aborted) return;
    const image = document.createElement('img');
    entry.image = image;
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.onerror = () => { if (entry.image === image) releasePicture(entry); };
    image.src = entry.objectUrl = URL.createObjectURL(blob);
    entry.button.appendChild(image);
  } catch {
    // An unavailable or blocked picture leaves the initials visible.
    if (entry.request === request) releasePicture(entry);
  }
}

function accessibleName(entry, locale) {
  const elapsed = Date.now() - Date.parse(entry.updated);
  const age = !Number.isFinite(elapsed) ? '' : elapsed < 60_000
    ? ' · Updated just now' : ` · Updated ${formatDataAge(elapsed, locale)} ago`;
  entry.button.setAttribute('aria-label', entry.name + age);
  entry.button.title = entry.name + age;
}

function inkColor(hex) {
  // WCAG relative luminance chooses the higher contrast of black and white.
  const rgb = hex.length === 4 ? [...hex.slice(1)].map(d => d + d) : hex.slice(1).match(/../g);
  const [r, g, b] = rgb.map(d => {
    const s = parseInt(d, 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff';
}

export class EntityMarkers {
  constructor(L, map, entities, card) {
    this.L = L;
    this.group = L.layerGroup().addTo(map);
    this.entities = entities;
    this.card = card;
    this.states = new Map();
    this.markers = new Map();
  }

  update(states, warn) {
    for (const config of this.entities) {
      const id = config.entity;
      const state = states?.[id];
      if (this.states.has(id) && this.states.get(id) === state) continue;
      this.states.set(id, state);
      if (!state && states) warn();
      const attr = state?.attributes;
      const lat = coordinate(attr?.latitude, 90);
      const lon = coordinate(attr?.longitude, 180);
      let entry = this.markers.get(id);
      if (!state || state.state === 'unavailable' || state.state === 'unknown' || lat === null || lon === null) {
        if (entry) {
          releasePicture(entry);
          this.group.removeLayer(entry.marker);
          this.markers.delete(id);
        }
        continue;
      }
      if (!entry) {
        entry = this.add(config, lat, lon);
        this.markers.set(id, entry);
      } else if (entry.lat !== lat || entry.lon !== lon) {
        entry.marker.setLatLng([lat, lon]);
        entry.lat = lat;
        entry.lon = lon;
      }
      const name = config.name || (typeof attr.friendly_name === 'string' && attr.friendly_name.trim()) || id.split('.')[1].replaceAll('_', ' ');
      if (entry.name !== name) {
        const words = name.split(/\s+/);
        entry.initials.textContent = ([...words[0]][0] + (words.length > 1 ? [...words.at(-1)][0] : '')).toUpperCase();
      }
      if (entry.name !== name || entry.updated !== state.last_updated) {
        entry.name = name;
        entry.updated = state.last_updated;
        accessibleName(entry, this.card._hass?.locale);
      }
      const url = pictureUrl(attr.entity_picture);
      if (entry.picture !== url) void updatePicture(entry, url);
    }
  }

  add({ entity, color }, lat, lon) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'entity-marker-button';
    if (color) {
      button.style.backgroundColor = color;
      button.style.color = inkColor(color);
    }
    const initials = document.createElement('span');
    button.appendChild(initials);
    const icon = this.L.divIcon({ className: 'entity-marker', html: button, iconSize: [32, 32] });
    const marker = this.L.marker([lat, lon], { icon, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(this.group);
    const entry = { lat, lon, button, initials, marker, picture: null };
    this.L.DomEvent.disableClickPropagation(button);
    button.addEventListener('focus', () => accessibleName(entry, this.card._hass?.locale));
    button.addEventListener('pointerenter', () => accessibleName(entry, this.card._hass?.locale));
    button.addEventListener('keydown', event => event.stopPropagation());
    button.addEventListener('click', () => this.card.dispatchEvent(new CustomEvent('hass-more-info', {
      bubbles: true, composed: true, detail: { entityId: entity },
    })));
    return entry;
  }

  destroy() {
    for (const entry of this.markers.values()) releasePicture(entry);
    this.group.remove();
  }
}
