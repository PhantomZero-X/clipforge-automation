"""Highlight scoring from transcript + audio energy.

This is a transparent heuristic, not a virality oracle: loud, speech-dense
sections with hook language, questions, numbers and clean sentence
boundaries score higher; long internal silence is penalised.
"""
from __future__ import annotations

import array
import math
import re
import wave
from pathlib import Path

from .models import ClipCandidate, Segment, Transcript

HOOK_WORDS = {
    # English
    "secret", "never", "always", "mistake", "wrong", "truth", "free", "money",
    "million", "billion", "shocking", "crazy", "insane", "warning", "stop",
    "wait", "listen", "remember", "important", "best", "worst", "first",
    "finally", "suddenly", "actually", "literally", "nobody", "everybody",
    "how", "why", "what", "imagine", "believe", "discovered", "revealed",
    # Indonesian
    "rahasia", "jangan", "ternyata", "gila", "parah", "uang", "juta",
    "miliar", "gratis", "salah", "benar", "tunggu", "dengar", "penting",
    "akhirnya", "tiba-tiba", "sebenarnya", "kenapa", "bagaimana", "bayangkan",
    "percaya", "ketahuan", "viral", "bahaya", "wajib", "harus",
}

_WORD_RE = re.compile(r"[^\w'-]+", re.UNICODE)
_NUMBER_RE = re.compile(r"\d")


def clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def energy_windows(wav_path: Path, window_seconds: float = 0.25) -> list[dict]:
    """RMS energy windows from a 16-bit mono WAV (ffmpeg extraction target)."""
    windows: list[dict] = []
    with wave.open(str(wav_path), "rb") as wav:
        rate = wav.getframerate()
        channels = wav.getnchannels()
        width = wav.getsampwidth()
        if width != 2:
            return windows
        frames_per_window = max(1, int(rate * window_seconds))
        index = 0
        while True:
            raw = wav.readframes(frames_per_window)
            if not raw:
                break
            samples = array.array("h")
            samples.frombytes(raw[: len(raw) - (len(raw) % 2)])
            if channels > 1:
                samples = samples[::channels]
            if not samples:
                break
            stride = max(1, len(samples) // 2048)
            picked = samples[::stride]
            rms = math.sqrt(sum(s * s for s in picked) / len(picked)) / 32768.0
            windows.append(
                {
                    "t": index * window_seconds,
                    "end": (index + 1) * window_seconds,
                    "rms": rms,
                }
            )
            index += 1
    return windows


def _energy_between(windows: list[dict], start: float, end: float) -> tuple[float, float]:
    """Return (mean RMS, silence ratio) inside [start, end]."""
    inside = [w for w in windows if w["end"] > start and w["t"] < end]
    if not inside:
        return 0.0, 0.0
    mean_rms = sum(w["rms"] for w in inside) / len(inside)
    silence_ratio = sum(1 for w in inside if w["rms"] < 0.012) / len(inside)
    return mean_rms, silence_ratio


def _clean_word(word: str) -> str:
    return _WORD_RE.sub("", word.lower()).strip("'-")


def score_window(
    transcript: Transcript,
    windows: list[dict],
    start: float,
    end: float,
) -> tuple[float, list[str], dict]:
    duration = max(1.0, end - start)
    words = [w for w in transcript.words if w.end > start and w.start < end]
    segments = [s for s in transcript.segments if s.end > start and s.start < end]
    text = " ".join(s.text for s in segments)
    cleaned = [_clean_word(w.word) for w in words]
    cleaned = [w for w in cleaned if w]

    mean_rms, silence_ratio = _energy_between(windows, start, end)
    energy = clamp(mean_rms / 0.22)

    words_per_second = len(words) / duration
    # Speech density peaks around 2.2-3.2 words/sec.
    if words_per_second <= 0:
        density = 0.0
    elif words_per_second < 2.2:
        density = words_per_second / 2.2
    else:
        density = clamp(1.0 - (words_per_second - 3.2) / 3.0)

    hook_hits = sum(1 for w in cleaned if w in HOOK_WORDS)
    hook = clamp(hook_hits / max(3.0, duration / 6.0))
    questions = text.count("?") + text.count("!")
    punctuation = clamp(questions / 3.0)
    numbers = sum(1 for w in cleaned if _NUMBER_RE.search(w))
    number_score = clamp(numbers / 3.0)

    starts_clean = 1.0 if segments and abs(segments[0].start - start) < 1.6 else 0.4
    ends_clean = 1.0 if segments and segments[-1].text.rstrip().endswith((".", "?", "!")) else 0.45
    boundary = (starts_clean + ends_clean) / 2.0

    # Lexical variety: repetitive filler scores lower than varied speech.
    variety = clamp(len(set(cleaned)) / max(1, len(cleaned)) * 1.25) if cleaned else 0.0

    raw = (
        energy * 0.30
        + density * 0.22
        + hook * 0.18
        + punctuation * 0.08
        + number_score * 0.06
        + boundary * 0.08
        + variety * 0.08
    )
    raw *= 1.0 - silence_ratio * 0.45
    if not words:
        raw *= 0.35  # pure noise/music: energy alone should not win

    reasons: list[str] = []
    if energy > 0.65:
        reasons.append("high audio energy")
    if density > 0.75:
        reasons.append("dense, fast speech")
    if hook_hits:
        reasons.append(f"{hook_hits} hook word{'s' if hook_hits != 1 else ''}")
    if questions:
        reasons.append("question/emphasis moments")
    if numbers:
        reasons.append("numbers or amounts mentioned")
    if boundary > 0.8:
        reasons.append("clean sentence boundaries")
    if silence_ratio > 0.3:
        reasons.append("contains noticeable silence (penalised)")
    if not reasons:
        reasons.append("steady speech section")

    features = {
        "energy": round(energy, 3),
        "speech_density_wps": round(words_per_second, 2),
        "hook_hits": hook_hits,
        "silence_ratio": round(silence_ratio, 3),
        "word_count": len(words),
    }
    return raw, reasons[:4], features


def _snap_end(segments: list[Segment], target: float, duration: float) -> float:
    """Snap a clip end to a nearby segment boundary so speech isn't cut mid-word."""
    best = min(target, duration)
    best_distance = 4.0
    for segment in segments:
        distance = abs(segment.end - target)
        if distance < best_distance:
            best_distance = distance
            best = segment.end
    return min(best, duration)


def find_clips(
    transcript: Transcript,
    windows: list[dict],
    clip_length: float = 30.0,
    clip_count: int = 5,
) -> list[ClipCandidate]:
    duration = transcript.duration
    if duration <= 0:
        return []
    clip_length = clamp(clip_length, 5, max(5, duration))

    starts: set[float] = {0.0}
    for segment in transcript.segments:
        starts.add(round(max(0.0, segment.start - 0.4), 2))
        starts.add(round(segment.start, 2))
    # Sliding fallback so music/no-speech videos still get candidates.
    t = 0.0
    while t < duration:
        starts.add(round(t, 2))
        t += max(5.0, clip_length / 3.0)

    candidates: list[ClipCandidate] = []
    for start in sorted(starts):
        if start >= duration - 3:
            continue
        end = _snap_end(transcript.segments, start + clip_length, duration)
        if end - start < min(8.0, duration * 0.6):
            end = min(duration, start + clip_length)
        if end - start < 3:
            continue
        raw, reasons, features = score_window(transcript, windows, start, end)
        excerpt = " ".join(
            s.text.strip()
            for s in transcript.segments
            if s.end > start and s.start < end
        ).strip()
        candidates.append(
            ClipCandidate(
                start=round(start, 2),
                end=round(end, 2),
                score=0,  # normalised below
                reasons=reasons,
                transcript_excerpt=excerpt[:280],
                features={**features, "_raw": raw},
            )
        )

    if not candidates:
        return []
    candidates.sort(key=lambda c: c.features["_raw"], reverse=True)
    best_raw = max(candidates[0].features["_raw"], 1e-6)

    picked: list[ClipCandidate] = []
    for candidate in candidates:
        overlap_too_much = False
        for chosen in picked:
            overlap = min(candidate.end, chosen.end) - max(candidate.start, chosen.start)
            if overlap > 0.25 * min(
                candidate.end - candidate.start, chosen.end - chosen.start
            ):
                overlap_too_much = True
                break
        if overlap_too_much:
            continue
        candidate.score = int(round(clamp(candidate.features["_raw"] / best_raw) * 100))
        candidate.score = max(1, candidate.score)
        del candidate.features["_raw"]
        picked.append(candidate)
        if len(picked) >= clip_count:
            break

    return sorted(picked, key=lambda c: c.start)
