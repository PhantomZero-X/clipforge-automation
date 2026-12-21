import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import captions
from app.models import Segment, Transcript, Word
from app.scoring import find_clips, score_window


def make_transcript() -> Transcript:
    segments = []
    lines = [
        (0, 10, "hello everyone welcome back to the channel today we talk about stuff"),
        (10, 20, "wait this is the secret mistake that cost me a million dollars why"),
        (20, 30, "so anyway then we went outside and it was raining a little bit"),
        (30, 40, "finally the truth is insane and nobody believes this free trick"),
    ]
    for start, end, text in lines:
        tokens = text.split()
        step = (end - start) / len(tokens)
        words = [
            Word(token, start + i * step, start + (i + 1) * step, 0.95)
            for i, token in enumerate(tokens)
        ]
        segments.append(Segment(start=start, end=end, text=text + ".", words=words))
    return Transcript(language="en", duration=40, segments=segments, model="test")


def loud_windows():
    windows = []
    for i in range(160):
        t = i * 0.25
        rms = 0.20 if 10 <= t < 20 else 0.05 if 30 <= t < 40 else 0.02
        windows.append({"t": t, "end": t + 0.25, "rms": rms})
    return windows


def test_hook_and_energy_section_scores_highest():
    transcript = make_transcript()
    clips = find_clips(transcript, loud_windows(), clip_length=10, clip_count=3)
    assert clips
    best = max(clips, key=lambda c: c.score)
    assert best.score == 100
    assert best.start < 20 and best.end > 10  # overlaps the loud hook section
    assert best.reasons


def test_score_window_penalises_silence():
    transcript = make_transcript()
    loud, _, _ = score_window(transcript, loud_windows(), 10, 20)
    silent = [{"t": i * 0.25, "end": i * 0.25 + 0.25, "rms": 0.0} for i in range(160)]
    quiet, reasons, _ = score_window(transcript, silent, 10, 20)
    assert loud > quiet
    assert any("silence" in r for r in reasons)


def test_srt_vtt_and_karaoke_ass():
    transcript = make_transcript()
    srt = captions.transcript_to_srt(transcript)
    assert "00:00:10,000 -->" in srt
    vtt = captions.transcript_to_vtt(transcript)
    assert vtt.startswith("WEBVTT")
    assert "00:00:10.000 -->" in vtt

    ass = captions.build_ass(
        transcript.words, clip_start=10, clip_end=20,
        width=720, height=1280, style="karaoke", hook_text="Wait for it {now}",
    )
    assert "PlayResX: 720" in ass
    assert "\\kf" in ass
    assert "Wait for it \\{now\\}" in ass
    assert "Style: Caption" in ass

    block = captions.build_ass(
        transcript.words, 10, 20, 720, 1280, style="block",
    )
    assert "\\kf" not in block

    none = captions.build_ass(transcript.words, 10, 20, 720, 1280, style="none")
    assert "Dialogue:" not in none
