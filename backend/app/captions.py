"""SRT / VTT / ASS caption generation, including word-by-word karaoke."""
from __future__ import annotations

from .models import Segment, Transcript, Word


def _srt_time(seconds: float) -> str:
    seconds = max(0.0, seconds)
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    millis = int(round((seconds - int(seconds)) * 1000))
    if millis == 1000:
        secs += 1
        millis = 0
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def _vtt_time(seconds: float) -> str:
    return _srt_time(seconds).replace(",", ".")


def _ass_time(seconds: float) -> str:
    seconds = max(0.0, seconds)
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    secs = seconds % 60
    return f"{hours}:{minutes:02d}:{secs:05.2f}"


def segments_to_srt(segments: list[Segment], offset: float = 0.0) -> str:
    blocks = []
    index = 1
    for segment in segments:
        start = segment.start - offset
        end = segment.end - offset
        if end <= 0:
            continue
        blocks.append(
            f"{index}\n{_srt_time(max(0, start))} --> {_srt_time(end)}\n{segment.text.strip()}"
        )
        index += 1
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def segments_to_vtt(segments: list[Segment], offset: float = 0.0) -> str:
    body = segments_to_srt(segments, offset)
    # Strip SRT indices and convert timestamps.
    lines = []
    for line in body.splitlines():
        if line.strip().isdigit():
            continue
        lines.append(line.replace(",", ".") if "-->" in line else line)
    return "WEBVTT\n\n" + "\n".join(lines).strip() + "\n"


def transcript_to_srt(transcript: Transcript) -> str:
    return segments_to_srt(transcript.segments)


def transcript_to_vtt(transcript: Transcript) -> str:
    return segments_to_vtt(transcript.segments)


def _ass_escape(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace("{", "\\{")
        .replace("}", "\\}")
        .replace("\n", "\\N")
        .strip()
    )


def group_words(words: list[Word], max_words: int = 4, max_span: float = 2.4) -> list[list[Word]]:
    groups: list[list[Word]] = []
    current: list[Word] = []
    for word in words:
        if current and (
            len(current) >= max_words
            or word.end - current[0].start > max_span
            or word.start - current[-1].end > 0.9
        ):
            groups.append(current)
            current = []
        current.append(word)
    if current:
        groups.append(current)
    return groups


def build_ass(
    words: list[Word],
    clip_start: float,
    clip_end: float,
    width: int,
    height: int,
    style: str = "karaoke",
    hook_text: str = "",
) -> str:
    """ASS subtitles for one clip. Times are rebased to the clip start.

    Karaoke style: each word fills with the accent colour as it is spoken
    (ASS \\kf timing). Block style: plain grouped lines.
    """
    font_size = max(28, int(width * 0.062))
    hook_size = max(30, int(width * 0.058))
    margin_v = int(height * 0.16)
    header = f"""[Script Info]
Title: ClipForge captions
ScriptType: v4.00+
PlayResX: {width}
PlayResY: {height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,DejaVu Sans,{font_size},&H0042F5C8,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,4,1,2,40,40,{margin_v},1
Style: Hook,DejaVu Sans,{hook_size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,4,1,8,40,40,{int(height * 0.06)},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events: list[str] = []
    duration = max(0.1, clip_end - clip_start)
    if hook_text.strip():
        events.append(
            f"Dialogue: 1,{_ass_time(0)},{_ass_time(duration)},Hook,,0,0,0,,"
            f"{_ass_escape(hook_text.strip())}"
        )

    clip_words = [
        Word(w.word.strip(), max(w.start, clip_start), min(w.end, clip_end), w.probability)
        for w in words
        if w.end > clip_start and w.start < clip_end and w.word.strip()
    ]
    if style == "none" or not clip_words:
        return header + "\n".join(events) + "\n"

    if style == "block":
        for group in group_words(clip_words, max_words=7, max_span=3.2):
            start = group[0].start - clip_start
            end = group[-1].end - clip_start
            text = _ass_escape(" ".join(w.word for w in group))
            events.append(
                f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Caption,,0,0,0,,{text}"
            )
    else:  # karaoke
        for group in group_words(clip_words, max_words=4, max_span=2.4):
            start = group[0].start - clip_start
            end = group[-1].end - clip_start
            parts = []
            cursor = group[0].start
            for word in group:
                gap_cs = max(0, int(round((word.start - cursor) * 100)))
                if gap_cs:
                    parts.append(f"{{\\kf{gap_cs}}}")
                word_cs = max(1, int(round((word.end - word.start) * 100)))
                parts.append(f"{{\\kf{word_cs}}}{_ass_escape(word.word)}")
                cursor = word.end
            text = " ".join(parts)
            events.append(
                f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Caption,,0,0,0,,{text}"
            )
    return header + "\n".join(events) + "\n"
