"""A worker reports an expected, user-meaningful failure (lesion outside MNI
space, no overlap with the connectome) by printing {"error": ...} and exiting
non-zero. The synchronous endpoints must answer 422 with that message, not a
500 carrying whatever was last on stderr."""
import io
import subprocess

import pytest
from fastapi.testclient import TestClient

import routers.lnm as lnm
import routers.tracts as tracts
from server import app

GZ = bytes([0x1F, 0x8B]) + b"x"  # gzip magic, so the upload is saved as .nii.gz
MESSAGE = "Lesion does not appear to be in MNI space."


def _failing_worker(*args, **kwargs):
    return subprocess.CompletedProcess(
        args, 1, stdout=('{"error": "%s"}' % MESSAGE).encode(),
        stderr=b"UserWarning: The behavior of affine_transform has changed")


@pytest.fixture
def worker_says_error(tmp_path, monkeypatch):
    trk = tmp_path / "whole_brain.trk"
    trk.write_bytes(b"x")
    monkeypatch.setattr(tracts, "GLOBAL_TRACT_FILE", trk)
    monkeypatch.setattr(tracts, "dipy_installed", lambda: True)
    monkeypatch.setattr(tracts.subprocess, "run", _failing_worker)
    bundle = tmp_path / "bundle.npz"
    bundle.write_bytes(b"x")
    monkeypatch.setattr(lnm, "LNM_BUNDLE", bundle)
    monkeypatch.setattr(lnm.subprocess, "run", _failing_worker)


@pytest.mark.parametrize("path, files", [
    ("/api/tracts/dissect", {"file": ("lesion.nii.gz", io.BytesIO(b"\x1f\x8bx"), "application/gzip")}),
    ("/api/lnm/compute", {"file": ("lesion.nii.gz", io.BytesIO(GZ), "application/gzip")}),
    ("/api/tracts/dissect/between", {"file_a": ("a.nii.gz", io.BytesIO(b"\x1f\x8bx"), "application/gzip"),
                                     "file_b": ("b.nii.gz", io.BytesIO(b"\x1f\x8bx"), "application/gzip")}),
])
def test_expected_worker_error_is_a_422(worker_says_error, path, files):
    r = TestClient(app).post(path, files=files)
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == MESSAGE
