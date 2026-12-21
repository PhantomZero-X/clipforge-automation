/* ClipForge browser MVP — everything runs locally in this tab. */
(() => {
  'use strict';
  const L = window.ClipForgeLogic;
  const $ = (id) => document.getElementById(id);

  const els = {
    dropzone: $('dropzone'), fileInput: $('fileInput'), demoBtn: $('demoBtn'),
    fileMeta: $('fileMeta'), video: $('sourceVideo'), preview: $('preview'),
    previewWrap: $('previewWrap'), waveform: $('waveform'),
    playBtn: $('playBtn'), timeLabel: $('timeLabel'), loopClip: $('loopClip'),
    showGuides: $('showGuides'), startInput: $('startInput'), endInput: $('endInput'),
    startRange: $('startRange'), endRange: $('endRange'),
    setStartBtn: $('setStartBtn'), setEndBtn: $('setEndBtn'),
    trimStartLabel: $('trimStartLabel'), trimEndLabel: $('trimEndLabel'),
    clipDurationLabel: $('clipDurationLabel'),
    clipLength: $('clipLength'), clipCount: $('clipCount'),
    sensitivity: $('sensitivity'), sensitivityOut: $('sensitivityOut'),
    analyzeBtn: $('analyzeBtn'), analyzeHint: $('analyzeHint'), clipList: $('clipList'),
    skipSilence: $('skipSilence'), trimSpeechBtn: $('trimSpeechBtn'),
    silenceBtn: $('silenceBtn'), silenceList: $('silenceList'),
    aspectGroup: $('aspectGroup'), fitMode: $('fitMode'),
    zoom: $('zoom'), zoomOut: $('zoomOut'),
    offsetX: $('offsetX'), offsetXOut: $('offsetXOut'),
    offsetY: $('offsetY'), offsetYOut: $('offsetYOut'),
    hookText: $('hookText'), captionText: $('captionText'),
    captionFile: $('captionFile'), clearCaptionsBtn: $('clearCaptionsBtn'),
    captionStatus: $('captionStatus'), captionSize: $('captionSize'),
    captionPos: $('captionPos'), captionColor: $('captionColor'),
    quality: $('quality'), audioMode: $('audioMode'),
    exportBtn: $('exportBtn'), exportBatchBtn: $('exportBatchBtn'),
    progressWrap: $('progressWrap'), progressBar: $('progressBar'),
    progressLabel: $('progressLabel'), cancelExportBtn: $('cancelExportBtn'),
    exportLog: $('exportLog'), toast: $('toast'),
    backendUrl: $('backendUrl'), backendKey: $('backendKey'),
    backendLanguage: $('backendLanguage'), backendModel: $('backendModel'),
    backendCaptionStyle: $('backendCaptionStyle'), backendLoudnorm: $('backendLoudnorm'),
    backendTestBtn: $('backendTestBtn'), backendRunBtn: $('backendRunBtn'),
    backendStatus: $('backendStatus'), backendProgressWrap: $('backendProgressWrap'),
    backendProgressBar: $('backendProgressBar'), backendProgressLabel: $('backendProgressLabel'),
    backendResults: $('backendResults'),
  };
  const ctx = els.preview.getContext('2d');
  const waveCtx = els.waveform.getContext('2d');

  const state = {
    file: null, objectUrl: null, duration: 0,
    start: 0, end: 0, aspect: '9:16',
    windows: [], peaks: [], clips: [], silence: [], captions: [],
    exporting: false, cancelExport: false,
    audioCtx: null, audioDest: null, audioGain: null, mediaSource: null,
    activeClipId: null,
  };

  let toastTimer = null;
  function toast(message) {
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 3600);
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  /* ---------- settings ---------- */
  const SETTINGS_KEY = 'clipforge-settings-v1';
  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        aspect: state.aspect, fitMode: els.fitMode.value,
        zoom: els.zoom.value, offsetX: els.offsetX.value, offsetY: els.offsetY.value,
        hookText: els.hookText.value, captionText: els.captionText.value,
        captionSize: els.captionSize.value, captionPos: els.captionPos.value,
        captionColor: els.captionColor.value, clipLength: els.clipLength.value,
        clipCount: els.clipCount.value, sensitivity: els.sensitivity.value,
        quality: els.quality.value, skipSilence: els.skipSilence.checked,
      }));
    } catch { /* private mode — settings just won't persist */ }
  }
  function loadSettings() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null'); } catch { saved = null; }
    if (!saved) return;
    const set = (el, value) => { if (value != null && el) el.value = value; };
    if (saved.aspect) setAspect(saved.aspect, false);
    set(els.fitMode, saved.fitMode); set(els.zoom, saved.zoom);
    set(els.offsetX, saved.offsetX); set(els.offsetY, saved.offsetY);
    set(els.hookText, saved.hookText); set(els.captionText, saved.captionText);
    set(els.captionSize, saved.captionSize); set(els.captionPos, saved.captionPos);
    set(els.captionColor, saved.captionColor); set(els.clipLength, saved.clipLength);
    set(els.clipCount, saved.clipCount); set(els.sensitivity, saved.sensitivity);
    set(els.quality, saved.quality);
    if (typeof saved.skipSilence === 'boolean') els.skipSilence.checked = saved.skipSilence;
  }

  /* ---------- frame / preview ---------- */
  function setAspect(aspect, save = true) {
    state.aspect = aspect;
    els.aspectGroup.querySelectorAll('button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.aspect === aspect);
    });
    resizeCanvas();
    if (save) saveSettings();
  }
  function resizeCanvas() {
    const { width, height } = L.outputSize(state.aspect, els.quality.value);
    if (els.preview.width !== width || els.preview.height !== height) {
      els.preview.width = width;
      els.preview.height = height;
    }
  }

  function wrapLines(text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const word of words) {
      const trial = line ? `${line} ${word}` : word;
      if (ctx.measureText(trial).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else line = trial;
    }
    if (line) lines.push(line);
    return lines.slice(0, 4);
  }

  function drawTextBlock(text, centerY, fontSize, color, weight = 800) {
    if (!text.trim()) return;
    const { width: cw, height: ch } = els.preview;
    ctx.font = `${weight} ${fontSize}px Inter, system-ui, sans-serif`;
    const lines = wrapLines(text, cw * 0.86);
    const lineHeight = fontSize * 1.22;
    const blockHeight = lines.length * lineHeight;
    const padX = fontSize * 0.55;
    const padY = fontSize * 0.38;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const boxW = Math.min(cw * 0.94, widest + padX * 2);
    const boxH = blockHeight + padY * 2;
    const boxX = (cw - boxW) / 2;
    const boxY = L.clamp(centerY - boxH / 2, ch * 0.02, ch - boxH - ch * 0.02);
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, Math.min(28, fontSize * 0.45));
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, i) => {
      ctx.fillText(line, cw / 2, boxY + padY + lineHeight * (i + 0.5));
    });
  }

  function drawVideoFrame() {
    const { width: cw, height: ch } = els.preview;
    const video = els.video;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, cw, ch);
    if (!state.file || video.readyState < 2 || !video.videoWidth) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const zoom = Number(els.zoom.value) / 100;
    const offX = (Number(els.offsetX.value) / 100) * cw;
    const offY = (Number(els.offsetY.value) / 100) * ch;
    const mode = els.fitMode.value;

    const drawScaled = (scale, dx = 0, dy = 0) => {
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(video, (cw - dw) / 2 + dx, (ch - dh) / 2 + dy, dw, dh);
    };

    if (mode === 'blur') {
      ctx.save();
      ctx.filter = `blur(${Math.round(cw * 0.045)}px) brightness(0.62) saturate(1.15)`;
      drawScaled(Math.max(cw / vw, ch / vh) * 1.18);
      ctx.restore();
      drawScaled(Math.min(cw / vw, ch / vh) * zoom, offX, offY);
    } else if (mode === 'contain') {
      drawScaled(Math.min(cw / vw, ch / vh) * zoom, offX, offY);
    } else {
      drawScaled(Math.max(cw / vw, ch / vh) * zoom, offX, offY);
    }
  }

  function drawPreview(forExport = false) {
    resizeCanvas();
    const { width: cw, height: ch } = els.preview;
    drawVideoFrame();
    const t = els.video.currentTime || 0;
    if (els.hookText.value.trim()) {
      drawTextBlock(els.hookText.value.trim(), ch * 0.11, cw * 0.06, '#ffffff', 850);
    }
    const timed = L.activeCaption(state.captions, t);
    const caption = timed ? timed.text : els.captionText.value.trim();
    if (caption) {
      drawTextBlock(caption, ch * Number(els.captionPos.value),
        cw * 0.056 * Number(els.captionSize.value), els.captionColor.value, 800);
    }
    if (!forExport && els.showGuides.checked && state.file) {
      ctx.save();
      ctx.strokeStyle = 'rgba(200,245,66,0.65)';
      ctx.setLineDash([10, 8]);
      ctx.lineWidth = Math.max(2, cw * 0.003);
      ctx.strokeRect(cw * 0.05, ch * 0.07, cw * 0.82, ch * 0.76);
      ctx.strokeStyle = 'rgba(255,92,108,0.55)';
      ctx.strokeRect(cw * 0.87, ch * 0.45, cw * 0.11, ch * 0.42);
      ctx.restore();
    }
  }

  /* ---------- waveform ---------- */
  function computePeaks() {
    const bins = 900;
    state.peaks = new Array(bins).fill(0);
    if (!state.windows.length || !state.duration) return;
    const maxRms = Math.max(...state.windows.map((w) => w.rms), 1e-6);
    for (const win of state.windows) {
      const from = Math.min(bins - 1, Math.floor((win.t / state.duration) * bins));
      const to = Math.min(bins - 1, Math.max(from, Math.ceil((win.end / state.duration) * bins) - 1));
      for (let bin = from; bin <= to; bin += 1) {
        state.peaks[bin] = Math.max(state.peaks[bin], win.rms / maxRms);
      }
    }
  }

  function drawWaveform() {
    const canvas = els.waveform;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssWidth = canvas.clientWidth || 600;
    const cssHeight = 84;
    if (canvas.width !== Math.round(cssWidth * dpr)) {
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
    }
    const w = canvas.width;
    const h = canvas.height;
    waveCtx.clearRect(0, 0, w, h);
    waveCtx.fillStyle = '#0d1017';
    waveCtx.fillRect(0, 0, w, h);
    if (!state.duration) {
      waveCtx.fillStyle = '#5b6478';
      waveCtx.font = `${13 * dpr}px system-ui, sans-serif`;
      waveCtx.textAlign = 'center';
      waveCtx.fillText(w < 520 * dpr ? 'Waveform after analysis' : 'Waveform appears after you load a video and run analysis', w / 2, h / 2);
      return;
    }
    const xFor = (t) => (t / state.duration) * w;
    // Silence shading
    waveCtx.fillStyle = 'rgba(255,92,108,0.16)';
    for (const seg of state.silence) {
      waveCtx.fillRect(xFor(seg.start), 0, Math.max(1, xFor(seg.end) - xFor(seg.start)), h);
    }
    // Bars
    const barCount = Math.floor(w / (3 * dpr));
    for (let i = 0; i < barCount; i += 1) {
      const t = (i / barCount) * state.duration;
      const peak = state.peaks.length
        ? state.peaks[Math.min(state.peaks.length - 1, Math.floor((i / barCount) * state.peaks.length))]
        : 0.12;
      const barH = Math.max(2 * dpr, peak * h * 0.88);
      const inTrim = t >= state.start && t <= state.end;
      waveCtx.fillStyle = inTrim ? '#c8f542' : '#39415a';
      waveCtx.fillRect(i * 3 * dpr, (h - barH) / 2, 2 * dpr, barH);
    }
    // Trim handles + playhead
    waveCtx.fillStyle = '#ffffff';
    waveCtx.fillRect(xFor(state.start) - dpr, 0, 2 * dpr, h);
    waveCtx.fillRect(xFor(state.end) - dpr, 0, 2 * dpr, h);
    waveCtx.fillStyle = '#7c5cff';
    waveCtx.fillRect(xFor(els.video.currentTime || 0) - dpr, 0, 2.5 * dpr, h);
  }

  /* ---------- trim ---------- */
  function setTrim(start, end, seek = false) {
    if (!state.duration) return;
    state.start = L.clamp(start, 0, state.duration - 0.2);
    state.end = L.clamp(end, state.start + 0.2, state.duration);
    els.startInput.value = state.start.toFixed(1);
    els.endInput.value = state.end.toFixed(1);
    els.startRange.value = state.start;
    els.endRange.value = state.end;
    els.trimStartLabel.textContent = `In ${L.formatTime(state.start)}`;
    els.trimEndLabel.textContent = `Out ${L.formatTime(state.end)}`;
    els.clipDurationLabel.textContent = `Clip ${(state.end - state.start).toFixed(1)}s`;
    if (seek) els.video.currentTime = state.start;
    drawWaveform();
  }

  function setControlsEnabled(enabled) {
    [els.playBtn, els.startInput, els.endInput, els.startRange, els.endRange,
      els.setStartBtn, els.setEndBtn, els.analyzeBtn, els.exportBtn].forEach((el) => {
      el.disabled = !enabled;
    });
  }

  /* ---------- loading ---------- */
  async function loadFile(file) {
    if (!file) return;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.file = file;
    state.windows = []; state.peaks = []; state.clips = []; state.silence = [];
    state.activeClipId = null;
    els.clipList.innerHTML = '';
    els.silenceList.innerHTML = '';
    els.trimSpeechBtn.disabled = true;
    els.silenceBtn.disabled = true;
    els.exportBatchBtn.disabled = true;
    state.objectUrl = URL.createObjectURL(file);
    els.video.src = state.objectUrl;
    els.fileMeta.innerHTML = '<p class="muted">Loading video metadata…</p>';
    try {
      await new Promise((resolve, reject) => {
        const onMeta = () => { cleanup(); resolve(); };
        const onError = () => { cleanup(); reject(new Error('metadata')); };
        const cleanup = () => {
          els.video.removeEventListener('loadedmetadata', onMeta);
          els.video.removeEventListener('error', onError);
        };
        els.video.addEventListener('loadedmetadata', onMeta);
        els.video.addEventListener('error', onError);
      });
    } catch {
      els.fileMeta.innerHTML = '<p class="muted">This browser could not read that file. Try MP4 (H.264) or WebM — MKV/HEVC support is a coin flip.</p>';
      toast('Could not read that video format. Try MP4 or WebM.');
      return;
    }
    state.duration = els.video.duration || 0;
    els.previewWrap.classList.add('loaded');
    els.startRange.max = state.duration;
    els.endRange.max = state.duration;
    els.fileMeta.innerHTML = `
      <strong>${file.name.replace(/[<>&"]/g, '')}</strong>
      <div class="meta-grid">
        <span>Duration <b>${L.formatTime(state.duration)}</b></span>
        <span>Size <b>${formatBytes(file.size)}</b></span>
        <span>Resolution <b>${els.video.videoWidth}×${els.video.videoHeight}</b></span>
        <span>Type <b>${(file.type || 'video').replace(/[<>&"]/g, '')}</b></span>
      </div>`;
    setControlsEnabled(true);
    els.backendRunBtn.disabled = false;
    setTrim(0, Math.min(state.duration, Number(els.clipLength.value) || 30), true);
    els.analyzeHint.textContent = file.size > 400 * 1024 * 1024
      ? 'Heads up: that file is huge. Audio analysis will use a lot of RAM and may fail on weaker devices. Manual trim/export still works.'
      : 'Analysis reads the audio track locally. Long files take a moment and use real RAM — close the 40 Chrome tabs first.';
    toast('Video loaded. Hit “Analyze audio & find clips”.');
    drawPreview();
    drawWaveform();
  }

  /* ---------- demo clip generator ---------- */
  async function generateDemo() {
    if (typeof MediaRecorder === 'undefined') {
      toast('MediaRecorder is not available in this browser.');
      return;
    }
    els.demoBtn.disabled = true;
    const originalText = els.demoBtn.textContent;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1280; canvas.height = 720;
      const c = canvas.getContext('2d');
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = audioCtx.createMediaStreamDestination();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sawtooth';
      gain.gain.value = 0;
      osc.connect(gain).connect(dest);
      osc.start();
      const stream = canvas.captureStream(30);
      dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      const mime = ['video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
      const totalMs = 10000;
      const started = performance.now();
      recorder.start(200);
      await new Promise((resolve) => {
        const tick = () => {
          const elapsed = performance.now() - started;
          const t = elapsed / 1000;
          els.demoBtn.textContent = `Generating test clip… ${Math.max(0, 10 - t).toFixed(0)}s`;
          // Quiet intro, loud section, silence, loud finale — so analysis has something to find.
          let level = 0.04; let freq = 220; let label = 'quiet intro';
          if (t >= 2 && t < 5) { level = 0.5; freq = 440; label = 'LOUD highlight'; }
          else if (t >= 5 && t < 7) { level = 0; freq = 220; label = 'silence…'; }
          else if (t >= 7) { level = 0.65; freq = 660; label = 'LOUDEST finale'; }
          gain.gain.setTargetAtTime(level, audioCtx.currentTime, 0.03);
          osc.frequency.setTargetAtTime(freq, audioCtx.currentTime, 0.03);
          const hue = 80 + t * 24;
          c.fillStyle = `hsl(${hue} 55% 16%)`;
          c.fillRect(0, 0, 1280, 720);
          c.fillStyle = '#c8f542';
          const bars = 24;
          for (let i = 0; i < bars; i += 1) {
            const h = 40 + Math.abs(Math.sin(t * 3 + i)) * (level * 620 + 30);
            c.fillRect(90 + i * 46, 560 - h, 30, h);
          }
          c.fillStyle = '#fff';
          c.font = '800 64px system-ui, sans-serif';
          c.textAlign = 'center';
          c.fillText(label, 640, 180);
          c.font = '700 44px system-ui, sans-serif';
          c.fillText(`${t.toFixed(1)}s`, 640, 250);
          if (elapsed < totalMs) requestAnimationFrame(tick);
          else resolve();
        };
        tick();
      });
      recorder.stop();
      osc.stop();
      await stopped;
      await audioCtx.close().catch(() => {});
      const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
      await loadFile(new File([blob], 'clipforge-test-clip.webm', { type: blob.type }));
      toast('Test clip ready. Now run the analysis.');
    } catch (error) {
      console.error(error);
      toast('Test clip generation failed in this browser.');
    } finally {
      els.demoBtn.disabled = false;
      els.demoBtn.textContent = originalText;
    }
  }

  /* ---------- analysis ---------- */
  async function analyze() {
    if (!state.file) return;
    els.analyzeBtn.disabled = true;
    els.analyzeBtn.textContent = 'Decoding audio…';
    try {
      const buffer = await state.file.arrayBuffer();
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const decodeCtx = new AudioCtx();
      let audioBuffer;
      try {
        audioBuffer = await decodeCtx.decodeAudioData(buffer);
      } finally {
        decodeCtx.close().catch(() => {});
      }
      const channels = [];
      for (let i = 0; i < Math.min(2, audioBuffer.numberOfChannels); i += 1) {
        channels.push(audioBuffer.getChannelData(i));
      }
      state.windows = L.analyzeChannels(channels, audioBuffer.sampleRate, 0.25);
      computePeaks();
      refreshAnalysisResults();
      toast(`Found ${state.clips.length} auto clip${state.clips.length === 1 ? '' : 's'} and ${state.silence.length} silent gap${state.silence.length === 1 ? '' : 's'}.`);
    } catch (error) {
      console.error(error);
      els.analyzeHint.textContent = 'Audio decoding failed for this file/codec, so auto-highlight is unavailable. Manual trim, framing, captions and export still work. MP4 (H.264+AAC) or WebM analyzes most reliably.';
      toast('Audio analysis failed for this codec. Manual clipping still works.');
    } finally {
      els.analyzeBtn.disabled = false;
      els.analyzeBtn.textContent = 'Analyze audio & find clips';
      drawWaveform();
    }
  }

  function refreshAnalysisResults() {
    const sensitivity = Number(els.sensitivity.value) / 100;
    state.clips = L.findHighlights(state.windows, state.duration, {
      clipLength: Number(els.clipLength.value),
      count: Number(els.clipCount.value),
      sensitivity,
    });
    state.silence = L.findSilence(state.windows, { minDuration: 0.8, sensitivity });
    renderClips();
    const requested = Number(els.clipCount.value);
    els.analyzeHint.textContent = state.clips.length < requested
      ? `Only ${state.clips.length} non-overlapping ${els.clipLength.value}s clip${state.clips.length === 1 ? '' : 's'} fit this ${L.formatTime(state.duration)} video. Shorten the clip length to get more.`
      : 'Analysis complete. Click a clip to preview it, or batch-export the selected ones.';
    els.trimSpeechBtn.disabled = !state.windows.length;
    els.silenceBtn.disabled = !state.windows.length;
    els.exportBatchBtn.disabled = !state.clips.length;
    drawWaveform();
  }

  function renderClips() {
    els.clipList.innerHTML = '';
    if (!state.clips.length) {
      els.clipList.innerHTML = '<p class="muted">No clips yet. Run the analysis.</p>';
      return;
    }
    for (const clip of state.clips) {
      const card = document.createElement('div');
      card.className = `clip-card${state.activeClipId === clip.id ? ' active' : ''}`;
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.innerHTML = `
        <div class="clip-top">
          <span class="score">${clip.score}</span>
          <span class="clip-time">${L.formatTime(clip.start)} → ${L.formatTime(clip.end)}</span>
          <label class="clip-select"><input type="checkbox" data-clip-select="${clip.id}" checked> Batch</label>
        </div>
        <div class="clip-reason">${clip.reason} · ${(clip.end - clip.start).toFixed(0)}s · click to load in preview</div>`;
      const apply = () => {
        state.activeClipId = clip.id;
        setTrim(clip.start, clip.end, true);
        renderClips();
        els.video.play().catch(() => {});
        resumeAudioGraph();
      };
      card.addEventListener('click', (event) => {
        if (event.target.matches('input[type="checkbox"]')) return;
        apply();
      });
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); apply(); }
      });
      els.clipList.appendChild(card);
    }
  }

  function renderSilence() {
    if (!state.silence.length) {
      els.silenceList.innerHTML = '<span>No silent gaps over 0.8s found. Clean audio, nice.</span>';
      return;
    }
    const total = state.silence.reduce((sum, s) => sum + s.duration, 0);
    els.silenceList.innerHTML =
      `<span><strong>${state.silence.length} gaps · ${total.toFixed(1)}s of dead air</strong></span>` +
      state.silence.slice(0, 12).map((s) =>
        `<span>${L.formatTime(s.start)} → ${L.formatTime(s.end)} (${s.duration.toFixed(1)}s)</span>`).join('') +
      (state.silence.length > 12 ? `<span>…and ${state.silence.length - 12} more</span>` : '');
  }

  /* ---------- playback ---------- */
  function resumeAudioGraph() {
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
  }
  function togglePlay() {
    if (!state.file) return;
    resumeAudioGraph();
    if (els.video.paused) {
      if (els.video.currentTime < state.start || els.video.currentTime >= state.end) {
        els.video.currentTime = state.start;
      }
      els.video.play().catch(() => toast('Playback was blocked. Click play again.'));
    } else els.video.pause();
  }

  function maybeSkipSilence() {
    if (!els.skipSilence.checked || els.video.paused) return;
    const t = els.video.currentTime;
    const segment = state.silence.find((s) => t >= s.start && t < s.end - 0.05);
    if (segment && segment.end < state.end) els.video.currentTime = segment.end;
  }

  function frameLoop() {
    drawPreview(state.exporting);
    if (state.duration) {
      const t = els.video.currentTime || 0;
      els.timeLabel.textContent = `${L.formatTime(t)} / ${L.formatTime(state.duration)}`;
      els.playBtn.textContent = els.video.paused ? '▶' : '❚❚';
      if (!state.exporting && !els.video.paused) {
        maybeSkipSilence();
        if (t >= state.end) {
          if (els.loopClip.checked) els.video.currentTime = state.start;
          else { els.video.pause(); els.video.currentTime = state.end; }
        }
      }
      drawWaveform();
    }
    requestAnimationFrame(frameLoop);
  }

  /* ---------- export ---------- */
  function ensureAudioGraph() {
    if (state.audioDest) return state.audioDest;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new AudioCtx();
    state.mediaSource = state.audioCtx.createMediaElementSource(els.video);
    state.audioGain = state.audioCtx.createGain();
    state.audioDest = state.audioCtx.createMediaStreamDestination();
    state.mediaSource.connect(state.audioGain);
    state.audioGain.connect(state.audioCtx.destination);
    state.audioGain.connect(state.audioDest);
    return state.audioDest;
  }

  function pickMimeType() {
    const candidates = [
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4',
    ];
    return candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  }

  function seekTo(time) {
    return new Promise((resolve) => {
      if (Math.abs(els.video.currentTime - time) < 0.03 && els.video.readyState >= 2) {
        resolve();
        return;
      }
      const done = () => { els.video.removeEventListener('seeked', done); resolve(); };
      els.video.addEventListener('seeked', done);
      els.video.currentTime = time;
      setTimeout(done, 2500);
    });
  }

  async function exportClip(clip, label) {
    if (typeof MediaRecorder === 'undefined' || !els.preview.captureStream) {
      throw new Error('This browser cannot record canvas video. Use Chrome, Edge, or Safari 17+.');
    }
    setTrim(clip.start, clip.end, false);
    resizeCanvas();
    drawPreview(true);
    const stream = els.preview.captureStream(30);
    if (els.audioMode.value === 'keep') {
      try {
        const dest = ensureAudioGraph();
        await state.audioCtx.resume();
        dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      } catch (error) {
        console.warn('Audio capture unavailable, exporting silent video.', error);
        toast('Audio capture unavailable — exporting silent video.');
      }
    }
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: els.quality.value === '1080' ? 12_000_000 : 7_000_000,
      audioBitsPerSecond: 160_000,
    });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });

    await seekTo(clip.start);
    drawPreview(true);
    recorder.start(250);
    await els.video.play();
    const clipSeconds = clip.end - clip.start;
    const deadline = Date.now() + (clipSeconds + 8) * 1000;
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        maybeSkipSilence();
        const t = els.video.currentTime;
        const progress = L.clamp(((t - clip.start) / clipSeconds) * 100, 0, 100);
        els.progressBar.style.width = `${progress}%`;
        els.progressLabel.textContent =
          `Exporting ${label}: ${L.formatTime(Math.max(0, t - clip.start))} / ${L.formatTime(clipSeconds)} — keep this tab in front.`;
        if (state.cancelExport || t >= clip.end || els.video.ended || Date.now() > deadline) {
          clearInterval(timer);
          resolve();
        }
      }, 100);
    });
    els.video.pause();
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    if (state.cancelExport) throw new Error('cancelled');
    const type = recorder.mimeType || mimeType || 'video/webm';
    const extension = type.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type });
    if (!blob.size) throw new Error('Export produced an empty file. Try Chrome/Edge.');
    const base = ((state.file?.name || 'clip').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)) || 'clip';
    const filename = `${base}-${label}-${Math.round(clip.start)}s-${state.aspect.replace(':', 'x')}.${extension}`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    const log = document.createElement('div');
    log.innerHTML = `Done: <a href="${url}" download="${filename}">${filename}</a> · ${formatBytes(blob.size)} · ${els.preview.width}×${els.preview.height}`;
    els.exportLog.prepend(log);
    return { blob, url, filename };
  }

  async function runExport(jobs) {
    if (state.exporting || !jobs.length) return;
    state.exporting = true;
    state.cancelExport = false;
    els.progressWrap.hidden = false;
    els.progressBar.style.width = '0%';
    els.exportBtn.disabled = true;
    els.exportBatchBtn.disabled = true;
    const originalTrim = { start: state.start, end: state.end };
    try {
      for (let i = 0; i < jobs.length; i += 1) {
        await exportClip(jobs[i].clip, jobs[i].label);
        if (i < jobs.length - 1) await new Promise((r) => setTimeout(r, 700));
      }
      toast(jobs.length > 1 ? `Batch done: ${jobs.length} clips exported.` : 'Clip exported. Check your downloads.');
    } catch (error) {
      if (error.message === 'cancelled') toast('Export cancelled.');
      else {
        console.error(error);
        toast(error.message || 'Export failed.');
      }
    } finally {
      state.exporting = false;
      els.progressWrap.hidden = true;
      els.exportBtn.disabled = !state.file;
      els.exportBatchBtn.disabled = !state.clips.length;
      setTrim(originalTrim.start, originalTrim.end, true);
    }
  }


  /* ---------- backend Whisper mode ---------- */
  const BACKEND_KEY = 'clipforge-backend-v1';
  function backendBase() {
    return (els.backendUrl.value || '').trim().replace(/\/+$/, '');
  }
  function backendHeaders() {
    const key = els.backendKey.value.trim();
    return key ? { 'X-API-Key': key } : {};
  }
  function saveBackendSettings() {
    try {
      localStorage.setItem(BACKEND_KEY, JSON.stringify({
        url: els.backendUrl.value, language: els.backendLanguage.value,
        model: els.backendModel.value, captionStyle: els.backendCaptionStyle.value,
        loudnorm: els.backendLoudnorm.value,
      }));
    } catch { /* ignore */ }
  }
  function loadBackendSettings() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(BACKEND_KEY) || 'null'); } catch { saved = null; }
    const sameOrigin = !location.hostname.endsWith('github.io') && location.protocol.startsWith('http');
    els.backendUrl.value = saved?.url || (sameOrigin ? location.origin : 'http://127.0.0.1:8000');
    if (saved?.language) els.backendLanguage.value = saved.language;
    if (saved?.model) els.backendModel.value = saved.model;
    if (saved?.captionStyle) els.backendCaptionStyle.value = saved.captionStyle;
    if (saved?.loudnorm) els.backendLoudnorm.value = saved.loudnorm;
  }
  async function backendFetch(path, options = {}) {
    const base = backendBase();
    if (!base) throw new Error('Set the backend URL first.');
    let response;
    try {
      response = await fetch(base + path, {
        ...options,
        headers: { ...backendHeaders(), ...(options.headers || {}) },
      });
    } catch {
      throw new Error(`Cannot reach backend at ${base}. Is it running? Start it, then test again.`);
    }
    if (!response.ok) {
      let detail = `Backend error ${response.status}`;
      try { detail = (await response.json()).detail || detail; } catch { /* keep default */ }
      throw new Error(detail);
    }
    return response;
  }
  async function testBackend() {
    els.backendStatus.textContent = 'Testing connection…';
    try {
      const health = await (await backendFetch('/api/health')).json();
      els.backendStatus.textContent =
        `Connected: ${health.service} v${health.version}, transcriber ${health.transcriber}, ` +
        `default model ${health.default_model}, auth ${health.auth_required ? 'required' : 'off'}, ` +
        `upload limit ${health.max_upload_mb} MB.`;
      toast('Backend connected.');
      saveBackendSettings();
      return health;
    } catch (error) {
      els.backendStatus.textContent = error.message;
      toast('Backend connection failed.');
      return null;
    }
  }
  async function downloadBackendFile(jobId, filePath, filename) {
    const response = await backendFetch(`/api/jobs/${jobId}/files/${filePath}`);
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || filePath.split('/').pop();
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function renderBackendResults(job) {
    const result = job.result;
    els.backendResults.innerHTML = '';
    if (!result) return;
    const summary = document.createElement('div');
    summary.className = 'clip-card';
    summary.innerHTML = `
      <div class="clip-top"><span class="score">${result.clips.length}</span>
      <span class="clip-time">clips · ${result.language} · ${result.word_count} words</span></div>
      <div class="clip-reason">${result.model} — ${String(result.transcript_excerpt || '').slice(0, 220).replace(/[<>&"]/g, '')}…</div>
      <div class="backend-downloads">
        <button type="button" data-file="${result.files.transcript_srt}">Transcript .srt</button>
        <button type="button" data-file="${result.files.transcript_vtt}">Transcript .vtt</button>
        <button type="button" data-file="${result.files.transcript_json}">Transcript .json</button>
      </div>`;
    els.backendResults.appendChild(summary);
    for (const clip of result.clips) {
      const card = document.createElement('div');
      card.className = 'clip-card';
      card.innerHTML = `
        <div class="clip-top"><span class="score">${clip.score}</span>
        <span class="clip-time">${L.formatTime(clip.start)} → ${L.formatTime(clip.end)}</span></div>
        <div class="clip-reason">${clip.reasons.join(' · ')}<br>${String(clip.transcript_excerpt || '').slice(0, 180).replace(/[<>&"]/g, '')}</div>
        <div class="backend-downloads">
          <button type="button" data-file="${clip.video}">Download MP4 (${formatBytes(clip.size_bytes)})</button>
          <button type="button" data-file="${clip.captions_srt}">.srt</button>
          <button type="button" data-file="${clip.captions_vtt}">.vtt</button>
          <button type="button" data-file="${clip.captions_ass}">.ass</button>
        </div>`;
      els.backendResults.appendChild(card);
    }
    els.backendResults.querySelectorAll('button[data-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        downloadBackendFile(job.id, btn.dataset.file).catch((e) => toast(e.message));
      });
    });
  }
  async function runBackend() {
    if (!state.file) { toast('Load a video first, genius.'); return; }
    saveBackendSettings();
    els.backendRunBtn.disabled = true;
    els.backendResults.innerHTML = '';
    els.backendProgressWrap.hidden = false;
    els.backendProgressBar.style.width = '2%';
    els.backendProgressLabel.textContent = 'Uploading to backend…';
    try {
      const form = new FormData();
      form.append('file', state.file, state.file.name);
      form.append('language', els.backendLanguage.value);
      form.append('model', els.backendModel.value);
      form.append('clip_length', els.clipLength.value);
      form.append('clip_count', els.clipCount.value);
      form.append('aspect', state.aspect);
      form.append('fit', els.fitMode.value);
      form.append('caption_style', els.backendCaptionStyle.value);
      form.append('hook_text', els.hookText.value.trim());
      form.append('loudnorm', els.backendLoudnorm.value);
      let job = await (await backendFetch('/api/jobs', { method: 'POST', body: form })).json();
      els.backendStatus.textContent = `Job ${job.id} accepted. Transcription runs on your backend, not in this tab.`;
      while (job.status !== 'done' && job.status !== 'failed') {
        await new Promise((r) => setTimeout(r, 2000));
        job = await (await backendFetch(`/api/jobs/${job.id}`)).json();
        els.backendProgressBar.style.width = `${job.progress || 0}%`;
        els.backendProgressLabel.textContent =
          `${String(job.stage || job.status).replaceAll('_', ' ')} — ${job.progress || 0}%`;
      }
      if (job.status === 'failed') throw new Error(job.error || 'Backend job failed.');
      els.backendProgressBar.style.width = '100%';
      els.backendProgressLabel.textContent = 'Done. Download your clips below.';
      els.backendStatus.textContent =
        `Done: ${job.result.clips.length} clips, language ${job.result.language}, model ${job.result.model}.`;
      renderBackendResults(job);
      toast('Backend clips ready.');
    } catch (error) {
      els.backendStatus.textContent = error.message;
      els.backendProgressLabel.textContent = 'Failed.';
      toast('Backend job failed. Read the status line.');
    } finally {
      els.backendRunBtn.disabled = !state.file;
    }
  }

  /* ---------- events ---------- */
  els.dropzone.addEventListener('click', () => els.fileInput.click());
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.fileInput.click(); }
  });
  els.demoBtn.addEventListener('click', (e) => { e.stopPropagation(); generateDemo(); });
  els.fileInput.addEventListener('change', () => loadFile(els.fileInput.files[0]));
  ['dragenter', 'dragover'].forEach((name) => els.dropzone.addEventListener(name, (e) => {
    e.preventDefault(); els.dropzone.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach((name) => els.dropzone.addEventListener(name, (e) => {
    e.preventDefault(); els.dropzone.classList.remove('dragging');
  }));
  els.dropzone.addEventListener('drop', (e) => loadFile(e.dataTransfer.files[0]));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  els.analyzeBtn.addEventListener('click', analyze);
  [els.clipLength, els.clipCount].forEach((el) => el.addEventListener('change', () => {
    saveSettings();
    if (state.windows.length) refreshAnalysisResults();
  }));
  els.sensitivity.addEventListener('input', () => {
    els.sensitivityOut.textContent = `${els.sensitivity.value}%`;
    saveSettings();
  });
  els.sensitivity.addEventListener('change', () => {
    if (state.windows.length) refreshAnalysisResults();
  });
  els.silenceBtn.addEventListener('click', renderSilence);
  els.trimSpeechBtn.addEventListener('click', () => {
    const bounds = L.speechBounds(state.windows, state.duration);
    setTrim(bounds.start, bounds.end, true);
    toast(`Trimmed to speech: ${L.formatTime(bounds.start)} → ${L.formatTime(bounds.end)}.`);
  });
  els.skipSilence.addEventListener('change', saveSettings);

  els.playBtn.addEventListener('click', togglePlay);
  els.preview.addEventListener('click', togglePlay);
  els.setStartBtn.addEventListener('click', () => setTrim(els.video.currentTime, state.end));
  els.setEndBtn.addEventListener('click', () => setTrim(state.start, els.video.currentTime));
  els.startInput.addEventListener('change', () => setTrim(Number(els.startInput.value), state.end, true));
  els.endInput.addEventListener('change', () => setTrim(state.start, Number(els.endInput.value)));
  els.startRange.addEventListener('input', () => setTrim(Number(els.startRange.value), state.end, true));
  els.endRange.addEventListener('input', () => setTrim(state.start, Number(els.endRange.value)));

  let waveDrag = null;
  const waveTime = (event) => {
    const rect = els.waveform.getBoundingClientRect();
    return L.clamp(((event.clientX - rect.left) / rect.width) * state.duration, 0, state.duration);
  };
  els.waveform.addEventListener('pointerdown', (event) => {
    if (!state.duration) return;
    els.waveform.setPointerCapture(event.pointerId);
    const t = waveTime(event);
    const nearStart = Math.abs(t - state.start) < state.duration * 0.02;
    const nearEnd = Math.abs(t - state.end) < state.duration * 0.02;
    waveDrag = nearStart ? 'start' : nearEnd ? 'end' : 'seek';
    if (waveDrag === 'seek') els.video.currentTime = t;
    if (waveDrag === 'start') setTrim(t, state.end, true);
    if (waveDrag === 'end') setTrim(state.start, t);
  });
  els.waveform.addEventListener('pointermove', (event) => {
    if (!waveDrag || !state.duration) return;
    const t = waveTime(event);
    if (waveDrag === 'seek') els.video.currentTime = t;
    if (waveDrag === 'start') setTrim(t, state.end, true);
    if (waveDrag === 'end') setTrim(state.start, t);
  });
  els.waveform.addEventListener('pointerup', () => { waveDrag = null; });

  els.aspectGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-aspect]');
    if (btn) setAspect(btn.dataset.aspect);
  });
  const syncOutputs = () => {
    els.zoomOut.textContent = `${els.zoom.value}%`;
    els.offsetXOut.textContent = `${els.offsetX.value}%`;
    els.offsetYOut.textContent = `${els.offsetY.value}%`;
    els.sensitivityOut.textContent = `${els.sensitivity.value}%`;
  };
  [els.fitMode, els.zoom, els.offsetX, els.offsetY, els.hookText, els.captionText,
    els.captionSize, els.captionPos, els.captionColor, els.quality].forEach((el) => {
    el.addEventListener('input', () => { syncOutputs(); saveSettings(); drawPreview(); });
    el.addEventListener('change', () => { syncOutputs(); saveSettings(); drawPreview(); });
  });

  els.captionFile.addEventListener('change', async () => {
    const file = els.captionFile.files[0];
    if (!file) return;
    state.captions = L.parseCaptions(await file.text());
    els.clearCaptionsBtn.disabled = !state.captions.length;
    els.captionStatus.textContent = state.captions.length
      ? `${state.captions.length} timed cues loaded from ${file.name}. They override the whole-clip caption while active.`
      : 'No valid cues found in that file. Check the .srt/.vtt format.';
    toast(state.captions.length ? 'Timed captions loaded.' : 'No captions found in that file.');
  });
  els.clearCaptionsBtn.addEventListener('click', () => {
    state.captions = [];
    els.captionFile.value = '';
    els.clearCaptionsBtn.disabled = true;
    els.captionStatus.textContent = 'No timed captions loaded.';
  });

  els.exportBtn.addEventListener('click', () => {
    runExport([{ clip: { start: state.start, end: state.end }, label: 'clip' }]);
  });
  els.exportBatchBtn.addEventListener('click', () => {
    const selectedIds = new Set(
      [...els.clipList.querySelectorAll('input[data-clip-select]:checked')]
        .map((input) => input.dataset.clipSelect),
    );
    const jobs = state.clips
      .filter((clip) => selectedIds.has(clip.id))
      .map((clip, i) => ({ clip, label: `auto${i + 1}` }));
    if (!jobs.length) {
      toast('Select at least one auto clip for batch export.');
      return;
    }
    toast(`Batch exporting ${jobs.length} clips in real time. Allow multiple downloads if asked.`);
    runExport(jobs);
  });
  els.cancelExportBtn.addEventListener('click', () => { state.cancelExport = true; });

  window.addEventListener('keydown', (event) => {
    const tag = document.activeElement?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (event.code === 'Space') { event.preventDefault(); togglePlay(); }
    else if (event.key.toLowerCase() === 'i' && state.duration) setTrim(els.video.currentTime, state.end);
    else if (event.key.toLowerCase() === 'o' && state.duration) setTrim(state.start, els.video.currentTime);
    else if (event.key === 'ArrowRight' && state.duration) els.video.currentTime = Math.min(state.duration, els.video.currentTime + 1);
    else if (event.key === 'ArrowLeft' && state.duration) els.video.currentTime = Math.max(0, els.video.currentTime - 1);
  });
  window.addEventListener('resize', drawWaveform);

  els.backendTestBtn.addEventListener('click', testBackend);
  els.backendRunBtn.addEventListener('click', runBackend);
  [els.backendUrl, els.backendLanguage, els.backendModel, els.backendCaptionStyle, els.backendLoudnorm]
    .forEach((el) => el.addEventListener('change', saveBackendSettings));
  loadBackendSettings();
  loadSettings();
  syncOutputs();
  resizeCanvas();
  drawPreview();
  drawWaveform();
  requestAnimationFrame(frameLoop);

  // Small handle for automated verification; harmless in production.
  window.ClipForgeApp = { state, loadFile, analyze, setTrim, exportClip, els };
})();
