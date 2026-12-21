"""ffmpeg probing, audio extraction and vertical clip rendering."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path


class MediaError(RuntimeError):
    pass


def _run(command: list[str], cwd: Path | None = None, timeout: int = 1800) -> subprocess.CompletedProcess:
    result = subprocess.run(
        command,
        cwd=str(cwd) if cwd else None,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if result.returncode != 0:
        tail = (result.stderr or result.stdout or "").strip().splitlines()[-6:]
        raise MediaError("ffmpeg failed: " + " | ".join(tail))
    return result


def probe(path: Path) -> dict:
    result = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_entries",
            "format=duration,size:stream=codec_type,codec_name,width,height",
            "-of", "json", str(path),
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    if result.returncode != 0:
        raise MediaError("Could not read that media file. Try MP4, MOV, WebM, MP3 or WAV.")
    data = json.loads(result.stdout or "{}")
    streams = data.get("streams", [])
    fmt = data.get("format", {})
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not audio and not video:
        raise MediaError("No audio or video stream found in that file.")
    return {
        "duration": float(fmt.get("duration") or 0),
        "size": int(fmt.get("size") or 0),
        "has_video": video is not None,
        "has_audio": audio is not None,
        "width": int(video.get("width") or 0) if video else 0,
        "height": int(video.get("height") or 0) if video else 0,
        "video_codec": video.get("codec_name") if video else None,
        "audio_codec": audio.get("codec_name") if audio else None,
    }


def extract_audio(source: Path, wav_path: Path) -> None:
    """16 kHz mono WAV: what Whisper and the energy scorer both want."""
    _run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(source),
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
            str(wav_path),
        ],
        timeout=1200,
    )


def output_size(aspect: str) -> tuple[int, int]:
    return {
        "9:16": (720, 1280),
        "4:5": (864, 1080),
        "1:1": (1080, 1080),
        "16:9": (1280, 720),
    }.get(aspect, (720, 1280))


def _video_filter(width: int, height: int, fit: str, has_video: bool, ass_name: str | None) -> str:
    if not has_video:
        base = f"color=c=0x12151d:s={width}x{height}:r=30,format=yuv420p"
        # The colour source is input 1; handled by caller via filter_complex.
        chain = base
    elif fit == "blur":
        chain = (
            f"split[a][b];"
            f"[a]scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},boxblur=24:6,eq=brightness=-0.12[bg];"
            f"[b]scale={width}:{height}:force_original_aspect_ratio=decrease[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2,fps=30,setsar=1"
        )
    elif fit == "contain":
        chain = (
            f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,fps=30,setsar=1"
        )
    else:  # fill
        chain = (
            f"scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},fps=30,setsar=1"
        )
    if ass_name:
        separator = "," if not chain.endswith("]") else ","
        chain = f"{chain}{separator}ass={ass_name}"
    return chain


def render_clip(
    source: Path,
    output: Path,
    start: float,
    end: float,
    aspect: str = "9:16",
    fit: str = "fill",
    ass_path: Path | None = None,
    loudnorm: bool = True,
    has_video: bool = True,
    has_audio: bool = True,
) -> Path:
    width, height = output_size(aspect)
    duration = max(0.5, end - start)
    output.parent.mkdir(parents=True, exist_ok=True)

    # ASS filter path escaping is a minefield; run inside the clip dir and
    # reference the subtitle file by bare filename.
    work_dir = output.parent
    ass_name = None
    if ass_path and ass_path.exists():
        local_ass = work_dir / "captions.ass"
        if ass_path.resolve() != local_ass.resolve():
            local_ass.write_text(ass_path.read_text(encoding="utf-8"), encoding="utf-8")
        ass_name = "captions.ass"

    command = ["ffmpeg", "-y", "-v", "error", "-ss", f"{start:.3f}", "-i", str(source)]
    if not has_video:
        command += [
            "-f", "lavfi", "-t", f"{duration:.3f}",
            "-i", f"color=c=0x12151d:s={width}x{height}:r=30",
        ]
    command += ["-t", f"{duration:.3f}"]

    if has_video:
        video_filter = _video_filter(width, height, fit, True, ass_name)
        command += ["-filter_complex", f"[0:v]{video_filter}[vout]", "-map", "[vout]"]
    else:
        chain = "format=yuv420p"
        if ass_name:
            chain += f",ass={ass_name}"
        command += ["-filter_complex", f"[1:v]{chain}[vout]", "-map", "[vout]"]

    if has_audio:
        audio_filter = "aresample=48000"
        if loudnorm:
            audio_filter += ",loudnorm=I=-14:TP=-1.5:LRA=11"
        command += ["-map", "0:a:0", "-af", audio_filter, "-c:a", "aac", "-b:a", "160k"]
    else:
        command += ["-an"]

    command += [
        "-c:v", "libx264", "-preset", "medium", "-crf", "20",
        "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", "-shortest",
        str(output),
    ]
    _run(command, cwd=work_dir, timeout=1800)
    if not output.exists() or output.stat().st_size == 0:
        raise MediaError("Render produced an empty file.")
    return output
