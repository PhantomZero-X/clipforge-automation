/* ClipForge pure logic — shared by the browser app and Node tests. */
(function (global) {
  'use strict';

  const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));

  function formatTime(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    const m = Math.floor(s / 60);
    const rest = s - m * 60;
    return `${String(m).padStart(2, '0')}:${rest.toFixed(1).padStart(4, '0')}`;
  }

  function parseTimecode(value) {
    const clean = String(value || '').trim().replace(',', '.');
    const parts = clean.split(':').map(Number);
    if (parts.some(Number.isNaN)) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  }

  function parseCaptions(text) {
    const blocks = String(text || '')
      .replace(/\r/g, '')
      .replace(/^WEBVTT.*\n/i, '')
      .split(/\n\n+/);
    const cues = [];
    for (const block of blocks) {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      const timingIndex = lines.findIndex((l) => l.includes('-->'));
      if (timingIndex === -1) continue;
      const [startRaw, endRaw] = lines[timingIndex].split('-->').map((x) => x.trim().split(/\s+/)[0]);
      const cueText = lines.slice(timingIndex + 1).join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cueText) continue;
      const start = parseTimecode(startRaw);
      const end = parseTimecode(endRaw);
      if (end > start) cues.push({ start, end, text: cueText });
    }
    return cues.sort((a, b) => a.start - b.start);
  }

  function activeCaption(cues, time) {
    if (!Array.isArray(cues)) return null;
    return cues.find((cue) => time >= cue.start && time < cue.end) || null;
  }

  /**
   * Turn decoded audio channels into fixed-size energy windows.
   * channels: array of Float32Array-like channel data.
   */
  function analyzeChannels(channels, sampleRate, windowSeconds = 0.25) {
    if (!channels || !channels.length || !sampleRate) return [];
    const length = Math.min(...channels.map((c) => c.length));
    const windowSize = Math.max(1, Math.floor(sampleRate * windowSeconds));
    const windows = [];
    for (let offset = 0; offset < length; offset += windowSize) {
      const end = Math.min(length, offset + windowSize);
      let sumSquares = 0;
      let peak = 0;
      let count = 0;
      // Stride keeps very long files responsive while preserving energy shape.
      const stride = Math.max(1, Math.floor((end - offset) / 4096));
      for (let i = offset; i < end; i += stride) {
        let sample = 0;
        for (const channel of channels) sample += channel[i] || 0;
        sample /= channels.length;
        sumSquares += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
        count += 1;
      }
      windows.push({
        t: offset / sampleRate,
        end: end / sampleRate,
        rms: count ? Math.sqrt(sumSquares / count) : 0,
        peak,
      });
    }
    return windows;
  }

  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const index = clamp(Math.floor((p / 100) * sorted.length), 0, sorted.length - 1);
    return sorted[index];
  }

  /**
   * Score candidate clips by smoothed audio energy. This finds loud,
   * speech-dense, high-energy moments — it does not claim to understand
   * jokes, context, or "virality".
   */
  function findHighlights(windows, duration, options = {}) {
    const clipLength = clamp(options.clipLength || 30, 3, Math.max(3, duration || 3));
    const count = clamp(options.count || 5, 1, 20);
    const sensitivity = clamp(options.sensitivity == null ? 0.6 : options.sensitivity, 0, 1);
    if (!windows.length || !duration) return [];

    const rmsValues = windows.map((w) => w.rms);
    const floor = percentile(rmsValues, 20);
    const ceiling = Math.max(percentile(rmsValues, 95), floor + 1e-6);
    const windowSeconds = windows.length > 1 ? Math.max(0.05, windows[1].t - windows[0].t) : 0.25;
    const clipWindows = Math.max(1, Math.round(clipLength / windowSeconds));

    // Prefix sums make every candidate window O(1).
    const energy = windows.map((w) => {
      const normalized = clamp((w.rms - floor) / (ceiling - floor), 0, 1.5);
      // Sensitivity rewards peaks more strongly at the high end.
      return Math.pow(normalized, 1 + sensitivity * 1.5) + w.peak * 0.08;
    });
    const prefix = [0];
    for (const value of energy) prefix.push(prefix[prefix.length - 1] + value);

    const candidates = [];
    const step = Math.max(1, Math.floor(clipWindows / 6));
    for (let i = 0; i < windows.length; i += step) {
      const j = Math.min(windows.length, i + clipWindows);
      const actualLength = windows[j - 1].end - windows[i].t;
      if (actualLength < Math.min(clipLength * 0.55, duration)) continue;
      const mean = (prefix[j] - prefix[i]) / Math.max(1, j - i);
      // Prefer clips that start on rising energy instead of mid-shout.
      const before = i > 0 ? energy[Math.max(0, i - 2)] : energy[i];
      const rise = clamp((energy[i] - before) * 0.35, -0.12, 0.18);
      candidates.push({
        start: clamp(windows[i].t, 0, Math.max(0, duration - 1)),
        end: clamp(Math.min(duration, windows[i].t + clipLength), 1, duration),
        rawScore: mean + rise,
      });
    }

    candidates.sort((a, b) => b.rawScore - a.rawScore);
    const picked = [];
    const minGap = Math.max(2, clipLength * 0.35);
    for (const candidate of candidates) {
      const overlaps = picked.some((p) => candidate.start < p.end - minGap && candidate.end > p.start + minGap);
      if (overlaps) continue;
      picked.push(candidate);
      if (picked.length >= count) break;
    }

    const best = picked.length ? picked[0].rawScore : 1;
    return picked
      .map((clip, index) => ({
        id: `auto-${index + 1}-${Math.round(clip.start * 10)}`,
        start: Number(clip.start.toFixed(2)),
        end: Number(clip.end.toFixed(2)),
        score: Math.round(clamp((clip.rawScore / Math.max(best, 1e-6)) * 100, 1, 100)),
        reason: index === 0 ? 'Highest sustained audio energy' : 'High-energy speech/activity section',
      }))
      .sort((a, b) => a.start - b.start);
  }

  function findSilence(windows, options = {}) {
    const minDuration = options.minDuration || 0.8;
    const sensitivity = clamp(options.sensitivity == null ? 0.55 : options.sensitivity, 0, 1);
    if (!windows.length) return [];
    const rmsValues = windows.map((w) => w.rms);
    const quiet = percentile(rmsValues, 25);
    const loud = percentile(rmsValues, 90);
    // Higher sensitivity = a higher threshold = more audio counts as silence.
    const threshold = Math.max(0.004, quiet + (loud - quiet) * (0.08 + sensitivity * 0.22));
    const segments = [];
    let current = null;
    for (const win of windows) {
      if (win.rms <= threshold) {
        if (!current) current = { start: win.t, end: win.end };
        else current.end = win.end;
      } else if (current) {
        if (current.end - current.start >= minDuration) segments.push({ ...current });
        current = null;
      }
    }
    if (current && current.end - current.start >= minDuration) segments.push(current);
    return segments.map((s) => ({
      start: Number(s.start.toFixed(2)),
      end: Number(s.end.toFixed(2)),
      duration: Number((s.end - s.start).toFixed(2)),
    }));
  }

  function speechBounds(windows, duration) {
    const silence = findSilence(windows, { minDuration: 0.35, sensitivity: 0.5 });
    let start = 0;
    let end = duration || (windows.length ? windows[windows.length - 1].end : 0);
    if (silence.length && silence[0].start <= 0.3) start = Math.min(end, silence[0].end);
    const last = silence[silence.length - 1];
    if (last && last.end >= end - 0.3) end = Math.max(start, last.start);
    return { start: Number(start.toFixed(2)), end: Number(end.toFixed(2)) };
  }

  function outputSize(aspect, quality) {
    const longEdge = quality === '1080' ? 1920 : 1280;
    const sizes = {
      '9:16': [Math.round(longEdge * 9 / 16), longEdge],
      '4:5': [Math.round(longEdge * 4 / 5), longEdge],
      '1:1': [longEdge === 1920 ? 1440 : 1080, longEdge === 1920 ? 1440 : 1080],
      '16:9': [longEdge, Math.round(longEdge * 9 / 16)],
    };
    const [width, height] = sizes[aspect] || sizes['9:16'];
    // MediaRecorder encoders prefer even dimensions.
    return { width: width - (width % 2), height: height - (height % 2) };
  }

  const api = {
    clamp,
    formatTime,
    parseTimecode,
    parseCaptions,
    activeCaption,
    analyzeChannels,
    findHighlights,
    findSilence,
    speechBounds,
    outputSize,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ClipForgeLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
