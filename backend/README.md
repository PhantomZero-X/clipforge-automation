# ClipForge Backend — Whisper version

Self-hosted backend for ClipForge: real speech-to-text with
[faster-whisper](https://github.com/SYSTRAN/faster-whisper) (local, no API
key, no per-minute billing), transcript-aware highlight scoring,
word-by-word karaoke captions, and fast H.264 MP4 rendering via ffmpeg.

The GitHub Pages site cannot run this — static hosting has no server.
Run the backend on your own laptop, a VPS, or any Docker host, then point
step 7 of the studio at it. When self-hosted, the backend also serves the
studio itself at `/`, so everything is same-origin.

## Quick start (Docker, from repo root)

```bash
docker compose up --build
# open http://localhost:8000
```

First run downloads the Whisper model (`base` ≈ 145 MB) into the data
volume. `tiny` is fastest and roughest; `small`/`medium` are more accurate
and slower; `large-v3` wants a GPU.

## Quick start (Python, no Docker)

Requirements: Python 3.10+, ffmpeg on PATH.

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
# open http://127.0.0.1:8000  (studio + API, same origin)
```

Then either use that local studio, or open the GitHub Pages studio and set
the backend URL to `http://127.0.0.1:8000` in step 7.

## Exposing it beyond your machine

Read this before you tunnel it to the internet like a maniac:

1. Set `CLIPFORGE_API_TOKEN` to a long random value. Without it, anyone who
   finds the URL can upload videos and burn your CPU.
2. Set `CLIPFORGE_CORS_ORIGINS` to your exact frontend origin(s).
3. Put it behind HTTPS (reverse proxy / Cloudflare Tunnel). Browsers block
   HTTPS pages calling plain-HTTP backends except localhost.
4. Uploads are capped (`CLIPFORGE_MAX_UPLOAD_MB`, default 500) and duration
   is capped (`CLIPFORGE_MAX_DURATION_SECONDS`, default 2 hours). Jobs are
   deleted after `CLIPFORGE_JOB_TTL_HOURS` (default 24).

See `.env.example` for all settings.

## API

| Endpoint | What |
| --- | --- |
| `GET /api/health` | Status, transcriber, model, limits |
| `POST /api/jobs` | Multipart upload + options → `202 {id, status}` |
| `GET /api/jobs/{id}` | Status, stage, progress, result with clip metadata |
| `GET /api/jobs/{id}/files/{path}` | Download clip MP4 / captions / transcript |
| `DELETE /api/jobs/{id}` | Delete job and its files |

Job options (form fields): `language` (`auto`, `en`, `id`, …), `model`
(`tiny`/`base`/`small`/`medium`/`large-v3`), `clip_length`, `clip_count`,
`aspect` (`9:16`/`4:5`/`1:1`/`16:9`), `fit` (`fill`/`blur`/`contain`),
`caption_style` (`karaoke`/`block`/`none`), `hook_text`, `loudnorm`.

If `CLIPFORGE_API_TOKEN` is set, send it as the `X-API-Key` header.

Example:

```bash
curl -F file=@long-video.mp4 -F clip_length=30 -F clip_count=5 \
     -F language=auto -F model=base http://127.0.0.1:8000/api/jobs
curl http://127.0.0.1:8000/api/jobs/<job_id>
```

## How scoring works

Transparent heuristics, not a virality oracle. Candidate clips start at
transcript segment boundaries and end snapped to sentence boundaries.
Each candidate is scored on audio energy, speech density, hook words
(English + Indonesian), questions/emphasis, numbers, sentence-boundary
cleanliness, and lexical variety, with a penalty for internal silence.
Reasons are returned with every clip so you can see why it ranked.

## Outputs per job

- `clip-XX/clip-XX.mp4` — vertical H.264/AAC, captions burned in
- `clip-XX/captions.srt|vtt|ass`
- `transcript.json|srt|vtt` — full transcript with word timestamps

## Tests

```bash
cd backend
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest tests/ -q
```

API tests use a clearly-labelled fake transcriber
(`CLIPFORGE_TRANSCRIBER=fake`, tests only — never the default) so CI does
not download Whisper models. Real transcription is verified separately
with the `tiny` model.

## Honest limits

- Upload-only. No YouTube/Twitch downloading — bring files you own or may
  clip. URL fetching is deliberately absent (SSRF + rights minefield).
- No face tracking yet; framing is centre-crop / blur / contain.
- CPU transcription speed depends on model + hardware. `base` on a modern
  laptop CPU runs roughly real-time to a few× real-time; `medium` and up
  want patience or a GPU (`CLIPFORGE_DEVICE=cuda`).
- One worker by default (`CLIPFORGE_WORKERS=1`) so jobs don't thrash the
  CPU. Raise it only if the machine can take it.
