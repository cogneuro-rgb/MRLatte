"""GET /api/summary/result/{job_id}/{filename:path} must only serve files the
summary job itself produced, never anything outside that job's folder."""
import uuid

from fastapi.testclient import TestClient

from deps import SUMMARY_RESULTS_DIR
from server import app


def _job():
    job_id = str(uuid.uuid4())
    job_dir = SUMMARY_RESULTS_DIR / job_id
    (job_dir / "maps").mkdir(parents=True)
    (job_dir / "maps" / "overlap.png").write_bytes(b"png")
    (job_dir / "status.json").write_text(
        '{"done": true, "files": {"artifacts": [{"rel": "maps/overlap.png"}]}}')
    (job_dir / "lesion.nii.gz").write_bytes(b"patient")
    return job_id


def test_serves_a_job_artifact():
    job_id = _job()
    r = TestClient(app).get(f"/api/summary/result/{job_id}/maps/overlap.png")
    assert r.status_code == 200 and r.content == b"png"


def test_absolute_path_outside_the_job_is_refused(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("outside the job folder")
    job_id = _job()
    r = TestClient(app).get(f"/api/summary/result/{job_id}/{secret.as_posix()}")
    assert r.status_code in (400, 404)
    assert b"outside the job folder" not in r.content


def test_job_bookkeeping_and_upload_are_not_served():
    job_id = _job()
    client = TestClient(app)
    for name in ("status.json", "lesion.nii.gz"):
        assert client.get(f"/api/summary/result/{job_id}/{name}").status_code in (400, 404)
