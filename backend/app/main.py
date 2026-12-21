"""ClipForge backend API.

Run: uvicorn app.main:app --host 0.0.0.0 --port 8000
Serves the API and, when the repo frontend is present, the studio itself
at / so a self-hosted instance is same-origin (no CORS/mixed-content pain).
"""
from __future__ import annotations

import shutil
from pathlib import Path

from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .config import (
    ALLOWED_ASPECTS,
    ALLOWED_CAPTION_STYLES,
    ALLOWED_EXTENSIONS,
    ALLOWED_FIT,
    ALLOWED_MODELS,
    Settings,
)
from .jobs import JobManager, JobOptions

settings = Settings()
manager = JobManager(settings)

app = FastAPI(title="ClipForge Backend", version=__version__)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-API-Key"],
)


@app.middleware("http")
async def private_network_access(request: Request, call_next):
    """Let the GitHub Pages (HTTPS) frontend reach a localhost backend."""
    response = await call_next(request)
    if request.headers.get("access-control-request-private-network") == "true":
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


def require_token(x_api_key: str | None) -> None:
    if settings.api_token and x_api_key != settings.api_token:
        raise HTTPException(status_code=401, detail="Missing or wrong X-API-Key.")


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "service": "clipforge-backend",
        "version": __version__,
        "transcriber": settings.transcriber,
        "default_model": settings.default_model,
        "device": settings.device,
        "auth_required": bool(settings.api_token),
        "max_upload_mb": settings.max_upload_mb,
        "max_duration_seconds": settings.max_duration_seconds,
        "ffmpeg": shutil.which("ffmpeg") is not None,
    }


@app.post("/api/jobs", status_code=202)
async def create_job(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    model: str = Form(""),
    clip_length: float = Form(30.0),
    clip_count: int = Form(5),
    aspect: str = Form("9:16"),
    fit: str = Form("fill"),
    caption_style: str = Form("karaoke"),
    hook_text: str = Form(""),
    loudnorm: bool = Form(True),
    x_api_key: str | None = Header(default=None),
) -> JSONResponse:
    require_token(x_api_key)
    filename = Path(file.filename or "upload.mp4").name
    extension = Path(filename).suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=415,
            detail=f"Unsupported file type {extension or '(none)'}. Use MP4, MOV, WebM, MKV, MP3 or WAV.",
        )
    chosen_model = model or settings.default_model
    if chosen_model not in ALLOWED_MODELS:
        raise HTTPException(status_code=422, detail=f"Model must be one of {sorted(ALLOWED_MODELS)}.")
    if aspect not in ALLOWED_ASPECTS:
        raise HTTPException(status_code=422, detail=f"Aspect must be one of {sorted(ALLOWED_ASPECTS)}.")
    if fit not in ALLOWED_FIT:
        raise HTTPException(status_code=422, detail=f"Fit must be one of {sorted(ALLOWED_FIT)}.")
    if caption_style not in ALLOWED_CAPTION_STYLES:
        raise HTTPException(
            status_code=422, detail=f"Caption style must be one of {sorted(ALLOWED_CAPTION_STYLES)}."
        )
    if not (5 <= clip_length <= 180):
        raise HTTPException(status_code=422, detail="clip_length must be 5-180 seconds.")
    if not (1 <= clip_count <= 10):
        raise HTTPException(status_code=422, detail="clip_count must be 1-10.")
    if len(hook_text) > 120:
        raise HTTPException(status_code=422, detail="hook_text is too long (120 chars max).")
    if len(language) > 12:
        raise HTTPException(status_code=422, detail="language code is too long.")

    options = JobOptions(
        language=language or "auto",
        model=chosen_model,
        clip_length=clip_length,
        clip_count=clip_count,
        aspect=aspect,
        fit=fit,
        caption_style=caption_style,
        hook_text=hook_text.strip(),
        loudnorm=loudnorm,
    )
    job = manager.create(filename, options)
    source_path = manager.job_dir(job.id) / f"source{extension}"
    max_bytes = settings.max_upload_mb * 1024 * 1024
    written = 0
    try:
        with source_path.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds the {settings.max_upload_mb} MB upload limit.",
                    )
                out.write(chunk)
    except HTTPException:
        manager.delete(job.id)
        raise
    if written == 0:
        manager.delete(job.id)
        raise HTTPException(status_code=422, detail="Uploaded file is empty.")

    manager.submit(job, source_path)
    return JSONResponse(status_code=202, content=job.to_dict())


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str, x_api_key: str | None = Header(default=None)) -> dict:
    require_token(x_api_key)
    job = manager.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found (it may have expired).")
    return job.to_dict()


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str, x_api_key: str | None = Header(default=None)) -> dict:
    require_token(x_api_key)
    if not manager.delete(job_id):
        raise HTTPException(status_code=404, detail="Job not found.")
    return {"deleted": job_id}


@app.get("/api/jobs/{job_id}/files/{file_path:path}")
def download_file(
    job_id: str,
    file_path: str,
    x_api_key: str | None = Header(default=None),
) -> FileResponse:
    require_token(x_api_key)
    job = manager.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found (it may have expired).")
    output_dir = (manager.job_dir(job_id) / "output").resolve()
    target = (output_dir / file_path).resolve()
    if output_dir not in target.parents and target != output_dir:
        raise HTTPException(status_code=400, detail="Invalid file path.")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(target, filename=target.name)


# Serve the studio frontend same-origin when present (self-hosted mode).
_frontend = settings.frontend_dir
if _frontend and (_frontend / "index.html").exists():
    app.mount("/", StaticFiles(directory=str(_frontend), html=True), name="frontend")
else:
    @app.get("/")
    def root() -> dict:
        return {"service": "clipforge-backend", "health": "/api/health", "docs": "/docs"}
