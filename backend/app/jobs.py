"""Filesystem job store + processing pipeline (single-host, no Redis needed)."""
from __future__ import annotations

import json
import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from . import captions as captions_mod
from . import render as render_mod
from . import scoring
from .config import Settings
from .transcribe import transcribe_fake, transcribe_faster_whisper


@dataclass
class JobOptions:
    language: str = "auto"
    model: str = "base"
    clip_length: float = 30.0
    clip_count: int = 5
    aspect: str = "9:16"
    fit: str = "fill"
    caption_style: str = "karaoke"
    hook_text: str = ""
    loudnorm: bool = True

    def to_dict(self) -> dict:
        return self.__dict__.copy()


@dataclass
class Job:
    id: str
    filename: str
    options: JobOptions
    status: str = "queued"
    stage: str = "queued"
    progress: int = 0
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    result: dict | None = None

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "filename": self.filename,
            "options": self.options.to_dict(),
            "status": self.status,
            "stage": self.stage,
            "progress": self.progress,
            "error": self.error,
            "created_at": self.created_at,
            "result": self.result,
        }


class JobManager:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.jobs: dict[str, Job] = {}
        self.lock = threading.Lock()
        self.executor = ThreadPoolExecutor(max_workers=settings.workers)
        self.settings.jobs_dir.mkdir(parents=True, exist_ok=True)
        self._load_existing()

    # -- persistence -----------------------------------------------------
    def job_dir(self, job_id: str) -> Path:
        return self.settings.jobs_dir / job_id

    def _save(self, job: Job) -> None:
        directory = self.job_dir(job.id)
        directory.mkdir(parents=True, exist_ok=True)
        tmp = directory / "job.json.tmp"
        tmp.write_text(json.dumps(job.to_dict(), indent=2), encoding="utf-8")
        tmp.replace(directory / "job.json")

    def _load_existing(self) -> None:
        for path in self.settings.jobs_dir.glob("*/job.json"):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                job = Job(
                    id=data["id"],
                    filename=data.get("filename", ""),
                    options=JobOptions(**data.get("options", {})),
                    status=data.get("status", "failed"),
                    stage=data.get("stage", ""),
                    progress=int(data.get("progress", 0)),
                    error=data.get("error"),
                    created_at=float(data.get("created_at", time.time())),
                    result=data.get("result"),
                )
                if job.status in {"queued", "running"}:
                    job.status = "failed"
                    job.error = "Server restarted while this job was running. Submit it again."
                self.jobs[job.id] = job
            except Exception:
                continue

    def cleanup_old(self) -> None:
        cutoff = time.time() - self.settings.job_ttl_hours * 3600
        with self.lock:
            stale = [
                job_id
                for job_id, job in self.jobs.items()
                if job.created_at < cutoff and job.status in {"done", "failed"}
            ]
            for job_id in stale:
                del self.jobs[job_id]
                shutil.rmtree(self.job_dir(job_id), ignore_errors=True)

    # -- lifecycle -------------------------------------------------------
    def create(self, filename: str, options: JobOptions) -> Job:
        self.cleanup_old()
        job = Job(id=uuid.uuid4().hex[:16], filename=filename, options=options)
        with self.lock:
            self.jobs[job.id] = job
        self.job_dir(job.id).mkdir(parents=True, exist_ok=True)
        self._save(job)
        return job

    def get(self, job_id: str) -> Job | None:
        with self.lock:
            return self.jobs.get(job_id)

    def delete(self, job_id: str) -> bool:
        with self.lock:
            job = self.jobs.pop(job_id, None)
        if not job:
            return False
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)
        return True

    def submit(self, job: Job, source_path: Path) -> None:
        self.executor.submit(self._process, job, source_path)

    def _update(self, job: Job, stage: str, progress: int, status: str = "running") -> None:
        job.stage = stage
        job.progress = progress
        job.status = status
        self._save(job)

    # -- pipeline --------------------------------------------------------
    def _process(self, job: Job, source_path: Path) -> None:
        directory = self.job_dir(job.id)
        output_dir = directory / "output"
        output_dir.mkdir(parents=True, exist_ok=True)
        try:
            self._update(job, "probing", 5)
            info = render_mod.probe(source_path)
            if info["duration"] > self.settings.max_duration_seconds:
                raise ValueError(
                    f"Video is {info['duration'] / 60:.0f} minutes; limit is "
                    f"{self.settings.max_duration_seconds // 60} minutes."
                )
            if not info["has_audio"]:
                raise ValueError("That file has no audio track, so Whisper has nothing to transcribe.")

            self._update(job, "extracting_audio", 12)
            wav_path = directory / "audio.wav"
            render_mod.extract_audio(source_path, wav_path)

            self._update(job, "transcribing", 25)
            language = None if job.options.language in {"", "auto"} else job.options.language
            if self.settings.transcriber == "fake":
                transcript = transcribe_fake(wav_path, info["duration"], language)
            else:
                transcript = transcribe_faster_whisper(
                    wav_path,
                    model_name=job.options.model,
                    language=language,
                    device=self.settings.device,
                    compute_type=self.settings.compute_type,
                )
            if transcript.duration <= 0:
                transcript.duration = info["duration"]

            (output_dir / "transcript.json").write_text(
                json.dumps(transcript.to_dict(), indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
            (output_dir / "transcript.srt").write_text(
                captions_mod.transcript_to_srt(transcript), encoding="utf-8"
            )
            (output_dir / "transcript.vtt").write_text(
                captions_mod.transcript_to_vtt(transcript), encoding="utf-8"
            )

            self._update(job, "scoring", 55)
            windows = scoring.energy_windows(wav_path)
            clips = scoring.find_clips(
                transcript,
                windows,
                clip_length=job.options.clip_length,
                clip_count=job.options.clip_count,
            )
            if not clips:
                raise ValueError("No clip candidates found. Is there speech in that file?")

            width, height = render_mod.output_size(job.options.aspect)
            rendered: list[dict] = []
            for index, clip in enumerate(clips, start=1):
                self._update(
                    job,
                    f"rendering_clip_{index}_of_{len(clips)}",
                    55 + int(40 * (index - 1) / len(clips)),
                )
                clip_dir = output_dir / f"clip-{index:02d}"
                clip_dir.mkdir(parents=True, exist_ok=True)
                ass_text = captions_mod.build_ass(
                    transcript.words,
                    clip.start,
                    clip.end,
                    width,
                    height,
                    style=job.options.caption_style,
                    hook_text=job.options.hook_text,
                )
                ass_path = clip_dir / "captions.ass"
                ass_path.write_text(ass_text, encoding="utf-8")
                clip_segments = [
                    s for s in transcript.segments if s.end > clip.start and s.start < clip.end
                ]
                (clip_dir / "captions.srt").write_text(
                    captions_mod.segments_to_srt(clip_segments, offset=clip.start),
                    encoding="utf-8",
                )
                (clip_dir / "captions.vtt").write_text(
                    captions_mod.segments_to_vtt(clip_segments, offset=clip.start),
                    encoding="utf-8",
                )
                video_path = clip_dir / f"clip-{index:02d}.mp4"
                render_mod.render_clip(
                    source_path,
                    video_path,
                    clip.start,
                    clip.end,
                    aspect=job.options.aspect,
                    fit=job.options.fit,
                    ass_path=ass_path if job.options.caption_style != "none" or job.options.hook_text else None,
                    loudnorm=job.options.loudnorm,
                    has_video=info["has_video"],
                    has_audio=info["has_audio"],
                )
                rendered.append(
                    {
                        **clip.to_dict(),
                        "index": index,
                        "video": f"clip-{index:02d}/clip-{index:02d}.mp4",
                        "captions_srt": f"clip-{index:02d}/captions.srt",
                        "captions_vtt": f"clip-{index:02d}/captions.vtt",
                        "captions_ass": f"clip-{index:02d}/captions.ass",
                        "size_bytes": video_path.stat().st_size,
                        "width": width,
                        "height": height,
                    }
                )

            job.result = {
                "source": info,
                "language": transcript.language,
                "model": transcript.model,
                "transcript_excerpt": transcript.text[:1200],
                "segment_count": len(transcript.segments),
                "word_count": len(transcript.words),
                "clips": rendered,
                "files": {
                    "transcript_json": "transcript.json",
                    "transcript_srt": "transcript.srt",
                    "transcript_vtt": "transcript.vtt",
                },
            }
            self._update(job, "done", 100, status="done")
        except Exception as exc:  # surface a clean message, keep the traceback in logs
            import traceback

            traceback.print_exc()
            job.error = str(exc)[:500]
            self._update(job, "failed", job.progress, status="failed")
