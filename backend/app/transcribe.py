"""Transcription providers. Default: local faster-whisper (no API key)."""
from __future__ import annotations

import array
import threading
import wave
from pathlib import Path

from .models import Segment, Transcript, Word

_model_cache: dict[tuple[str, str, str], object] = {}
_model_lock = threading.Lock()


def _load_model(model_name: str, device: str, compute_type: str):
    key = (model_name, device, compute_type)
    with _model_lock:
        if key not in _model_cache:
            from faster_whisper import WhisperModel

            kwargs: dict = {"device": device}
            if compute_type and compute_type != "default":
                kwargs["compute_type"] = compute_type
            elif device == "cpu":
                kwargs["compute_type"] = "int8"
            _model_cache[key] = WhisperModel(model_name, **kwargs)
        return _model_cache[key]


def load_wav_array(wav_path: Path):
    """Load a 16 kHz mono 16-bit WAV as float32 samples.

    Feeding samples directly avoids faster-whisper's PyAV decode path,
    whose API has broken across av releases (metadata_errors kwarg).
    Our pipeline always extracts exactly this format with ffmpeg.
    """
    import numpy as np

    with wave.open(str(wav_path), "rb") as wav:
        rate = wav.getframerate()
        channels = wav.getnchannels()
        width = wav.getsampwidth()
        raw = wav.readframes(wav.getnframes())
    if width != 2:
        raise ValueError(f"Expected 16-bit WAV, got {width * 8}-bit.")
    samples = array.array("h")
    samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
    audio = np.frombuffer(samples, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    if rate != 16000:
        # Linear resample; our own extraction is always 16 kHz, this is
        # only a safety net for direct callers.
        target = int(len(audio) * 16000 / rate)
        audio = np.interp(
            np.linspace(0, len(audio) - 1, target), np.arange(len(audio)), audio
        ).astype(np.float32)
    return audio


def transcribe_faster_whisper(
    wav_path: Path,
    model_name: str = "base",
    language: str | None = None,
    device: str = "auto",
    compute_type: str = "default",
) -> Transcript:
    model = _load_model(model_name, device, compute_type)
    segments_iter, info = model.transcribe(
        load_wav_array(wav_path),
        language=language or None,
        beam_size=5,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
    )
    segments: list[Segment] = []
    for raw in segments_iter:
        words = [
            Word(
                word=(w.word or "").strip(),
                start=float(w.start),
                end=float(w.end),
                probability=float(getattr(w, "probability", 1.0) or 1.0),
            )
            for w in (raw.words or [])
            if (w.word or "").strip()
        ]
        text = (raw.text or "").strip()
        if not text:
            continue
        if not words:
            words = [Word(text, float(raw.start), float(raw.end), 1.0)]
        segments.append(
            Segment(start=float(raw.start), end=float(raw.end), text=text, words=words)
        )
    return Transcript(
        language=getattr(info, "language", language or "unknown"),
        duration=float(getattr(info, "duration", segments[-1].end if segments else 0.0)),
        segments=segments,
        model=f"faster-whisper/{model_name}",
    )


def transcribe_fake(wav_path: Path, duration: float, language: str | None = None) -> Transcript:
    """Deterministic canned transcript for tests/demos. Clearly labelled.

    Enabled only with CLIPFORGE_TRANSCRIBER=fake. Never the default.
    """
    lines = [
        "Wait, this is the secret nobody tells you about money.",
        "I made this mistake for years and it cost me millions.",
        "Why does this actually work? Let me show you the truth.",
        "First, stop doing the wrong thing every single day.",
        "Finally, the result was completely insane and free.",
    ]
    segments: list[Segment] = []
    if duration <= 0:
        duration = 30.0
    span = duration / len(lines)
    for i, line in enumerate(lines):
        start = i * span
        words = []
        tokens = line.split()
        step = span / max(1, len(tokens))
        for j, token in enumerate(tokens):
            words.append(Word(token, start + j * step, start + (j + 1) * step, 0.99))
        segments.append(Segment(start=start, end=start + span, text=line, words=words))
    return Transcript(
        language=language or "en",
        duration=duration,
        segments=segments,
        model="fake-test-transcriber",
    )
