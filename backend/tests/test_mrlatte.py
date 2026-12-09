"""Backend smoke + static atlas asset tests for MRLatte.

These are LIVE-SERVER integration tests: they need a backend already running and
REACT_APP_BACKEND_URL pointing at it. Without that there is nothing to talk to,
so the whole module skips — at collection time, before any import-time work.

Reading the variable with os.environ[...] at module scope used to raise KeyError
during collection, which aborted the ENTIRE backend suite (`pytest
backend/tests/` never got as far as running a single test). A missing optional
integration target must skip, not break collection for everyone else.
"""
import os
import json
import pytest

requests = pytest.importorskip("requests")

_BASE_URL = os.environ.get("REACT_APP_BACKEND_URL")
if not _BASE_URL:
    pytest.skip(
        "REACT_APP_BACKEND_URL is not set — these are live-server integration "
        "tests. Start the backend and set REACT_APP_BACKEND_URL=<its base url> "
        "to run them.",
        allow_module_level=True,
    )

BASE_URL = _BASE_URL.rstrip("/")


def _installed_atlases():
    """What the server says it has. The atlas set is user-managed (modules,
    catalog, imports), so a hard-coded file list went stale with every
    migration; the registry's own URLs are what the viewer loads."""
    r = requests.get(f"{BASE_URL}/api/atlases", timeout=15)
    assert r.status_code == 200, r.text
    return r.json()["atlases"]


GZIP = bytes([0x1F, 0x8B])
NIFTI1 = (348).to_bytes(4, "little")
NIFTI2 = (540).to_bytes(4, "little")


def _is_nifti(head):
    """gzip magic, or a raw NIfTI-1 (sizeof_hdr 348) / NIfTI-2 (540) header."""
    return head[:2] == GZIP or head in (NIFTI1, NIFTI2)


# === Backend API smoke ===
class TestApiSmoke:
    def test_api_root_hello_world(self):
        r = requests.get(f"{BASE_URL}/api/", timeout=15)
        assert r.status_code == 200
        assert r.json().get("message") == "Hello World"


# === Static atlas assets, as the registry lists them ===
class TestAtlasStatic:
    def test_template_served(self):
        r = requests.get(f"{BASE_URL}/atlases/mni152/mni152.nii.gz", timeout=30)
        assert r.status_code == 200 and len(r.content) >= 1_000_000
        assert _is_nifti(r.content[:4])

    def test_every_installed_atlas_volume_is_served(self):
        atlases = _installed_atlases()
        assert atlases, "no atlases installed"
        for a in atlases:
            r = requests.get(f"{BASE_URL}{a['url']}", timeout=30)
            assert r.status_code == 200, f"{a['id']}: {r.status_code}"
            assert _is_nifti(r.content[:4]), f"{a['id']}: bad magic {r.content[:4].hex()}"

    def test_every_labelled_atlas_has_canonical_labels(self):
        for a in _installed_atlases():
            if not a.get("hasLabels"):
                continue
            r = requests.get(f"{BASE_URL}{a['labelsUrl']}", timeout=15)
            assert r.status_code == 200, f"{a['id']}: {r.status_code}"
            regions = r.json()["regions"]
            assert regions, f"{a['id']}: no regions"
            assert all(isinstance(x["value"], int) and x["name"] for x in regions), a["id"]
