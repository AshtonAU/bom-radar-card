// Use the same local preview and Playwright environment as editor.cjs.
const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require('playwright-core');

// A Sections dashboard keeps a card at a saved height inside a fixed slot, with
// a wrapper element that has no box of its own between the slot and the card.
test('Classic radar stays inside a fixed dashboard slot and fills an automatic one', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const blank = new URL('/blank', process.env.PREVIEW_URL);
  const page = await browser.newPage({ viewport: { width: 521, height: 900 } });
  t.after(() => page.close());
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === blank.origin) return route.continue();
    if (route.request().resourceType() !== 'image') return route.abort();
    const size = route.request().url().includes('reg.bom.gov.au') ? 512 : 256;
    return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"/>` });
  });
  await page.goto(blank.href);
  await page.addScriptTag({ url: '/card.js', type: 'module' });
  await page.waitForFunction(() => customElements.get('bom-radar-card'));
  await page.evaluate(() => {
    document.body.style.cssText = 'margin:0;padding:8px';
    const slot = document.createElement('div');
    slot.id = 'slot';
    slot.style.height = '504px';
    const wrapper = document.createElement('span');
    const card = document.createElement('bom-radar-card');
    const next = document.createElement('div');
    next.id = 'next';
    next.textContent = 'Alerts';
    wrapper.append(card);
    slot.append(wrapper);
    document.body.append(slot, next);
    card.layout = 'grid';
    card.setConfig({ type: 'custom:bom-radar-card', station_product: 'IDR663', startup_playback: 'paused' });
    card.hass = { locale: { language: 'en-AU' }, config: { components: [], latitude: -27.5, longitude: 153 }, themes: {}, states: {} };
  });
  const card = page.locator('bom-radar-card');
  await page.waitForFunction(() => {
    const element = document.querySelector('bom-radar-card');
    return element._committedSource === 'station' && element._controlsReady;
  });
  const measure = () => card.evaluate((element) => {
    const rect = selector => element.shadowRoot.querySelector(selector).getBoundingClientRect();
    const picture = rect('.station-box');
    const bar = rect('.controls');
    return {
      slotBottom: document.getElementById('slot').getBoundingClientRect().bottom,
      nextTop: document.getElementById('next').getBoundingClientRect().top,
      cardBottom: element.getBoundingClientRect().bottom,
      cardWidth: element.getBoundingClientRect().width,
      pictureWidth: picture.width,
      pictureHeight: picture.height,
      pictureLeft: picture.left - element.getBoundingClientRect().left,
      barTop: bar.top,
      barBottom: bar.bottom,
      pictureBottom: picture.bottom,
    };
  });

  await page.waitForFunction(() => document.querySelector('bom-radar-card').dataset.slotFit);
  const fixed = await measure();
  assert.ok(fixed.barBottom <= fixed.slotBottom + 1, 'the playback bar stays inside the slot');
  assert.ok(fixed.cardBottom <= fixed.nextTop + 1, 'the card does not cover what follows it');
  assert.ok(Math.abs(fixed.pictureWidth - fixed.pictureHeight) < 1, 'the picture stays square');
  assert.ok(Math.abs(fixed.barTop - fixed.pictureBottom) < 1, 'the bar stays attached to the picture');
  assert.ok(Math.abs(fixed.pictureLeft * 2 + fixed.pictureWidth - fixed.cardWidth) < 3, 'the picture is centred');

  // A taller slot, then one sized by the card itself, lets the picture fill the width again.
  for (const height of ['700px', 'auto']) {
    await page.evaluate((value) => { document.getElementById('slot').style.height = value; }, height);
    await page.waitForFunction(() => !document.querySelector('bom-radar-card').dataset.slotFit);
    const free = await measure();
    assert.ok(free.pictureWidth > fixed.pictureWidth, `slot ${height}`);
    assert.ok(Math.abs(free.pictureWidth - free.cardWidth) < 3, `slot ${height} fills the card width`);
    assert.ok(free.cardBottom <= free.nextTop + 1, `slot ${height} does not cover what follows`);
  }

  // Dragging the card shorter again shrinks the picture again.
  await page.evaluate(() => { document.getElementById('slot').style.height = '400px'; });
  await page.waitForFunction(() => document.querySelector('bom-radar-card').dataset.slotFit);
  const shorter = await measure();
  assert.ok(shorter.barBottom <= shorter.slotBottom + 1);
  assert.ok(shorter.pictureWidth < fixed.pictureWidth);
});
