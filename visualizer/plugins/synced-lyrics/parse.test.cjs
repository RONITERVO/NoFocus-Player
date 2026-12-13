const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const result = esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'parse.ts')],
  bundle: true,
  platform: 'node',
  write: false,
});
const entry = { exports: {} };
new Function('module', result.outputFiles[0].text)(entry);
const { parseLyrics } = entry.exports;
const cues = (text) => parseLyrics(text, 10).segments;
test('LRC repeats, offset, blank line and final duration', () => {
  const rows = cues('\ufeff[ti:Test]\n[offset:+250]\n[00:01.25][00:06.25]Yö soi\n[00:03.25]\n[00:08.25]再见');
  assert.deepEqual(
    rows.map(({ start, end, primary }) => [start, end, primary]),
    [
      [1, 3, 'Yö soi'],
      [6, 8, 'Yö soi'],
      [8, 10, '再见'],
    ],
  );
  assert.ok(rows[0].words.every((w) => w.start === 1 && w.end <= 1.05));
});
test('SRT and WebVTT keep caption boundaries', () => {
  assert.equal(cues('1\r\n00:00:00,125 --> 00:00:01,750\r\nLumi\r\nsataa')[0].end, 1.75);
  const [vtt] = cues('WEBVTT\n\nNOTE intro\n\nid\n00:02.500 --> 00:05.001 align:start\n<b>שלום</b>');
  assert.equal(vtt.start, 2.5);
  assert.equal(vtt.primary, 'שלום');
});
test('Short captions and words work across languages', () => {
  const [a, b] = cues('[{"start":0,"end":1,"text":"Hei"},{"start":1,"end":2,"text":"世界"}]');
  assert.equal(a.primary, 'Hei');
  assert.equal(b.primary, '世界');
  const [phrase] = cues(
    '{"words":[{"start":0,"end":1,"word":"Hei","language":"fi","phrase_id":1},{"start":1.1,"end":2,"word":"taas","language":"fi","phrase_id":1}]}',
  );
  assert.equal(phrase.primary, 'Hei taas');
  assert.equal(phrase.words[1].start, 1.1);
  assert.equal(
    cues(
      '{"segments":[{"start":0,"end":3,"primary":"Ciao","translation":"Hi","words":[{"start":0.2,"end":1.9,"value":"Ciao"}]}]}',
    )[0].words[0].end,
    1.9,
  );
});
test('Bilingual Gemini phrases still carry the original word timings', () => {
  const [row] = cues(
    '[{"text":"Hola","start":1,"end":1.2,"language":"es","phrase_id":"p1","uncertain":false},{"text":"Hello","start":1.3,"end":1.7,"language":"en","phrase_id":"p2","uncertain":false}]',
  );
  assert.equal(row.primary, 'Hola');
  assert.equal(row.translationWords[0].start, 1.3);
});
test('Clear explicitly, reject untimed, reversed and out-of-song cues', () => {
  assert.deepEqual(cues('  '), []);
  for (const sample of [
    'plain lyrics',
    '[00:12]Late',
    '[{"text":"Missing end","start":1}]',
    '[{"start":2,"end":1,"text":"Backwards"}]',
    'WEBVTT\n\n00:61.000 --> 00:70.000\nBye',
    '[{"start":0,"end":1,"text":"Bad","words":[{"value":"Bad","start":0,"end":11}]}]',
  ])
    assert.throws(() => cues(sample), sample);
});
