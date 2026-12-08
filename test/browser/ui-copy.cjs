// Use the same local preview and Playwright environment as editor.cjs.
const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require('playwright-core');

test('card and editor text, touch targets and keyboard focus at dashboard widths', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const blank = new URL('/blank', process.env.PREVIEW_URL);
  for (const width of [360, 390, 1024, 1440]) {
    for (const dark of [false, true]) {
      await t.test(width + 'px ' + (dark ? 'dark' : 'light'), async (t) => {
        const touch = width < 500;
        const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
        t.after(() => page.close());
        await page.route('**/*', route => {
          if (new URL(route.request().url()).origin === blank.origin) return route.continue();
          // Real card, predictable image dimensions and availability.
          if (route.request().resourceType() !== 'image') return route.abort();
          const size = route.request().url().includes('reg.bom.gov.au') ? 512 : 256;
          return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"/>` });
        });
        await page.goto(blank.href);
        await page.addScriptTag({ url: '/card.js', type: 'module' });
        await page.waitForFunction(() => customElements.get('bom-radar-card'));
        await page.evaluate(async dark => {
          const style = document.documentElement.style;
          for (const [key, value] of Object.entries({
            '--card-background-color': dark ? '#1c1c1c' : '#fff',
            '--primary-text-color': dark ? '#e1e1e1' : '#212121',
            '--secondary-text-color': dark ? '#9b9b9b' : '#727272',
            '--primary-color': '#03a9f4',
          })) style.setProperty(key, value);
          document.body.style.cssText = 'padding:8px;background:var(--card-background-color)';
          const card = document.createElement('bom-radar-card');
          const editor = await customElements.get('bom-radar-card').getConfigElement();
          document.body.append(card, editor);
          const config = { type: 'custom:bom-radar-card', station_product: 'IDR363', show_layer_label: true, map_height: 360, startup_playback: 'paused' };
          const hass = { locale: { language: 'en-AU', time_format: '12' }, config: { components: [], latitude: -28, longitude: 153 }, themes: { darkMode: dark }, states: {} };
          card.setConfig(config);
          card.hass = hass;
          editor.hass = hass;
          editor.setConfig(config);
        }, dark);
        const card = page.locator('bom-radar-card');
        const editor = page.locator('bom-radar-card-editor');
        const title = card.locator('.station-badge');
        await title.waitFor();
        const titleText = (await title.textContent()).replace(/\s+/g, ' ');
        assert.equal(titleText, 'Mornington Island (Gulf of Carpentaria) 128 km · Classic radar');
        const titleBox = await title.boundingBox();
        const picture = await card.locator('.station-box').boundingBox();
        assert.ok(titleBox.y + titleBox.height <= picture.y + 1 || titleBox.x + titleBox.width <= picture.x);
        assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth));
        const selection = editor.locator('.station-value');
        assert.equal(await selection.textContent(), 'Mornington Island (Gulf of Carpentaria)');
        assert.ok(await selection.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
        await editor.locator('#radar_station').fill('Mornington');
        const option = editor.getByRole('option', { name: /Mornington/ });
        await option.waitFor();
        if (touch) {
          for (const target of [option, editor.locator('#radar-station-help a'), editor.locator('.segment').first(), card.locator('.station-range-switch'), card.locator('#timeline'), card.locator('#play-btn')]) {
            const box = await target.boundingBox();
            assert.ok(box.height >= 44 && box.width >= 44, JSON.stringify(box));
          }
        }
        await editor.locator('#radar_station').press('Escape');
        await card.locator('#timeline').focus();
        await page.keyboard.press('ArrowLeft');
        assert.match(await card.locator('#timeline').getAttribute('aria-valuetext'), / · \d+ minutes? before latest$/);
        assert.ok(await card.locator('#timeline').evaluate(el => el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2));
        // Read computed text and background colours through canvas to support color-mix().
        const contrast = await editor.evaluate(ed => {
          const canvas = document.createElement('canvas').getContext('2d');
          const luminance = color => {
            canvas.fillStyle = color;
            canvas.fillRect(0, 0, 1, 1);
            const rgb = [...canvas.getImageData(0, 0, 1, 1).data].map(v => v / 255)
              .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
          };
          const background = luminance(getComputedStyle(document.body).backgroundColor);
          return ['.section-title', '.section-description', '.field-label', '.help-text', '.help-text a'].map(selector => {
            const fg = luminance(getComputedStyle(ed.shadowRoot.querySelector(selector)).color);
            return (Math.max(fg, background) + .05) / (Math.min(fg, background) + .05);
          });
        });
        assert.ok(Math.min(...contrast) >= 4.5, contrast);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      });
    }
  }
});
