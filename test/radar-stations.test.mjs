import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RADAR_STATIONS,
  RETIRED_RADAR_STATIONS,
  getRadarStation,
  getRetiredRadarStation,
  hasRadarStationValue,
  getRangeRingDistances,
  supportsRadarRangeRings,
  getRangeRingLabelPosition,
} from '../src/radar-stations.js';

test('radar station lookup accepts numeric and string ids and rejects invalid ids', () => {
  assert.equal(getRadarStation(4).name, 'Newcastle');
  assert.equal(getRadarStation('4').name, 'Newcastle');
  assert.equal(getRadarStation('004').name, 'Newcastle');
  assert.equal(getRadarStation(''), null);
  assert.equal(getRadarStation('4x'), null);
  assert.equal(getRadarStation(-1), null);
  assert.equal(getRadarStation(1.5), null);
  assert.equal(getRadarStation(Number.MAX_SAFE_INTEGER + 1), null);
});

test('radar station catalogue has unique numeric ids and valid coordinates', () => {
  const ids = RADAR_STATIONS.map(station => station.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const station of RADAR_STATIONS) {
    assert.match(station.id, /^\d+$/);
    assert.ok(station.name);
    assert.ok(station.state);
    assert.ok(Number.isFinite(station.latitude) && Math.abs(station.latitude) <= 90);
    assert.ok(Number.isFinite(station.longitude) && Math.abs(station.longitude) <= 180);
  }
});

test('range ring distance steps follow radar zoom levels', () => {
  assert.deepEqual(getRangeRingDistances(5.99), []);
  assert.deepEqual(getRangeRingDistances(6), [200]);
  assert.deepEqual(getRangeRingDistances(7), [200, 100]);
  assert.deepEqual(getRangeRingDistances(8), [100, 50]);
  assert.deepEqual(getRangeRingDistances(9), [60, 40, 20]);
  assert.deepEqual(getRangeRingDistances(10), [30, 20, 10]);
  assert.deepEqual(getRangeRingDistances(Number.NaN), []);
});

test('range rings are supported only on radar precipitation products', () => {
  for (const layer of ['rain_rate', 'reflectivity', 'accumulation_1hr']) {
    assert.equal(supportsRadarRangeRings(layer), true);
  }
  for (const layer of ['wind', 'temperature', '', null]) {
    assert.equal(supportsRadarRangeRings(layer), false);
  }
});

test('range labels are positioned due north by the requested distance', () => {
  const station = getRadarStation('4');
  const position = getRangeRingLabelPosition(station, 100);
  assert.ok(position[0] > station.latitude);
  assert.ok(Math.abs(position[1] - station.longitude) < 1e-10);
  assert.ok(Math.abs(position[0] - station.latitude - (100 / 6371) * 180 / Math.PI) < 0.01);
  assert.equal(getRangeRingLabelPosition(null, 100), null);
  assert.equal(getRangeRingLabelPosition(station, -1), null);
});

test('the catalogue drops retired Dampier and points saved references to its replacement', () => {
  assert.equal(RADAR_STATIONS.filter((station) => !station.ftp).length, 63);
  assert.equal(getRadarStation('15'), null);
  assert.equal(getRetiredRadarStation(15).name, 'Dampier');
  assert.equal(getRadarStation(getRetiredRadarStation('15').replacedBy).name, 'Karratha');
  assert.equal(getRetiredRadarStation('4'), null);
  for (const retired of RETIRED_RADAR_STATIONS) assert.equal(getRadarStation(retired.id), null);
  assert.equal(getRadarStation(' 4 ').name, 'Newcastle', 'YAML strings with spaces still resolve');
  assert.equal(hasRadarStationValue(''), false);
  assert.equal(hasRadarStationValue('  '), false);
  assert.equal(hasRadarStationValue(null), false);
  assert.equal(hasRadarStationValue(0), true);
});

test('FTP-only BOM radars carry BOM coordinate-file positions and are searchable sites', () => {
  const ftpOnly = RADAR_STATIONS.filter((station) => station.ftp).map((station) => `${station.id} ${station.name}`);
  assert.deepEqual(ftpOnly, ['62 Norfolk Island', '10 Darwin Airport', '37 Hobart Airport', '1 Melbourne (Broadmeadows)', '26 Perth Airport']);
  assert.deepEqual([getRadarStation('26').latitude, getRadarStation('26').longitude], [-31.933, 115.967]);
});
