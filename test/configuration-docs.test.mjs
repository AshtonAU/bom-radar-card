import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('the card and integration guides point to the top-level Radar view selector', () => {
  for (const guide of ['README.md', 'companion/README.md']) {
    const paths = [...read(guide).matchAll(/\*\*([^*\n]*Radar view[^*\n]*)\*\*/g)].map(match => match[1]);
    assert.ok(paths.length > 0, guide);
    assert.ok(paths.every(path => path.startsWith('Radar view')), `${guide}: ${paths.join(', ')}`);
  }
});

test('YAML installers can find the module URL for each installation method', () => {
  const guide = read('README.md');
  const filename = JSON.parse(read('hacs.json')).filename;
  for (const [heading, directory] of [
    ['Home Assistant 2026.11 and later', '/local/community'],
    ['Home Assistant 2026.10 and earlier', '/hacsfiles'],
    ['Manual installation', '/local'],
  ]) {
    const section = guide.split(`### ${heading}\n`)[1]?.split('\n##')[0];
    assert.ok(section?.includes(`${directory}/bom-radar-card/${filename}`), heading);
  }
});
