import assert from 'node:assert/strict';
import test from 'node:test';

import { RADAR_STATIONS, getNearestRadarStation, getRadarStation } from '../src/radar-stations.js';
import { getStateName, searchRadarStations } from '../src/station-search.js';

const names = (query) => searchRadarStations(query, RADAR_STATIONS).map((station) => station.name);

test('an empty query lists every station in catalogue order', () => {
  assert.equal(searchRadarStations('  ', RADAR_STATIONS).length, RADAR_STATIONS.length);
});

test('station and place names match by word prefix, best matches first', () => {
  assert.deepEqual(names('newc'), ['Newcastle']);
  assert.deepEqual(names('terrey'), ['Sydney (Terrey Hills)']);
  assert.deepEqual(names('Captains Flat'), ['Canberra (Captains Flat)']);
  assert.deepEqual(names('brisbane'), ['Brisbane (Marburg)', 'Brisbane (Mt Stapylton)']);
  assert.deepEqual(names('hobart'), ['Hobart (Mt Koonya)', 'Hobart Airport']);
  assert.deepEqual(names('mount stapylton'), ['Brisbane (Mt Stapylton)'], 'Mount and Mt are the same word');
  assert.deepEqual(names('mt gambier'), ['Mount Gambier']);
  assert.deepEqual(names('norfolk'), ['Norfolk Island']);
  assert.deepEqual(names('zzz'), []);
});

test('states, radar numbers and BOM product IDs also find stations', () => {
  assert.ok(names('tasmania').includes('NW Tasmania (West Takone)'));
  assert.equal(names('tasmania')[0], 'NW Tasmania (West Takone)', 'a name match ranks above a state match');
  assert.ok(names('tas').includes('Hobart Airport'));
  assert.deepEqual(names('IDR713'), ['Sydney (Terrey Hills)']);
  assert.deepEqual(names('idr1063'), ['Townsville']);
  assert.deepEqual(names('04'), ['Newcastle']);
  assert.deepEqual(names('NSW 71'), ['Sydney (Terrey Hills)']);
  assert.equal(getStateName('WA'), 'Western Australia');
});

test('the nearest radar to a home location is found', () => {
  assert.equal(getNearestRadarStation(-32.93, 151.75).name, 'Newcastle');
  assert.equal(getNearestRadarStation(-27.47, 153.02, [getRadarStation('50'), getRadarStation('71')]).name, 'Brisbane (Marburg)');
  assert.equal(getNearestRadarStation(Number.NaN, 151), null);
});
