from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


@dataclass
class Settings:
    data_dir: Path = field(
        default_factory=lambda: Path(os.environ.get("CLIPFORGE_DATA_DIR", "data")).resolve()
    )
    frontend_dir: Path | None = field(
        default_factory=lambda: (
            Path(os.environ["CLIPFORGE_FRONTEND_DIR"]).resolve()
            if os.environ.get("CLIPFORGE_FRONTEND_DIR")
            else Path(__file__).resolve().parents[2]  # repo root when run in-tree
        )
    )
    api_token: str = field(default_factory=lambda: os.environ.get("CLIPFORGE_API_TOKEN", ""))
    cors_origins: list[str] = field(
        default_factory=lambda: [
            origin.strip()
            for origin in os.environ.get("CLIPFORGE_CORS_ORIGINS", "*").split(",")
            if origin.strip()
        ]
    )
    transcriber: str = field(
        default_factory=lambda: os.environ.get("CLIPFORGE_TRANSCRIBER", "faster-whisper")
    )
    default_model: str = field(
        default_factory=lambda: os.environ.get("CLIPFORGE_WHISPER_MODEL", "base")
    )
    device: str = field(default_factory=lambda: os.environ.get("CLIPFORGE_DEVICE", "auto"))
    compute_type: str = field(
        default_factory=lambda: os.environ.get("CLIPFORGE_COMPUTE_TYPE", "default")
    )
    max_upload_mb: int = field(
        default_factory=lambda: _int_env("CLIPFORGE_MAX_UPLOAD_MB", 500)
    )
    max_duration_seconds: int = field(
        default_factory=lambda: _int_env("CLIPFORGE_MAX_DURATION_SECONDS", 7200)
    )
    workers: int = field(default_factory=lambda: max(1, _int_env("CLIPFORGE_WORKERS", 1)))
    job_ttl_hours: int = field(
        default_factory=lambda: _int_env("CLIPFORGE_JOB_TTL_HOURS", 24)
    )

    @property
    def jobs_dir(self) -> Path:
        return self.data_dir / "jobs"


ALLOWED_EXTENSIONS = {
    ".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi",
    ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac",
}
ALLOWED_MODELS = {"tiny", "base", "small", "medium", "large-v3"}
ALLOWED_ASPECTS = {"9:16", "4:5", "1:1", "16:9"}
ALLOWED_FIT = {"fill", "blur", "contain"}
ALLOWED_CAPTION_STYLES = {"karaoke", "block", "none"}
