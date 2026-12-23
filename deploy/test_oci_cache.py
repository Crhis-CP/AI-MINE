"""Layer-cache release route (TASK-0764) with synthetic images: no network, no Docker."""
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import urllib.error
import zipfile

import oci_cache
import release_artifact
import release_capacity

TREE = "b" * 40
SMALL = [*oci_cache.SMALL_FILES, oci_cache.RECORD]
ADMIT = lambda stage, need, manifest, bundle, room: {"need_bytes": need}  # admission() has its own tests
# prepare() on the server, without the live release's tools: admission and release-transfer's room have their own tests.
SERVER = {"admit": ADMIT, "room": lambda slot, active, basis, size: 0}


def sha256(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def module(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), Path(__file__).with_name(name + ".py"))
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


def layer(seed):
    raw = random.Random(seed).randbytes(4096)
    return raw, gzip.compress(raw, mtime=0)


def build(directory, sha, seeds, run=7, importable=True):
    """The three small files and registry.json of one release, and the blobs the registry would serve."""
    directory.mkdir(parents=True)
    layers = [layer(seed) for seed in seeds]
    diff_ids = [sha256(raw) for raw, _ in layers]
    config = json.dumps({"os": "linux", "architecture": "amd64", "rootfs": {"type": "layers", "diff_ids": diff_ids}}).encode()
    manifest = {"schemaVersion": 2, "mediaType": "application/vnd.docker.distribution.manifest.v2+json",
                "config": {"mediaType": "application/vnd.docker.container.image.v1+json", "size": len(config), "digest": sha256(config)},
                "layers": [{"mediaType": "application/vnd.docker.image.rootfs.diff.tar.gzip", "size": len(gz), "digest": sha256(gz)} for _, gz in layers]}
    raw_manifest = json.dumps(manifest).encode()
    workflow = {"repository": oci_cache.REPO, "run_id": str(run), "run_attempt": "1"}
    with tarfile.open(directory / "source.tar.gz", "w:gz") as source:
        name = f"AI-MINE-{sha}/deploy/" + ("oci_cache.py" if importable else "production-release.sh")
        entry = tarfile.TarInfo(name)
        entry.size = 2
        source.addfile(entry, io.BytesIO(b"#\n"))
    log = "sha256:" + "c" * 64
    receipt = {"receipt_version": 1, "command": "make verify", "scope": "full", "exit_status": 0, "failed_stage": None,
               "git": {"sha": sha, "tree": TREE, "tracked_and_untracked_clean_at_start": True, "tracked_and_untracked_clean_at_end": True},
               "stages": [{"name": "compose-smoke", "status": "pass"}], "secret_scan": {"ok": True}, "audit": {"ok": True}, "log_digest": log,
               "local_rehearsal": {"accepted": True, "boundToInput": True, "source": sha, "normalImage": sha256(config)}}
    (directory / "verify-receipt.json").write_text(json.dumps(receipt))
    info = release_artifact.file_info
    (directory / "image.tar.gz").write_bytes(b"the bundle's image for " + sha.encode())  # only the bundle route reads it
    release = {"version": 1, "workflow": workflow,
               "source": {"sha": sha, "tree": TREE, "tar_bytes": 1024, **info(directory / "source.tar.gz")},
               "image": {**info(directory / "image.tar.gz"), "encoding": "gzip-per-member-v1", "id": sha256(config),
                         "os": "linux", "architecture": "amd64", "config_id": sha256(config), "rootfs_layers": diff_ids,
                         "tar_bytes": 9000, "layer_blob_bytes": 8000, "layer_tar_bytes": 9000},
               "receipt": {"log_digest": log, **info(directory / "verify-receipt.json")}}
    (directory / "release-manifest.json").write_text(json.dumps(release))
    record = {"version": 1, "sha": sha, "tree": TREE, "release_manifest_sha256": info(directory / "release-manifest.json")["sha256"],
              "repository": oci_cache.REPOSITORY, "tag": "sha-" + sha, "manifest_digest": sha256(raw_manifest),
              "reference": f"{oci_cache.REPOSITORY}@{sha256(raw_manifest)}", "config_id": sha256(config), "os": "linux", "architecture": "amd64",
              "layers": [{"digest": sha256(gz), "size": len(gz), "diff_id": d} for (_, gz), d in zip(layers, diff_ids)],
              "transfer": {"total_bytes": 1, "new_bytes": 1}, "workflow": workflow}
    (directory / oci_cache.RECORD).write_text(json.dumps(record))
    served = {sha256(raw_manifest): raw_manifest, sha256(config): config, **{sha256(gz): gz for _, gz in layers}}
    return {"manifest_sha256": record["release_manifest_sha256"], "record": record, "served": served, "run": run}


class FakeRegistry:
    def __init__(self, served, corrupt=()):
        self.served, self.corrupt, self.requests = served, list(corrupt), []

    def fetch(self, kind, value, stream):
        self.requests.append((kind, value))
        if value in self.corrupt:
            self.corrupt.remove(value)
            stream.write(b"tampered")
            return
        stream.write(self.served[value])


def github(release, sha, folder, artifact=True, event="push", push_without_record=False, later_page=False, **state):
    """gh api for one release: a successful run of main and its small artifact, zipped like GitHub does. With
    push_without_record, also the push run of the same commit, which published nothing (TASK-0771). With later_page,
    the run and its artifact are listed only on the second page, after 100 others."""
    archive = folder.parent / (folder.name + ".zip")
    with zipfile.ZipFile(archive, "w") as package:
        for name in SMALL:
            package.write(folder / name, name)
    digest = "sha256:" + release_artifact.file_info(archive)["sha256"]
    run = {"head_sha": sha, "head_branch": "main", "event": event, "conclusion": "success", "id": release["run"], "run_attempt": 1,
           "head_repository": {"full_name": oci_cache.REPO}, "html_url": "https://example.invalid/run", "run_started_at": "2026-12-05T10:00:00Z", **state}
    runs = [run]
    if push_without_record:
        runs.append({**run, "event": "push", "id": 900, "run_started_at": "2026-12-05T09:00:00Z"})
    entries = [{"name": f"registry-release-{sha}-attempt-1", "expired": False, "id": 5, "digest": digest}] if artifact else []

    def paged(path, items, filler):
        page = int(path.rsplit("page=", 1)[1])
        if later_page:
            return [filler(n) for n in range(100)] if page == 1 else items if page == 2 else []
        return items if page == 1 else []

    def api(path, output=None):
        if output is not None:
            output.write_bytes(archive.read_bytes())
            return None
        if path.startswith("git/commits/"):
            return {"tree": {"sha": TREE}}
        if path.startswith("actions/workflows/"):
            return {"workflow_runs": paged(path, runs, lambda n: {**run, "head_sha": f"{n:040x}", "id": 1000 + n})}
        mine = entries if path.startswith(f"actions/runs/{release['run']}/") else []
        return {"artifacts": paged(path, mine, lambda n: {"name": f"other-{n}", "expired": False, "id": 2000 + n, "digest": digest})}
    return api


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.cache = self.root / "operator"
        self.first, self.second = "1" * 40, "2" * 40
        self.releases = {self.first: build(self.root / "ci" / self.first, self.first, [1, 2, 3], run=7),
                         self.second: build(self.root / "ci" / self.second, self.second, [1, 2, 4], run=8)}

    def tearDown(self):
        self.temp.cleanup()

    def fetch(self, sha, registry=None, **options):
        release = self.releases[sha]
        registry = registry or FakeRegistry(release["served"])
        api = github(release, sha, self.root / "ci" / sha, **options)
        proof = oci_cache.fetch(sha, self.cache / sha / "registry", self.cache, api=api, registry=registry)
        return proof, registry

    def blobs(self, root):
        return sorted(p.name for p in (root / "blobs" / "sha256").iterdir() if not p.name.startswith("."))


class Operator(Fixture):
    def test_first_fetch_downloads_everything_and_the_next_only_what_is_missing(self):
        proof, registry = self.fetch(self.first)
        self.assertEqual((proof["downloaded_blobs"], proof["cached_blobs"]), (5, 0))
        self.assertEqual(proof["downloaded_bytes"], proof["artifact_bytes"] + proof["blob_bytes"])  # the small artifact counts too
        self.assertTrue(all(kind == "blobs" or value == self.releases[self.first]["record"]["manifest_digest"] for kind, value in registry.requests))
        proof, registry = self.fetch(self.second)
        self.assertEqual((proof["downloaded_blobs"], proof["cached_blobs"]), (3, 2))  # manifest, config, the new layer
        self.assertEqual(len(registry.requests), 3)
        self.assertEqual(sorted(p.name for p in (self.cache / self.second / "registry").iterdir()), sorted(SMALL))
        again, registry = self.fetch(self.second)
        self.assertEqual((again["downloaded_bytes"], registry.requests), (again["artifact_bytes"], []))

    def test_a_release_published_by_hand_is_found_beside_the_push_run_that_published_nothing(self):
        proof, _ = self.fetch(self.first, event="workflow_dispatch", push_without_record=True)
        self.assertEqual(proof["downloaded_blobs"], 5)
        with self.assertRaisesRegex(oci_cache.Skip, "publish it first"):
            self.fetch(self.second, artifact=False)
        release = self.releases[self.second]
        api = github(release, self.second, self.root / "ci" / self.second, event="pull_request")
        with self.assertRaisesRegex(ValueError, "No full main verification"):
            oci_cache.fetch(self.second, self.cache / self.second / "registry", self.cache, api=api, registry=FakeRegistry(release["served"]))

    def test_a_pushed_image_is_found_however_the_jobs_after_the_push_ended(self):
        """The automatic release failed, still runs, or its last job was run again (TASK-1051)."""
        for state in ({"conclusion": "failure"}, {"conclusion": None}, {"conclusion": "failure", "run_attempt": 3}):
            with self.subTest(state=state):
                proof, _ = self.fetch(self.first, event="workflow_dispatch", push_without_record=True, **state)
                self.assertEqual((proof["run_id"], proof["run_attempt"]), ("7", "1"))
        with self.assertRaisesRegex(oci_cache.Skip, "publish it first"):
            self.fetch(self.second, artifact=False, conclusion="failure")

    def test_a_run_and_artifact_listed_only_on_a_later_page_are_found(self):
        proof, _ = self.fetch(self.first, later_page=True)
        self.assertEqual(proof["downloaded_blobs"], 5)

    def test_a_list_longer_than_the_pages_read_is_refused(self):
        def lister(total):
            return lambda path, output=None: {"artifacts": [{}] * max(0, min(100, total - 100 * (int(path.rsplit("=", 1)[1]) - 1)))}
        self.assertEqual(len(oci_cache.listed(lister(300), "actions/runs/1/artifacts", "artifacts", pages=3)), 300)
        with self.assertRaisesRegex(ValueError, "More than 300 artifacts"):
            oci_cache.listed(lister(301), "actions/runs/1/artifacts", "artifacts", pages=3)

    def test_the_proof_names_the_run_and_an_earlier_download_from_another_run_is_replaced(self):
        proof, _ = self.fetch(self.first)
        self.assertEqual((proof["run_id"], proof["run_attempt"]), ("7", "1"))
        out = self.cache / self.first / "registry"
        (out / oci_cache.RECORD).write_text("{}")  # what another run (or a cut-off copy) left
        (self.cache / self.first / "registry.replaced-1").mkdir()  # an earlier replacement cut short
        self.fetch(self.first)
        self.assertEqual(json.loads((out / oci_cache.RECORD).read_text()), self.releases[self.first]["record"])
        self.assertEqual(sorted(p.name for p in (self.cache / self.first).iterdir()), ["registry"])

    def test_a_bad_layer_is_fetched_once_more_then_the_bundle_takes_over(self):
        bad = self.releases[self.first]["record"]["layers"][1]["digest"]
        proof, registry = self.fetch(self.first, FakeRegistry(self.releases[self.first]["served"], corrupt=[bad]))
        self.assertEqual(registry.requests.count(("blobs", bad)), 2)
        self.assertEqual(proof["downloaded_blobs"], 5)
        self.cache = self.root / "other"
        with self.assertRaisesRegex(oci_cache.Skip, "do not match"):
            self.fetch(self.first, FakeRegistry(self.releases[self.first]["served"], corrupt=[bad, bad]))
        self.assertNotIn(bad[7:], self.blobs(self.cache))
        self.assertEqual([p.name for p in (self.cache / "blobs" / "sha256").iterdir() if p.name.startswith(".download")], [])
        self.assertFalse((self.cache / self.first / "registry").exists())

    def test_a_registry_manifest_or_config_other_than_the_verified_image_is_refused(self):
        release = self.releases[self.first]
        record = release["record"]
        served = dict(release["served"])
        served[record["manifest_digest"]] = served[record["manifest_digest"]].replace(b'"schemaVersion": 2', b'"schemaVersion": 2 ')
        with self.assertRaisesRegex(oci_cache.Skip, "do not match"):
            self.fetch(self.first, FakeRegistry(served))
        served = dict(release["served"])
        served[record["config_id"]] = b'{"other": true}'
        with self.assertRaisesRegex(oci_cache.Skip, "do not match"):
            self.fetch(self.first, FakeRegistry(served))

    def test_no_record_or_an_old_candidate_skips_to_the_bundle(self):
        with self.assertRaisesRegex(oci_cache.Skip, "no registry record"):
            self.fetch(self.first, artifact=False)
        old = build(self.root / "ci-old" / self.first, self.first, [1], run=7, importable=False)
        self.releases[self.first] = old
        api = github(old, self.first, self.root / "ci-old" / self.first)
        with self.assertRaisesRegex(oci_cache.Skip, "predates"):
            oci_cache.fetch(self.first, self.cache / self.first / "registry", self.cache, api=api, registry=FakeRegistry(old["served"]))

    def test_a_record_from_another_run_or_commit_is_refused(self):
        release = self.releases[self.first]
        path = self.root / "ci" / self.first / oci_cache.RECORD
        for change in ({"workflow": {**release["record"]["workflow"], "run_id": "9"}}, {"sha": self.second},
                       {"reference": f"{oci_cache.REPOSITORY}:latest"}, {"layers": release["record"]["layers"][:2]}):
            with self.subTest(change=change):
                path.write_text(json.dumps({**release["record"], **change}))
                with self.assertRaises(ValueError):
                    self.fetch(self.first)

    def test_redirects_to_blob_storage_never_carry_the_token(self):
        seen = []

        class Opener:
            def open(self, request, timeout):
                seen.append((request.full_url, request.get_header("Authorization")))
                if "token" in request.full_url:
                    return io.BytesIO(b'{"token": "anonymous"}')
                if "registry.example" in request.full_url:
                    raise urllib.error.HTTPError(request.full_url, 307, "redirect", {"Location": "https://storage.example/blob?sig=1"}, None)
                return io.BytesIO(b"bytes")
        registry = oci_cache.Registry(base="https://registry.example", opener=Opener())
        output = io.BytesIO()
        registry.fetch("blobs", "sha256:" + "a" * 64, output)
        self.assertEqual(output.getvalue(), b"bytes")
        self.assertEqual(seen[1][1], "Bearer anonymous")
        self.assertEqual(seen[2], ("https://storage.example/blob?sig=1", None))
        with self.assertRaisesRegex(ValueError, "by digest"):
            registry.fetch("manifests", "latest", output)


class Server(Fixture):
    def setUp(self):
        super().setUp()
        self.stage = self.root / "stage"
        self.stage.mkdir()
        self.proof, _ = self.fetch(self.first)

    def receive(self, sha=None):
        """What rsync leaves on the server: the small files in the slot, the blobs in the cache."""
        sha = sha or self.first
        files = self.stage / f"channel-{sha}" / "files"
        for name in SMALL:
            (files / name).write_bytes((self.cache / sha / "registry" / name).read_bytes())
        for item in self.proof["blobs"]:
            target = oci_cache.blob(self.stage / "blobs", item["digest"])
            if not target.exists():
                target.write_bytes(oci_cache.blob(self.cache / "blobs", item["digest"]).read_bytes())

    def test_prepare_drops_damaged_blobs_and_counts_what_is_missing(self):
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            plan = oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12, **SERVER)
            self.assertEqual(plan["missing_blobs"], 5)
            self.receive()
            damaged = oci_cache.blob(self.stage / "blobs", self.proof["blobs"][2]["digest"])
            damaged.write_bytes(b"short")
            plan = oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12, **SERVER)
            self.assertEqual((plan["missing_blobs"], plan["damaged_removed"], plan["missing_bytes"]), (1, 1, self.proof["blobs"][2]["size"]))
            self.assertFalse(damaged.exists())
            with self.assertRaisesRegex(ValueError, "changed since preparation"):
                oci_cache.prepare(self.stage, self.first, self.proof, "f" * 12, **SERVER)
            with self.assertRaisesRegex(ValueError, "already active"):
                oci_cache.prepare(self.stage, self.first, self.proof, self.first[:12], **SERVER)
        self.receive()
        seen = []
        oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12, **{**SERVER, "admit": lambda stage, need, manifest, bundle, room: seen.append((need, manifest))})
        self.assertEqual(seen, [(self.proof["small_bytes"], self.proof["release_manifest"])])  # every blob already there

    def test_layers_are_not_sent_when_the_bundle_after_them_would_fail_the_formal_preflight(self):
        gib = 1024 ** 3
        manifest = {**self.proof["release_manifest"], "source": {**self.proof["release_manifest"]["source"], "tar_bytes": 80_000_000},
                    "image": {**self.proof["release_manifest"]["image"], "bytes": 208_000_000, "tar_bytes": 600_000_000,
                              "layer_blob_bytes": 195_000_000, "layer_tar_bytes": 600_000_000}}
        sample = {"dump_bytes": 1_500_000_000, "program_named_bytes": 400_000_000, "persistent_bytes": 10_000_000}
        need, bundle = 195_000_000, 208_000_000
        # A failed import leaves its unpacked source and the image as release_capacity.evaluate counts an import.
        source_left, image_left = 80_000_000, max(600_000_000, 195_000_000 + 600_000_000)
        self.assertEqual(oci_cache.leftovers(manifest), {"source_bytes": source_left, "image_bytes": image_left})
        left = source_left + image_left

        def sample_fs(device, available):
            return {"path": "/", "device": device, "total_bytes": 40 * gib, "free_bytes": available, "available_bytes": available,
                    "inodes_total": 100_000, "inodes_available": 90_000}

        def formal(available):  # what production-release.sh's preflight would say with this much left on its root device
            observed = {"root": sample_fs("1", available), "backup": sample_fs("1", available), "memory_available_bytes": 2 * gib}
            return all(release_capacity.evaluate(manifest, {**sample, "persistent_bytes": 50_000_000}, observed, phase)["passed"]
                       for phase in ("before_import", "before_backup"))

        def admit(root, stage=None, persistent=50_000_000, room=0):
            # The backup directory shares the root device; the staging directory has its own when `stage` is given.
            observe = lambda path: sample_fs("2", stage) if stage is not None and path == self.stage else sample_fs("1", root)
            return oci_cache.admission(self.stage, need, manifest, bundle, room, persistent=lambda: persistent, observe=observe,
                                       memory=lambda: 2 * gib, backup=lambda path: sample)
        low, required = 0, 40 * gib  # the least available that passes, exactly
        while required - low > 1:
            middle = (low + required) // 2
            low, required = (low, middle) if formal(middle) else (middle, required)
        # One device: the layers, the leftovers and the bundle all come out of it. The bundle alone would pass.
        worst = need + left + bundle
        self.assertTrue(formal(required + worst - 1 - bundle))
        with self.assertRaisesRegex(oci_cache.Skip, "formal preflight"):
            admit(required + worst - 1)
        passed = admit(required + worst)
        self.assertEqual(passed["formal_preflight_after_fallback"], {"before_import": True, "before_backup": True})
        self.assertTrue(passed["same_device"])
        # Two devices: the loaded image is the root device's; the layers, the unpacked source and the bundle the
        # staging device's.
        with self.assertRaisesRegex(oci_cache.Skip, "formal preflight"):
            admit(required + image_left - 1, stage=20 * gib)
        split = admit(required + image_left, stage=20 * gib)
        self.assertFalse(split["same_device"])
        # Only the staging device narrow: release-transfer.py's room must still hold after the layers and the failed
        # attempt's source, though the bundle alone would fit.
        with self.assertRaisesRegex(oci_cache.Skip, '"bundle_fallback_fits": false'):
            admit(22 * gib, stage=10 ** 9 + need + source_left - 1, room=10 ** 9)
        self.assertTrue(admit(22 * gib, stage=10 ** 9 + need + source_left, room=10 ** 9)["bundle_fallback_fits"])
        with self.assertRaisesRegex(oci_cache.Skip, '"bundle_fallback_fits": false'):
            admit(20 * gib, stage=need + 1000, room=1001)  # the staging device is the one release-transfer.py checks
        # release-transfer.py prepare's own requirement (with the basis it chooses), before the bundle arrives: on one
        # device the layers and the leftovers are already there.
        big = required + worst + 1_000_000
        self.assertTrue(admit(big, room=big - need - left)["bundle_fallback_fits"])
        with self.assertRaisesRegex(oci_cache.Skip, '"bundle_fallback_fits": false'):
            admit(big, room=big - need - left + 1)
        # The persistent files are measured the way production-release.sh measures them, and the larger value counts.
        with self.assertRaisesRegex(oci_cache.Skip, '"persistent_bytes": 9000000000'):
            admit(14 * gib, persistent=9_000_000_000)
        def no_sample(root):
            raise ValueError("No completed release backup size sample")
        with self.assertRaisesRegex(ValueError, "No completed"):
            oci_cache.admission(self.stage, 1, manifest, 1, 0, persistent=lambda: 0, observe=lambda path: sample_fs("1", 1),
                                memory=lambda: 2 * gib, backup=no_sample)

    def test_the_bundle_room_is_release_transfers_own_with_the_basis_it_chooses(self):
        transfer = module("release-transfer")
        stage = self.root / "transfer-stage"
        active = self.root / "ci" / self.first  # a verified bundle of the running release, given explicitly
        manifest = json.loads((active / "release-manifest.json").read_text())
        slot = stage / ("channel-" + self.second)
        with patch.object(transfer, "STAGE", stage):
            self.assertEqual(transfer.room(slot, "f" * 12, None, 1000)[0], transfer.DISK_FLOOR + 2000)  # no bundle: no basis
            self.assertEqual(transfer.room(slot, self.first[:12], active, 1000)[0],
                             transfer.DISK_FLOOR + 2000 + manifest["image"]["tar_bytes"])
        with patch.object(oci_cache, "tool", return_value=transfer), patch.object(transfer, "STAGE", stage):
            self.assertEqual(oci_cache.bundle_room(slot, self.first[:12], active, 1000), transfer.DISK_FLOOR + 2000 + 9000)

    def test_the_bundle_size_is_the_one_release_one_sends_and_release_transfer_checks(self):
        seen = []
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12,
                              admit=lambda stage, need, manifest, bundle, room: seen.append((bundle, room)),
                              room=lambda slot, active, basis, size: ("room for", size))
        bundle = self.proof["release_manifest"]["image"]["bytes"] + self.proof["small_bytes"]
        self.assertEqual(seen, [(bundle, ("room for", bundle))])

    def test_the_persistent_measurement_is_the_one_production_release_makes(self):
        script = Path(__file__).with_name("production-release.sh").read_text()
        self.assertIn("docker exec amp-worker-1 node --input-type=module -e '" + oci_cache.PERSISTENT_SCRIPT + "'", script)

    def test_verify_requires_every_blob_intact_and_the_same_running_release(self):
        release = self.releases[self.first]
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12, **SERVER)
            self.receive()
            with self.assertRaisesRegex(ValueError, "changed during transfer"):
                oci_cache.verify(self.stage, self.first, TREE, release["manifest_sha256"], "f" * 12)
            oci_cache.verify(self.stage, self.first, TREE, release["manifest_sha256"], "a" * 12)
            damaged = oci_cache.blob(self.stage / "blobs", release["record"]["layers"][0]["digest"])
            damaged.write_bytes(damaged.read_bytes()[:-1] + b"x")
            with self.assertRaisesRegex(ValueError, "missing or damaged"):
                oci_cache.verify(self.stage, self.first, TREE, release["manifest_sha256"], "a" * 12)
            self.assertFalse(damaged.exists())
            files = self.stage / f"channel-{self.first}" / "files"
            (files / "verify-receipt.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "Artifact bytes changed"):
                oci_cache.verify(self.stage, self.first, TREE, release["manifest_sha256"], "a" * 12)

    def test_archive_is_dockers_save_format_and_notices_a_blob_changed_after_the_check(self):
        release = self.releases[self.first]
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12, **SERVER)
        self.receive()
        files = self.stage / f"channel-{self.first}" / "files"
        out = io.BytesIO()
        oci_cache.archive(files, self.stage / "blobs", self.first, TREE, release["manifest_sha256"], out)
        with tarfile.open(fileobj=io.BytesIO(out.getvalue())) as tar:
            names = tar.getnames()
            index = json.load(tar.extractfile("index.json"))
            saved = json.load(tar.extractfile("manifest.json"))
            blobs = {name: tar.extractfile(name).read() for name in names if name.startswith("blobs/sha256/") and tar.getmember(name).isfile()}
        record = release["record"]
        self.assertEqual(index["manifests"], [{"mediaType": "application/vnd.docker.distribution.manifest.v2+json",
                                               "digest": record["manifest_digest"], "size": len(release["served"][record["manifest_digest"]])}])
        self.assertEqual(saved, [{"Config": "blobs/sha256/" + record["config_id"][7:], "RepoTags": None,
                                  "Layers": ["blobs/sha256/" + layer["digest"][7:] for layer in record["layers"]]}])
        self.assertEqual({"sha256:" + name[13:]: data for name, data in blobs.items()}, release["served"])
        self.assertIn("oci-layout", names)
        changed = oci_cache.blob(self.stage / "blobs", record["layers"][2]["digest"])
        original = oci_cache.check

        def check_then_swap(*args, **kwargs):
            result = original(*args, **kwargs)
            changed.write_bytes(bytes(len(changed.read_bytes())))
            return result
        with patch.object(oci_cache, "check", side_effect=check_then_swap), self.assertRaisesRegex(ValueError, "changed after the check"):
            oci_cache.archive(files, self.stage / "blobs", self.first, TREE, release["manifest_sha256"], io.BytesIO())

    def test_a_loaded_image_named_by_the_registry_manifest_is_accepted(self):
        release = self.releases[self.first]
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12, **SERVER)
        self.receive()
        files = self.stage / f"channel-{self.first}" / "files"
        record = release["record"]
        config = release["served"][record["config_id"]]
        loaded = {"Id": record["manifest_digest"], "Os": "linux", "Architecture": "amd64", "RootFS": {"Layers": json.loads(config)["rootfs"]["diff_ids"]}}

        def inspect(identity):
            if identity != record["manifest_digest"]:
                raise subprocess.CalledProcessError(1, "docker")
            return loaded
        with patch.object(release_artifact, "image_info", side_effect=inspect), patch.object(release_artifact, "exported_config", return_value=config):
            self.assertEqual(release_artifact.loaded_image(files, release["manifest_sha256"]), record["manifest_digest"])
        (files / oci_cache.RECORD).write_text(json.dumps({**record, "release_manifest_sha256": "0" * 64}))
        with patch.object(release_artifact, "image_info", side_effect=inspect), self.assertRaisesRegex(ValueError, "not for this release"):
            release_artifact.loaded_image(files, release["manifest_sha256"])


class Fallback(Fixture):
    def test_after_75_the_same_release_takes_the_bundle_and_all_four_files_arrive(self):
        rsync = "/opt/homebrew/bin/rsync" if Path("/opt/homebrew/bin/rsync").exists() else "rsync"
        transfer = module("release-transfer")
        release = self.releases[self.first]
        proof, _ = self.fetch(self.first)
        stage = self.root / "stage"
        stage.mkdir()
        (self.root / ".ops").mkdir()
        (self.root / ".ops" / "release.lock").touch()
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            oci_cache.prepare(stage, self.first, proof, "a" * 12, **SERVER)
        slot = stage / f"channel-{self.first}"
        for name in SMALL:  # the layer route got this far, then the server answered 75
            (slot / "files" / name).write_bytes((self.cache / self.first / "registry" / name).read_bytes())
        # fetch-release.py writes the bundle beside, never into, the layer route's folder.
        bundle = self.cache / self.first / "files"
        bundle.mkdir()
        for name in ["image.tar.gz", *oci_cache.SMALL_FILES]:
            (bundle / name).write_bytes((self.root / "ci" / self.first / name).read_bytes())
        self.assertEqual(sorted(p.name for p in (self.cache / self.first / "registry").iterdir()), sorted(SMALL))
        args = ["transfer", self.first, TREE, release["manifest_sha256"], "1024"]
        with patch.object(transfer, "ROOT", self.root), patch.object(transfer, "STAGE", stage), patch.object(transfer, "DISK_FLOOR", 0), \
                patch.object(transfer, "active_release", return_value="a" * 12):
            with patch.object(sys, "argv", [args[0], "prepare", *args[1:]]):
                transfer.main()  # no bundle of the running release here: no basis, whole transfer
            subprocess.run([rsync, "--checksum", "--no-whole-file", "--copy-dest=" + str(slot / "basis"), "--partial-dir=.rsync-partial",
                            *[str(bundle / name) for name in ["image.tar.gz", *oci_cache.SMALL_FILES]], str(slot / "files") + "/"],
                           check=True, capture_output=True)
            with patch.object(sys, "argv", [args[0], "verify", *args[1:]]):
                transfer.main()
        self.assertEqual(sorted(p.name for p in (slot / "files").iterdir()), sorted([*SMALL, "image.tar.gz"]))
        release_artifact.verify_bundle(slot / "files", self.first, TREE, release["manifest_sha256"])

    def test_only_layer_import_failures_let_the_same_release_run_again(self):
        source = Path(__file__).with_name("release-one.sh").read_text()
        block = source[source.index("# Only a failed import from the layer cache"):source.index("printf '%s  %s\\n' \"$source\"")]
        ops = self.root / "ops"
        ops.mkdir()
        script = "set -eu; sha=" + self.first + "\n" + block.replace("/opt/aimine/.ops/", str(ops) + "/") + "echo through"
        run = lambda: subprocess.run(["bash", "-c", script], capture_output=True, text=True)
        self.assertEqual(run().stdout.strip(), "through")
        (ops / f"release-{self.first[:12]}-1.json").write_text(json.dumps({"phase": "layer_import_failed"}))
        self.assertEqual(run().stdout.strip(), "through")
        (ops / f"release-{self.first[:12]}-2.json").write_text(json.dumps({"phase": "failed_before_switch"}))
        result = run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("inspect it", result.stderr)

    def test_the_layer_import_comes_after_the_predecessor_is_observed_and_protected(self):
        script = Path(__file__).with_name("production-release.sh").read_text()
        order = [script.index(marker) for marker in ("trap on_exit EXIT", "phase observe_previous", "observe_current",
                                                      'previous-image.txt"', "phase import_verified_image", '/oci_cache.py" archive')]
        self.assertEqual(order, sorted(order))
        self.assertLess(script.index('/oci_cache.py" check'), script.index("trap on_exit EXIT"))
        self.assertIn("elif [[ $RELEASE_PHASE != layer_import_failed ]]; then phase failed_before_switch", script)


class Rsync(Fixture):
    def test_names_the_server_has_are_not_sent_and_an_interrupted_layer_resumes(self):
        rsync = "/opt/homebrew/bin/rsync" if Path("/opt/homebrew/bin/rsync").exists() else "rsync"
        proof, _ = self.fetch(self.first)
        source, target = self.cache / "blobs" / "sha256", self.root / "server" / "blobs" / "sha256"
        target.mkdir(parents=True)
        names = [item["digest"][7:] for item in proof["blobs"]]
        held, interrupted = names[2], names[3]
        (target / held).write_bytes((source / held).read_bytes())
        partial = target / ".rsync-partial"
        partial.mkdir()
        (partial / interrupted).write_bytes((source / interrupted).read_bytes()[:1000])
        # The same options as release-one.sh, without the remote shell and lock.
        args = [rsync, "--ignore-existing", "--partial-dir=.rsync-partial", "--timeout=120", "--stats", "--files-from=-", "--",
                str(source) + "/", str(target) + "/"]
        stats = subprocess.run(args, input="\n".join(names) + "\n", capture_output=True, text=True, check=True,
                               env={**os.environ, "LC_ALL": "C"}).stdout
        transferred = next(line for line in stats.splitlines() if line.startswith("Number of regular files transferred:"))
        self.assertEqual(int(transferred.split(":")[1].replace(",", "")), len(names) - 1)
        self.assertTrue(all(oci_cache.intact(target / item["digest"][7:], item["digest"], item["size"]) for item in proof["blobs"]))
        again = subprocess.run(args, input="\n".join(names) + "\n", capture_output=True, text=True, check=True,
                               env={**os.environ, "LC_ALL": "C"}).stdout
        self.assertIn("Number of regular files transferred: 0", again)


class Pruning(Fixture):
    def test_only_layers_no_remaining_release_names_are_removed(self):
        cache = module("release-cache")
        self.fetch(self.first)
        self.fetch(self.second)
        stray = self.cache / "blobs" / "sha256" / ("f" * 64)
        stray.write_bytes(b"left by an abandoned download")
        partial = self.cache / "blobs" / "sha256" / ".rsync-partial"
        partial.mkdir()
        before = set(self.blobs(self.cache))
        keep = {self.first[:12], self.second[:12]}
        # Both releases are still here (one live, one in progress or a rollback): only the stray blob goes.
        self.assertEqual(cache.prune_layers(self.cache, True, keep), 1)
        self.assertEqual(set(self.blobs(self.cache)), before - {"f" * 64})
        self.assertTrue(partial.is_dir())
        # The first release left the rollback window: its own layer and metadata go, the shared ones stay.
        (self.cache / self.first / "channel-release.json").write_text(json.dumps({"sha": self.first, "image": "sha256:" + "9" * 64}))
        (self.cache / self.first / "layers.json").write_text("{}")
        cache.remove_bundle(self.cache / self.first, self.first, True)
        self.assertFalse((self.cache / self.first).exists())
        first, second = (set(r["served"]) for r in self.releases.values())
        self.assertEqual(cache.prune_layers(self.cache, True, keep), len(first - second))
        self.assertEqual({"sha256:" + name for name in self.blobs(self.cache)}, second)
        (self.cache / self.second / "registry" / oci_cache.RECORD).write_text("not json")
        self.assertEqual(cache.prune_layers(self.cache, True, keep), 0)
        self.assertEqual({"sha256:" + name for name in self.blobs(self.cache)}, second)

    def test_an_abandoned_candidate_stops_pinning_layers_after_the_grace_period(self):
        cache = module("release-cache")
        self.fetch(self.first)
        self.fetch(self.second)  # a candidate that failed and was never retried
        first, second = (set(r["served"]) for r in self.releases.values())
        only_second = {d.removeprefix("sha256:") for d in second - first}
        day = cache.IN_FLIGHT_SECONDS
        old = os.stat(self.cache / self.second).st_mtime - 2 * day
        for path in [self.cache / self.second, *(self.cache / self.second).rglob("*")]:
            os.utime(path, (old, old), follow_symlinks=False)
        now = old + 2 * day
        # Recent enough to be in transfer or awaiting recovery: pinned.
        self.assertEqual(cache.prune_layers(self.cache, True, {self.first[:12]}, now=old + day / 2), 0)
        # The candidate of this run, or a protected release, stays pinned at any age.
        self.assertEqual(cache.prune_layers(self.cache, True, {self.first[:12], self.second[:12]}, now=now), 0)
        # Abandoned past the grace period: its own layers go, the shared ones and its folder stay.
        self.assertEqual(cache.prune_layers(self.cache, True, {self.first[:12]}, now=now), len(only_second))
        self.assertEqual({"sha256:" + name for name in self.blobs(self.cache)}, first)
        self.assertTrue((self.cache / self.second / "registry" / oci_cache.RECORD).is_file())
        # A later candidate fetches the missing layers again.
        proof, _ = self.fetch(self.second)
        self.assertEqual(proof["downloaded_blobs"], len(only_second))

    def abandon_second(self, cache):
        """The second release failed more than a day ago and was never retried; the first is protected."""
        old = os.stat(self.cache / self.second).st_mtime - 2 * cache.IN_FLIGHT_SECONDS
        for path in [self.cache / self.second, *(self.cache / self.second).rglob("*")]:
            os.utime(path, (old, old), follow_symlinks=False)
        first, second = (set(r["served"]) for r in self.releases.values())
        return {d.removeprefix("sha256:") for d in second - first}

    def test_an_unproved_rollback_window_keeps_every_layer(self):
        cache = module("release-cache")
        self.fetch(self.first)
        self.fetch(self.second)
        only_second = self.abandon_second(cache)
        before = set(self.blobs(self.cache))
        # Only the live release proved, no rollback (TASK-0792 keeps the live release and one rollback).
        alone = {self.first[:12]: "sha256:" + "1" * 64}
        self.assertEqual(cache.prune(self.cache, True, alone, self.first), 0)
        self.assertEqual(cache.prune(self.cache, True, {}, self.first), 0)
        self.assertEqual(set(self.blobs(self.cache)), before)
        # Both command-line forms: the operator's (history on stdin) and the server's (history proved from --ops).
        (self.cache / "blobs" / ".lock").touch()
        subprocess.run([sys.executable, "-B", str(Path(__file__).with_name("release-cache.py")), str(self.cache), self.first],
                       input=json.dumps(alone), text=True, check=True, capture_output=True)
        self.assertEqual(set(self.blobs(self.cache)), before)
        server = self.root / "server"
        (server / "blobs" / "sha256").mkdir(parents=True)
        (server / ("channel-" + self.second) / "files").mkdir(parents=True)
        (server / ("channel-" + self.second) / "files" / oci_cache.RECORD).write_bytes(
            (self.cache / self.second / "registry" / oci_cache.RECORD).read_bytes())
        for name in only_second:
            (server / "blobs" / "sha256" / name).write_bytes(b"x")
        old = os.stat(self.cache / self.second).st_mtime
        for path in [server / ("channel-" + self.second), *(server / ("channel-" + self.second)).rglob("*")]:
            os.utime(path, (old, old), follow_symlinks=False)
        (self.root / "ops").mkdir()
        subprocess.run([sys.executable, "-B", str(Path(__file__).with_name("release-cache.py")), str(server), self.first, "--ops", str(self.root / "ops")],
                       text=True, check=True, capture_output=True)
        self.assertEqual(set(self.blobs(server)), only_second)
        # Once the live release and its rollback are proved, the abandoned candidate's own layers go.
        two = {**alone, "c" * 12: "sha256:" + "2" * 64}
        self.assertEqual(cache.prune(self.cache, True, two, self.first), len(only_second))

    def test_every_attempt_lets_abandoned_candidates_go_even_while_releases_fail(self):
        cache = module("release-cache")
        stage = self.root / "stage"
        (stage / "blobs" / "sha256").mkdir(parents=True)
        abandoned = stage / ("channel-" + self.second) / "files"
        abandoned.mkdir(parents=True)
        (abandoned / oci_cache.RECORD).write_bytes((self.root / "ci" / self.second / oci_cache.RECORD).read_bytes())
        only_second = {d.removeprefix("sha256:") for d in set(self.releases[self.second]["served"]) - set(self.releases[self.first]["served"])}
        for name in only_second:
            (stage / "blobs" / "sha256" / name).write_bytes(b"x")
        old = os.stat(abandoned).st_mtime - 2 * cache.IN_FLIGHT_SECONDS
        for path in [abandoned.parent, *abandoned.parent.rglob("*")]:
            os.utime(path, (old, old), follow_symlinks=False)
        history = {"a" * 12: "sha256:" + "1" * 64, "b" * 12: "sha256:" + "2" * 64, "c" * 12: "sha256:" + "3" * 64}
        asked = []
        cache.protected_history = lambda ops, sha: asked.append((ops, sha)) or history
        with patch.object(oci_cache, "tool", return_value=cache):
            self.assertEqual(oci_cache.protect_and_prune(stage, self.first, "a" * 12), (history, len(only_second)))
        self.assertEqual(asked, [(oci_cache.ROOT / ".ops", "a" * 12)])  # from the live release back
        self.assertEqual(self.blobs(stage), [])

    def test_old_half_written_blobs_go_and_recent_ones_stay_for_resuming(self):
        cache = module("release-cache")
        self.fetch(self.first)
        now = os.stat(self.cache / self.first).st_mtime
        day = cache.IN_FLIGHT_SECONDS
        three = {self.first[:12]: "sha256:" + "1" * 64, "c" * 12: "sha256:" + "2" * 64, "d" * 12: "sha256:" + "3" * 64}
        sha256 = self.cache / "blobs" / "sha256"
        old_download, new_download = sha256 / ".download-old", sha256 / ".download-new"
        server = self.root / "server" / "blobs" / "sha256" / ".rsync-partial"
        server.mkdir(parents=True)
        old_partial, new_partial = server / ("e" * 64), server / ("f" * 64)
        for path in (old_download, new_download, old_partial, new_partial):
            path.write_bytes(b"half")
        for path in (old_download, old_partial):
            os.utime(path, (now - 2 * day, now - 2 * day))
        before = self.blobs(self.cache)
        self.assertEqual(cache.prune_layers(self.cache, True, set(three), now=now), 1)
        self.assertEqual(cache.prune_layers(self.root / "server", False, set(three), now=now), 1)
        self.assertEqual((old_download.exists(), new_download.exists(), old_partial.exists(), new_partial.exists()), (False, True, False, True))
        self.assertEqual(self.blobs(self.cache), before)

    def test_server_folders_of_either_route_are_removed_only_when_complete(self):
        cache = module("release-cache")
        sha = self.first
        folder = self.root / f"channel-{sha}"
        (folder / "files").mkdir(parents=True)
        for name in SMALL:
            (folder / "files" / name).write_bytes((self.root / "ci" / sha / name).read_bytes())
        (folder / "previous").write_text("a" * 12)
        cache.remove_bundle(folder, sha, False)
        self.assertTrue(folder.exists())  # not completed: no channel-release.json
        (folder / "channel-release.json").write_text("{}")
        (folder / "files" / "unexpected").touch()
        cache.remove_bundle(folder, sha, False)
        self.assertTrue(folder.exists())
        (folder / "files" / "unexpected").unlink()
        (folder / "basis").mkdir()  # a bundle fallback for the same release leaves an empty basis and the image
        (folder / "files" / "image.tar.gz").touch()
        cache.remove_bundle(folder, sha, False)
        self.assertFalse(folder.exists())


class Report(Fixture):
    """release-one.sh from start to finish with ssh, scp, rsync, curl and the Python tools replaced by stubs."""

    SSH = r"""#!/usr/bin/env bash
{ true >&9; } 2>/dev/null && echo "$0" >> "$STATE/fd9-leaked" || true
while [[ $1 != -- ]]; do shift; done
command=$3
echo "$command" >> "$STATE/ssh.log"
case $command in
  *mktemp*) echo /opt/aimine-release-stage/channel-tools.abc123 ;;
  "bash -s"*) cat > /dev/null
    if [[ -e $STATE/fail-import ]]; then rm "$STATE/fail-import"; exit 75; fi ;;
  *"oci_cache.py protect"*) echo '{"history": {"aaaaaaaaaaaa": "sha256:1"}, "pruned_blobs": 0}' ;;
  *"oci_cache.py prepare"*) cat > /dev/null; echo '{"capacity": {}}' ;;
  "python3 - "*import-*) cat > /dev/null; echo 12 ;;
  *statvfs*) echo 9000000000 ;;
  *release-cache.py*) echo '{}' ;;
esac
"""
    RSYNC = r"""#!/usr/bin/env bash
{ true >&9; } 2>/dev/null && echo "$0" >> "$STATE/fd9-leaked" || true
[[ " $* " != *" --files-from=- "* ]] || cat > /dev/null
echo "rsync $*" >> "$STATE/ssh.log"
if [[ " $* " == *" --files-from=- "* && -e $STATE/cut-layers ]]; then exit 20; fi  # killed: no totals printed
echo "Total bytes sent: 1,234"
[[ " $* " != *" --files-from=- "* || ! -e $STATE/fail-layers ]] || exit 23  # cut off after sending some
"""
    CURL = """#!/usr/bin/env bash
echo '{"ok": true, "db": "ok", "release": "%s"}'
"""
    FETCH = """import json, os, sys
from pathlib import Path
if os.path.exists(os.environ["STATE"] + "/fail-fetch"):
    sys.exit("registry unreachable")
out = Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True)
print(json.dumps({"tree": "t", "manifest_sha256": "m", "source_sha256": "s", "blob_bytes": 900, "small_bytes": 100, "run_id": "47", "run_attempt": "2",
                  "artifact_bytes": 40, "downloaded_bytes": 340, "downloaded_blobs": 1, "cached_blobs": 2, "seconds": 4, "bundle_bytes": 5000,
                  "blobs": [{"digest": "sha256:" + "d" * 64}]}))
"""
    BUNDLE = """import json, os, sys
from pathlib import Path
open(os.environ["STATE"] + "/bundle-args", "a").write(" ".join(sys.argv[1:]) + "\\n")
out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True); (out / "image.tar.gz").write_bytes(b"x" * 10)
print(json.dumps({"tree": "t", "manifest_sha256": "m", "source_sha256": "s"}))
"""

    FD9 = '{ true >&9; } 2>/dev/null && echo "$0" >> "$STATE/fd9-leaked" || true\n'

    def release(self, fail_import=False, fail_layers=False, cut_layers=False, fail_fetch=False, **env):
        here, bin_, state = self.root / "here", self.root / "bin", self.root / "state"
        for folder in (here, bin_, state):
            folder.mkdir(exist_ok=True)
        (here / "release-one.sh").write_text(Path(__file__).with_name("release-one.sh").read_text())
        (here / "oci_cache.py").write_text(self.FETCH)
        (here / "fetch-release.py").write_text(self.BUNDLE)
        (here / "release-cache.py").write_text("import os, sys; open(os.environ['STATE'] + '/local-cache.log', 'a').write(sys.stdin.read())\n")
        for name, body in {"ssh": self.SSH, "scp": "#!/usr/bin/env bash\n" + self.FD9, "rsync-stub": self.RSYNC, "curl": self.CURL % self.first[:12]}.items():
            (bin_ / name).write_text(body)
            (bin_ / name).chmod(0o755)
        if fail_import:
            (state / "fail-import").touch()
        if fail_layers:
            (state / "fail-layers").touch()
        if cut_layers:
            (state / "cut-layers").touch()
        if fail_fetch:
            (state / "fail-fetch").touch()
        environment = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "STATE": str(state), "AIMINE_SSH": "prod",
                       "AIMINE_RSYNC": str(bin_ / "rsync-stub"), "AIMINE_RELEASE_CACHE": str(self.root / "cache"), **env}
        return subprocess.run(["bash", str(here / "release-one.sh"), self.first], capture_output=True, text=True, env=environment,
                              stdin=subprocess.DEVNULL, timeout=60)

    def test_a_layer_release_reports_download_transfer_and_import(self):
        result = self.release()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("层缓存：发布机取层 340 字节（含小制品 40；新下 1 层，已缓存 2 层）4 秒，整包为 5000 字节；传给服务器共 2468 字节，", result.stdout)
        self.assertRegex(result.stdout, "2468 字节，[0-9]+ 秒；服务器导入 12 秒。历时 [0-9]+ 秒，发布后可用 9000000000 字节")
        log = (self.root / "state" / "ssh.log").read_text()
        self.assertNotIn("release-transfer.py", log)
        # The operator's cache is pruned by the history the server proved, before any transfer.
        self.assertTrue((self.root / "state" / "local-cache.log").read_text().startswith('{"aaaaaaaaaaaa": "sha256:1"}'))

    def test_a_second_release_on_this_machine_stops_before_touching_anything(self):
        """While one release-one.sh runs, another (of the same commit) changes no shared file and reaches no server;
        once the first has ended it runs normally (TASK-0773)."""
        import fcntl
        (self.root / "cache").mkdir()
        with open(self.root / "cache" / ".release-one.lock", "a") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            result = self.release(fail_import=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Another release-one.sh is running", result.stderr)
            self.assertFalse((self.root / "state" / "ssh.log").exists())
            self.assertFalse((self.root / "state" / "bundle-args").exists())
            self.assertFalse((self.root / "cache" / self.first).exists())
        result = self.release(fail_import=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.root / "state" / "bundle-args").read_text().split()[2:], ["--run", "47", "--attempt", "2"])
        # ssh, scp and rsync never hold the lock: a lingering ssh master would keep it after the release ended.
        self.assertFalse((self.root / "state" / "fd9-leaked").exists())

    def test_a_failed_server_import_falls_back_to_the_bundle_and_every_transfer_counts(self):
        result = self.release(fail_import=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("整包（层缓存未用：服务器从层缓存导入）：发布机取层 340 字节", result.stdout)
        self.assertRegex(result.stdout, "发布机取整包 10 字节 [0-9]+ 秒；传给服务器共 3702 字节（层路线 2468，整包 1234），[0-9]+ 秒；服务器导入 12 秒。")
        log = (self.root / "state" / "ssh.log").read_text()
        self.assertEqual(log.count("bash -s"), 2)
        self.assertIn("release-transfer.py verify", log)
        # The bundle is the run the layer route chose (TASK-0773).
        self.assertEqual((self.root / "state" / "bundle-args").read_text().split()[2:], ["--run", "47", "--attempt", "2"])

    def test_a_layer_transfer_cut_off_still_counts_what_it_sent(self):
        result = self.release(fail_layers=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, "整包（层缓存未用：层传输（传层））：.*传给服务器共 3702 字节（层路线 2468，整包 1234）")
        self.assertEqual((self.root / "state" / "ssh.log").read_text().count("bash -s"), 1)
        self.assertEqual((self.root / "state" / "bundle-args").read_text().split()[2:], ["--run", "47", "--attempt", "2"])

    def test_without_layers_fetched_the_bundle_chooses_its_run_by_the_same_rule(self):
        result = self.release(fail_fetch=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("层缓存未用：发布机取层：registry unreachable", result.stdout)
        self.assertEqual((self.root / "state" / "bundle-args").read_text().split()[2:], [])

    def test_a_transfer_killed_before_its_totals_is_reported_as_a_lower_bound(self):
        result = self.release(cut_layers=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, "传给服务器共 2468 字节以上，另有 1 次传输中断、没有统计（层路线 1234，整包 1234）")

    def test_success_is_reported_only_at_the_end(self):
        # Whatever the shell does on an error it does not report (macOS's Bash 3.2 has such cases), an exit 0 before
        # the final report becomes 1, before and after the tools directory exists.
        source = Path(__file__).with_name("release-one.sh").read_text()
        guard = source.index("trap '[[ $? != 0 || -n $finished ]] || exit 1' EXIT")
        early = source[:source.index("\n", guard)] + "\nexit 0\n"
        result = subprocess.run(["bash", "-c", early, "release-one.sh", self.first], capture_output=True, text=True, stdin=subprocess.DEVNULL,
                                env={**os.environ, "AIMINE_SSH": "prod", "AIMINE_RELEASE_CACHE": str(self.root / "cache")})
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("[[ $code != 0 || -n $finished ]] || code=1", source)
        self.assertEqual(source.count("finished=1"), 1)
        self.assertLess(source.index("finished=1"), source.index("printf '已发布"))

    def test_no_array_that_can_be_empty_is_expanded(self):
        # Bash 3.2 (macOS's own) treats an empty "${a[@]}" as unbound under set -u; ssh_opts is never empty.
        source = Path(__file__).with_name("release-one.sh").read_text()
        import re
        self.assertEqual(set(re.findall(r"\$\{([a-z_]+)\[[@*]\]\}", source)) - {"a"}, {"ssh_opts"})

    def test_the_bundle_route_on_request(self):
        result = self.release(AIMINE_RELEASE_ROUTE="bundle", AIMINE_BASIS_DIR="/opt/aimine-release-stage/channel-" + "a" * 40 + "/files")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertRegex(result.stdout, "整包：发布机取整包 10 字节 [0-9]+ 秒；传给服务器共 1234 字节，[0-9]+ 秒；服务器导入 12 秒。")
        log = (self.root / "state" / "ssh.log").read_text()
        self.assertNotIn("oci_cache.py prepare", log)
        self.assertIn("release-transfer.py prepare " + self.first, log)
        self.assertEqual((self.root / "state" / "bundle-args").read_text().split()[2:], [])
        self.assertIn("--basis /opt/aimine-release-stage/channel-" + "a" * 40 + "/files", log)

    def test_the_same_explicit_basis_reaches_the_layer_preparation(self):
        result = self.release(AIMINE_BASIS_DIR="/opt/aimine-release-stage/channel-" + "a" * 40 + "/files")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"oci_cache.py prepare {self.first} --basis /opt/aimine-release-stage/channel-" + "a" * 40 + "/files",
                      (self.root / "state" / "ssh.log").read_text())

if __name__ == "__main__":
    unittest.main()
