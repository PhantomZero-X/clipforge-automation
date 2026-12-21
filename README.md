# ClipForge — Browser Clipper Automation

A browser-only clipper automation MVP. Upload a video you own, auto-detect
high-energy highlights and silent gaps from the audio track, reframe to
9:16 / 4:5 / 1:1 / 16:9, burn in a hook title and captions, and export clips
— entirely on-device. No server, no upload, no watermark.

## Features

- **Auto highlights** — decodes audio locally, scores quarter-second energy
  windows, and suggests the loudest sustained sections as ready-to-export clips.
- **Silence map + skipping** — finds dead-air gaps against the file's own
  noise floor; playback and export can jump over them. One-click trim to speech.
- **Reframe** — fill-crop, blurred-background, or contain; zoom and X/Y shift
  to frame the subject; TikTok/Reels safe-area guides in preview.
- **Text** — hook title, whole-clip caption, or imported timed `.srt`/`.vtt`
  captions; size, position, and colour controls.
- **Export** — current clip or batch-export selected auto clips. Canvas +
  original audio recorded locally (WebM on Chrome/Edge, MP4 on Safari).
- **Test clip generator** — creates a synthetic 10s clip with quiet/loud/silent
  sections so the automation can be tried without a file.
- Keyboard shortcuts: Space, I/O in/out points, arrow-key nudge.
- Settings persist in `localStorage`. Video files never leave the device.

## Backend Whisper mode (optional, self-hosted)

Step 7 of the studio talks to the optional backend in `backend/`:
faster-whisper transcription with word timestamps, transcript-aware
highlight scoring (English + Indonesian hook words), word-by-word karaoke
captions, loudness normalization, and fast H.264 MP4 rendering via ffmpeg.
The backend also serves this studio same-origin when self-hosted.

```bash
docker compose up --build        # http://localhost:8000
# or: cd backend && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
#     .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Full docs, API, and exposure warnings: [backend/README.md](backend/README.md).

## Honest limits

- No YouTube/Twitch/stream downloading in either mode — bring a file you
  own or may clip. URL fetching is deliberately absent.
- Browser-mode highlight detection is audio-energy based, not speech
  understanding. Whisper transcription needs the self-hosted backend;
  GitHub Pages cannot run it.
- No face tracking yet in either mode; framing is crop/blur/contain plus
  manual zoom/shift in browser mode.
- Browser export renders in real time (30s clip ≈ 30s) and the container
  depends on the browser. Keep the tab in front while exporting.
- Very large files use significant RAM during browser audio analysis.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Opening `index.html` directly also works in most browsers, but a local
server is the reliable route.

## Tests

```bash
node --test tests/logic.test.js
cd backend && .venv/bin/python -m pytest tests/ -q
```

Pure logic (highlight scoring, silence detection, caption parsing, output
sizes) lives in `logic.js` and is shared by the browser app and Node tests.

## Structure

- `index.html` — page, SEO/meta, studio layout
- `styles.css` — responsive dark UI
- `logic.js` — pure, tested analysis logic
- `app.js` — upload, preview rendering, waveform, export
- `tests/logic.test.js` — Node test suite
- `backend/` — FastAPI + faster-whisper backend (see backend/README.md)
- `docker-compose.yml` — one-command self-hosting
