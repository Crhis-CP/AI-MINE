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

TREE = "b" * 40
SMALL = [*oci_cache.SMALL_FILES, oci_cache.RECORD]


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


def github(release, sha, folder, artifact=True):
    """gh api for one release: a successful run of main and its small artifact, zipped like GitHub does."""
    archive = folder.parent / (folder.name + ".zip")
    with zipfile.ZipFile(archive, "w") as package:
        for name in SMALL:
            package.write(folder / name, name)
    digest = "sha256:" + release_artifact.file_info(archive)["sha256"]
    run = {"head_sha": sha, "head_branch": "main", "event": "push", "conclusion": "success", "id": release["run"], "run_attempt": 1,
           "head_repository": {"full_name": oci_cache.REPO}, "html_url": "https://example.invalid/run"}
    entries = [{"name": f"registry-release-{sha}-attempt-1", "expired": False, "id": 5, "digest": digest}] if artifact else []

    def api(path, output=None):
        if output is not None:
            output.write_bytes(archive.read_bytes())
            return None
        if path.startswith("git/commits/"):
            return {"tree": {"sha": TREE}}
        if path.startswith("actions/workflows/"):
            return {"workflow_runs": [run]}
        return {"artifacts": entries}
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
        api = github(release, sha, self.root / "ci" / sha, **{k: v for k, v in options.items() if k == "artifact"})
        proof = oci_cache.fetch(sha, self.cache / sha / "registry", self.cache, api=api, registry=registry)
        return proof, registry

    def blobs(self, root):
        return sorted(p.name for p in (root / "blobs" / "sha256").iterdir() if not p.name.startswith("."))


class Operator(Fixture):
    def test_first_fetch_downloads_everything_and_the_next_only_what_is_missing(self):
        proof, registry = self.fetch(self.first)
        self.assertEqual((proof["downloaded_blobs"], proof["cached_blobs"]), (5, 0))
        self.assertEqual(proof["downloaded_bytes"], proof["blob_bytes"])
        self.assertTrue(all(kind == "blobs" or value == self.releases[self.first]["record"]["manifest_digest"] for kind, value in registry.requests))
        proof, registry = self.fetch(self.second)
        self.assertEqual((proof["downloaded_blobs"], proof["cached_blobs"]), (3, 2))  # manifest, config, the new layer
        self.assertEqual(len(registry.requests), 3)
        self.assertEqual(sorted(p.name for p in (self.cache / self.second / "registry").iterdir()), sorted(SMALL))
        again, registry = self.fetch(self.second)
        self.assertEqual((again["downloaded_bytes"], registry.requests), (0, []))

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
            plan = oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12)
            self.assertEqual(plan["missing_blobs"], 5)
            self.receive()
            damaged = oci_cache.blob(self.stage / "blobs", self.proof["blobs"][2]["digest"])
            damaged.write_bytes(b"short")
            plan = oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12)
            self.assertEqual((plan["missing_blobs"], plan["damaged_removed"], plan["missing_bytes"]), (1, 1, self.proof["blobs"][2]["size"]))
            self.assertFalse(damaged.exists())
            with self.assertRaisesRegex(ValueError, "changed since preparation"):
                oci_cache.prepare(self.stage, self.first, self.proof, "f" * 12)
            with self.assertRaisesRegex(ValueError, "already active"):
                oci_cache.prepare(self.stage, self.first, self.proof, self.first[:12])
        with patch.object(oci_cache, "DISK_FLOOR", 1 << 62), self.assertRaisesRegex(ValueError, "Insufficient space"):
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12)

    def test_verify_requires_every_blob_intact_and_the_same_running_release(self):
        release = self.releases[self.first]
        with patch.object(oci_cache, "DISK_FLOOR", 0):
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12)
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
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12)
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
            oci_cache.prepare(self.stage, self.first, self.proof, "a" * 12)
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
            oci_cache.prepare(stage, self.first, proof, "a" * 12)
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
        # Both releases are still here (one live, one in progress or a rollback): only the stray blob goes.
        self.assertEqual(cache.prune_layers(self.cache, True), 1)
        self.assertEqual(set(self.blobs(self.cache)), before - {"f" * 64})
        self.assertTrue(partial.is_dir())
        # The first release left the rollback window: its own layer and metadata go, the shared ones stay.
        (self.cache / self.first / "channel-release.json").write_text(json.dumps({"sha": self.first, "image": "sha256:" + "9" * 64}))
        (self.cache / self.first / "layers.json").write_text("{}")
        cache.remove_bundle(self.cache / self.first, self.first, True)
        self.assertFalse((self.cache / self.first).exists())
        first, second = (set(r["served"]) for r in self.releases.values())
        self.assertEqual(cache.prune_layers(self.cache, True), len(first - second))
        self.assertEqual({"sha256:" + name for name in self.blobs(self.cache)}, second)
        (self.cache / self.second / "registry" / oci_cache.RECORD).write_text("not json")
        self.assertEqual(cache.prune_layers(self.cache, True), 0)
        self.assertEqual({"sha256:" + name for name in self.blobs(self.cache)}, second)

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


if __name__ == "__main__":
    unittest.main()
