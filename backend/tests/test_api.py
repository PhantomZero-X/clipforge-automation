import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
os.environ["CLIPFORGE_TRANSCRIBER"] = "fake"
os.environ["CLIPFORGE_DATA_DIR"] = str(BACKEND / "data-test")
os.environ["CLIPFORGE_FRONTEND_DIR"] = str(BACKEND.parent)

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

client = TestClient(app)


@pytest.fixture(scope="module")
def sample_video(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("media") / "sample.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
            "-filter_complex", "[1:a]volume=0.5[a]",
            "-map", "0:v", "-map", "[a]",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest", str(path),
        ],
        check=True,
    )
    return path


def test_health():
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["transcriber"] == "fake"


def test_rejects_bad_extension_and_model():
    response = client.post(
        "/api/jobs",
        files={"file": ("evil.exe", b"MZ", "application/octet-stream")},
    )
    assert response.status_code == 415
    response = client.post(
        "/api/jobs",
        files={"file": ("ok.mp4", b"not really video", "video/mp4")},
        data={"model": "gigantic"},
    )
    assert response.status_code == 422


def test_full_job_with_fake_transcriber(sample_video):
    with sample_video.open("rb") as handle:
        response = client.post(
            "/api/jobs",
            files={"file": ("sample.mp4", handle, "video/mp4")},
            data={
                "clip_length": "6",
                "clip_count": "2",
                "aspect": "9:16",
                "caption_style": "karaoke",
                "hook_text": "Test hook",
            },
        )
    assert response.status_code == 202, response.text
    job_id = response.json()["id"]

    deadline = time.time() + 120
    job = {}
    while time.time() < deadline:
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in {"done", "failed"}:
            break
        time.sleep(0.5)
    assert job["status"] == "done", job
    result = job["result"]
    assert result["model"] == "fake-test-transcriber"
    assert result["word_count"] > 10
    assert 1 <= len(result["clips"]) <= 2
    clip = result["clips"][0]
    assert clip["width"] == 720 and clip["height"] == 1280
    assert clip["size_bytes"] > 10_000

    download = client.get(f"/api/jobs/{job_id}/files/{clip['video']}")
    assert download.status_code == 200
    assert len(download.content) == clip["size_bytes"]

    transcript = client.get(f"/api/jobs/{job_id}/files/transcript.srt")
    assert transcript.status_code == 200
    assert "-->" in transcript.text

    traversal = client.get(f"/api/jobs/{job_id}/files/../../job.json")
    assert traversal.status_code in {400, 404}

    assert client.delete(f"/api/jobs/{job_id}").status_code == 200
    assert client.get(f"/api/jobs/{job_id}").status_code == 404
