const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../logic.js');

function syntheticChannels() {
  const sampleRate = 8000;
  const seconds = 40;
  const data = new Float32Array(sampleRate * seconds);
  const fill = (from, to, amplitude, freq) => {
    for (let i = Math.floor(from * sampleRate); i < to * sampleRate; i += 1) {
      data[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    }
  };
  fill(0, 8, 0.03, 220);      // quiet intro
  fill(8, 20, 0.55, 440);     // loud highlight
  // 20–24 silence
  fill(24, 40, 0.3, 330);     // medium section
  return { channels: [data], sampleRate, duration: seconds };
}

test('formatTime and parseTimecode round-trip basics', () => {
  assert.equal(L.formatTime(65.25), '01:05.3');
  assert.equal(L.parseTimecode('01:02:03,500'), 3723.5);
  assert.equal(L.parseTimecode('02:03.250'), 123.25);
});

test('parseCaptions handles SRT and VTT', () => {
  const srt = '1\n00:00:01,000 --> 00:00:03,500\nHello <b>world</b>\n\n2\n00:00:04,000 --> 00:00:05,000\nSecond line\n';
  const cues = L.parseCaptions(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Hello world');
  assert.equal(L.activeCaption(cues, 2).text, 'Hello world');
  assert.equal(L.activeCaption(cues, 3.8), null);
  const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.000\nHi there\n';
  assert.equal(L.parseCaptions(vtt)[0].text, 'Hi there');
});

test('analyzeChannels + findHighlights finds the loud section first', () => {
  const { channels, sampleRate, duration } = syntheticChannels();
  const windows = L.analyzeChannels(channels, sampleRate, 0.25);
  assert.equal(windows.length, 160);
  const clips = L.findHighlights(windows, duration, { clipLength: 10, count: 3, sensitivity: 0.6 });
  assert.ok(clips.length >= 2);
  const best = [...clips].sort((a, b) => b.score - a.score)[0];
  assert.equal(best.score, 100);
  // Best 10s clip should overlap the loud 8–20s section heavily.
  const overlap = Math.min(best.end, 20) - Math.max(best.start, 8);
  assert.ok(overlap >= 7, `best clip ${best.start}-${best.end} should cover loud section`);
  for (const clip of clips) {
    assert.ok(clip.end > clip.start);
    assert.ok(clip.start >= 0 && clip.end <= duration);
  }
});

test('findSilence finds the dead-air gap', () => {
  const { channels, sampleRate } = syntheticChannels();
  const windows = L.analyzeChannels(channels, sampleRate, 0.25);
  const silence = L.findSilence(windows, { minDuration: 0.8, sensitivity: 0.55 });
  assert.ok(silence.some((s) => s.start <= 20.5 && s.end >= 23.5),
    `expected silence around 20-24s, got ${JSON.stringify(silence)}`);
});

test('speechBounds trims leading/trailing silence', () => {
  const sampleRate = 8000;
  const data = new Float32Array(sampleRate * 10);
  for (let i = 2 * sampleRate; i < 8 * sampleRate; i += 1) {
    data[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  const windows = L.analyzeChannels([data], sampleRate, 0.25);
  const bounds = L.speechBounds(windows, 10);
  assert.ok(bounds.start >= 1.5 && bounds.start <= 2.5, `start ${bounds.start}`);
  assert.ok(bounds.end >= 7.5 && bounds.end <= 8.5, `end ${bounds.end}`);
});

test('outputSize returns even dimensions per aspect', () => {
  assert.deepEqual(L.outputSize('9:16', '720'), { width: 720, height: 1280 });
  assert.deepEqual(L.outputSize('9:16', '1080'), { width: 1080, height: 1920 });
  assert.deepEqual(L.outputSize('16:9', '720'), { width: 1280, height: 720 });
  assert.deepEqual(L.outputSize('1:1', '720'), { width: 1080, height: 1080 });
});

test('empty inputs fail soft, not loud', () => {
  assert.deepEqual(L.findHighlights([], 0), []);
  assert.deepEqual(L.findSilence([]), []);
  assert.deepEqual(L.parseCaptions('not captions at all'), []);
});
