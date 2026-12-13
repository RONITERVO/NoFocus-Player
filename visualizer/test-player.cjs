// Run against the same compiled files the Android WebView loads.
const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const assets = path.resolve(__dirname, '../app/src/main/assets/visualizer');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 365 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('https://appassets.androidplatform.net/**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/analysis/fixture') return route.fulfill({ body: Buffer.alloc(44100 * 4) });
      return route.fulfill({
        path: path.join(
          assets,
          path.basename(url.pathname) === 'caveat.ttf' ? 'fonts' : '',
          path.basename(url.pathname),
        ),
      });
    });
    await page.addInitScript(() => {
      const song = {
        id: 'fixture',
        title: 'Kuu',
        duration: 10,
        codec: 'PCM',
        rate: 44100,
        channels: 2,
        theme: 'sketchbook',
        lyrics: '[00:00.01]Hei',
        guide: '',
        segments: [{ primary: 'Hei', start: 0.01, end: 10, words: [], translation: '', secondary: '' }],
      };
      const state = { id: song.id, seconds: 0.5, playing: false };
      const pc = { target: 'pc', paired: true, jobs: [], pending: false };
      window.calls = [];
      window.polls = 0;
      window.Native = {
        visible: () => true,
        fullscreen() {},
        visualActive() {},
        state() {
          window.polls++;
          return JSON.stringify(state);
        },
        send(id, action, raw) {
          const data = JSON.parse(raw);
          window.calls.push({ action, data });
          let result = true;
          switch (action) {
            case 'list':
              result = { songs: [song], volume: 1, plugins: JSON.parse(localStorage.settings || '{}') };
              break;
            case 'setPlugin':
              localStorage.settings = JSON.stringify({
                ...JSON.parse(localStorage.settings || '{}'),
                [data.id]: data.enabled,
              });
              break;
            case 'select':
              result = song;
              break;
            case 'save':
              Object.assign(song, data);
              result = song;
              break;
            case 'pcSettings':
              result = pc;
              break;
            case 'pcAvailable':
              result = { available: true };
              break;
            case 'pause':
              state.playing = false;
              break;
            case 'play':
              state.playing = true;
              break;
          }
          queueMicrotask(() => window.nativeReply(id, result));
        },
      };
    });
    const click = (id) => page.locator('#' + id).click();
    const seen = (id) => page.locator('#' + id).waitFor();
    await page.goto('https://appassets.androidplatform.net/visualizer/index.html');
    await seen('play');
    for (const [width, height] of [
      [320, 365],
      [480, 205],
      [412, 780],
    ]) {
      await page.setViewportSize({ width, height });
      const shape = await page.evaluate(() => ({
        status: document.getElementById('status').textContent,
        bottom: document.getElementById('volume').getBoundingClientRect().bottom,
        stage: document.getElementById('stage').getBoundingClientRect().height,
        width: document.documentElement.scrollWidth,
      }));
      assert.ok(
        shape.bottom <= height + 1 && shape.stage > 60 && shape.width <= width,
        JSON.stringify({ width, height, shape }),
      );
    }
    await click('play');
    await page.waitForSelector('body.full');
    await page.evaluate(() => window.setVisible(false));
    const polls = await page.evaluate(() => window.polls);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.polls), polls, 'playback still polled off screen');
    await page.evaluate(() => window.setVisible(true));
    await click('stage');
    await click('play');
    await click('hideVisuals');
    assert.equal(await page.locator('#stage canvas').count(), 0);
    await click('hideVisuals');
    await seen('stage');
    await click('pluginButton');
    for (const id of ['video-export', 'capture', 'synced-lyrics']) await click('plugin-' + id);
    await click('closePlugins');
    await seen('play');
    assert.equal(await page.locator('#showExport,#editLyrics,#capture,#queueButton').count(), 0);
    await page.reload();
    await seen('play');
    assert.equal(await page.locator('#showExport,#editLyrics,#capture,#queueButton').count(), 0);
    await click('pluginButton');
    await click('plugin-video-export');
    await click('closePlugins');
    await click('showExport');
    await click('startExport');
    await page.waitForFunction(() => window.calls.some((c) => c.action === 'pcBegin'));
    assert.equal(
      await page.evaluate(() => window.calls.find((c) => c.action === 'pcBegin').data.includeLyrics),
      false,
    );
    await click('closeExport');
    await click('pluginButton');
    await click('plugin-synced-lyrics');
    await click('plugin-capture');
    await click('closePlugins');
    await click('editLyrics');
    assert.equal(await page.inputValue('#jsonInput'), '[00:00.01]Hei');
    await page.fill('#jsonInput', '[00:01.50]Uusi');
    await click('saveLyrics');
    await click('showExport');
    await click('startExport');
    await page.waitForFunction(() => window.calls.filter((c) => c.action === 'pcBegin').length === 2);
    assert.equal(
      await page.evaluate(() => window.calls.filter((c) => c.action === 'pcBegin')[1].data.includeLyrics),
      true,
    );
    assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === 'save').length), 1);
    assert.deepEqual(errors, []);
    console.log(
      'PASS: small layouts, full screen, background suspension, saved plugin switches, cue preservation and PC export options',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
