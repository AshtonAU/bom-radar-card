// Run against dev/visual-preview.html with playwright-core available on NODE_PATH.
// Set PREVIEW_URL and CHROMIUM_PATH to the local preview and Chromium executable.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright-core');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');

async function capture(editor, filename) {
  if (!process.env.SCREENSHOT_DIR) return;
  await mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
  await editor.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, filename + '.png') });
}

test('view settings and keyboard station search in phone and desktop editors', async (t) => {
  const url = new URL(process.env.PREVIEW_URL);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  for (const width of [390, 1280]) {
    for (const theme of ['light', 'dark']) {
      await t.test(width + 'px ' + theme, async (t) => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        t.after(() => page.close());
        await page.route('**/*', (route) =>
          new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort());
        url.searchParams.set('theme', theme);
        await page.goto(url.href);
        const editor = page.locator('#preview-editor');
        const field = (id) => editor.locator('#' + id);
        await field('radar_view_national').waitFor();
        await editor.evaluate((el) => el.setConfig({
          type: 'custom:bom-radar-card', map_height: 550, center_latitude: -28, center_longitude: 153,
        }));
        await page.evaluate(() => document.fonts.ready);
        const shot = (name) => capture(editor, [width, theme, name].join('-'));
        assert.equal(await editor.locator('input,select').first().getAttribute('id'), 'radar_view_national');
        assert.equal(await field('layer').isVisible(), true);
        await shot('national');
        await field('radar_view_station').check();
        assert.equal(await field('map_height').inputValue(), '');
        assert.equal(await field('basemap_provider').isVisible(), false);
        assert.equal(await field('layer').isVisible(), false);
        const fallback = editor.locator('details[data-section="fallback"]');
        for (const id of ['layer', 'radar_opacity', 'basemap_provider', 'forecast_step_hours', 'show_marker']) {
          assert.equal(await fallback.locator('#' + id).count(), 1, id);
        }
        await shot('classic');
        await fallback.locator(':scope > summary').click();
        await fallback.locator('[data-section="map"] > summary').click();
        await field('radar_opacity').fill('45');
        await field('radar_opacity').press('Tab');
        assert.equal(await field('radar_opacity').inputValue(), '45');
        await fallback.locator('[data-section="map"] > summary').click();
        await fallback.locator(':scope > summary').click();

        const input = editor.getByRole('combobox', { name: 'Station', exact: true });
        const range = field('station_range');
        const search = async (query) => {
          await input.fill(query);
          const list = editor.getByRole('listbox');
          const first = list.getByRole('option').first();
          await first.waitFor();
          const name = first.locator('.option-name');
          const meta = first.locator('.option-meta');
          const textBox = await name.boundingBox();
          assert.ok(textBox.height <= parseFloat(await name.evaluate(el => getComputedStyle(el).lineHeight)) + 1);
          assert.ok((await meta.boundingBox()).y >= textBox.y + textBox.height - 1);
          assert.equal(await input.getAttribute('aria-activedescendant'), await first.getAttribute('id'));
          return list;
        };
        for (const query of ['Blackjack', 'Brisbane', 'Canberra']) {
          const list = await search(query);
          const stationBox = await input.boundingBox();
          assert.ok((await range.boundingBox()).y >= stationBox.y + stationBox.height);
          assert.equal((await list.boundingBox()).width, (await range.boundingBox()).width);
          await shot(query.toLowerCase());
          let active = list.getByRole('option').first();
          if (query === 'Brisbane') {
            await input.press('ArrowDown');
            active = list.getByRole('option').nth(1);
            assert.equal(await input.getAttribute('aria-activedescendant'), await active.getAttribute('id'));
          }
          const chosen = await active.locator('.option-name').textContent();
          await input.press('Enter');
          assert.ok((await input.inputValue()).startsWith(chosen));
          // The complete selected label, including the state, fits beside the chevron.
          assert.ok(await input.evaluate((el) => {
            const style = getComputedStyle(el);
            const context = document.createElement('canvas').getContext('2d');
            context.font = style.font;
            const space = el.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
              - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
            return context.measureText(el.value).width <= space;
          }));
          assert.equal(await input.evaluate(el => el.getRootNode().activeElement === el), true);
          assert.equal(await input.getAttribute('aria-expanded'), 'false');
        }

        await field('map_height').fill('460');
        await field('map_height').press('Tab');
        await field('radar_view_national').check();
        assert.equal(await field('map_height').inputValue(), '550');
        assert.equal(await field('center_latitude').inputValue(), '-28');
        assert.equal(await field('center_longitude').inputValue(), '153');
        assert.equal(await field('radar_station').inputValue(), '');
        assert.equal(await field('radar_opacity').inputValue(), '45');
        await shot('national-restored');
        await field('radar_view_station').check();
        assert.equal(await field('map_height').inputValue(), '460');
        assert.match(await input.inputValue(), /Canberra/);
        await shot('classic-restored');

        // HA dialogs constrain the editor independently of the viewport.
        if (width === 1280) {
          for (const dialogWidth of [342, 358, 640]) {
            await editor.evaluate((el, pixels) => { el.style.width = pixels + 'px'; }, dialogWidth);
            const list = await search('Canberra');
            const stationBox = await input.boundingBox();
            const rangeBox = await range.boundingBox();
            if (dialogWidth < 400) {
              assert.ok(rangeBox.y >= stationBox.y + stationBox.height);
              assert.equal((await list.boundingBox()).width, rangeBox.width);
            } else {
              assert.equal(rangeBox.y, stationBox.y);
            }
            await input.press('Escape');
            assert.match(await input.inputValue(), /Canberra/);
            assert.equal(await input.getAttribute('aria-expanded'), 'false');
          }
        }
      });
    }
  }
});
