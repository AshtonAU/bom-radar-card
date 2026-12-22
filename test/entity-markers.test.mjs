import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeMarkerEntities } from '../src/entity-markers.js';

test('marker config accepts IDs and overrides, deduplicates and warns once for invalid entries', () => {
  let warnings = 0;
  const warn = () => warnings++;
  assert.deepEqual(normalizeMarkerEntities(undefined, warn), []);
  assert.deepEqual(normalizeMarkerEntities([], warn), []);
  assert.equal(warnings, 0);
  assert.deepEqual(normalizeMarkerEntities([
    'person.a', 'person.a', { entity: 'sensor.b', name: ' Car ', color: '#abc' },
    'zone.home', null, {}, [], 42, 'person', { entity: 'person.a', name: 3 },
    { entity: 'sensor.c', color: 'url(https://example.org)' },
  ], warn), [{ entity: 'person.a' }, { entity: 'sensor.b', name: 'Car', color: '#abc' }, { entity: 'zone.home' }]);
  assert.equal(warnings, 1);
  assert.deepEqual(normalizeMarkerEntities({ entity: 'person.a' }, warn), []);
  assert.equal(warnings, 2);
});
