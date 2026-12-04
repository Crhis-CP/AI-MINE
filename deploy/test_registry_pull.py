"""Shadow pull (TASK-0762): fake GitHub and fake Docker; no network, no daemon."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
import zipfile

import registry_pull as rp
from release_artifact import file_info

SHA, TREE = "a" * 40, "b" * 40
CONFIG = "sha256:" + "c" * 64
MANIFEST_DIGEST = "sha256:" + "d" * 64
OLD_DIGEST = "sha256:" + "e" * 64
LAYERS = ["sha256:" + str(i) * 64 for i in range(1, 4)]
WORKFLOW = {"repository": rp.REPO, "run_id": "47295690143", "run_attempt": "2"}
GIB = 1024 ** 3


def bundle(root):
    manifest = {"version": 1, "workflow": WORKFLOW, "source": {"sha": SHA, "tree": TREE},
                "image": {"config_id": CONFIG, "rootfs_layers": LAYERS, "os": "linux", "architecture": "amd64",
                          "layer_tar_bytes": 600_000_000, "bytes": 236_000_000}}
    (root / "release-manifest.json").write_text(json.dumps(manifest))
    (root / "source.tar.gz").write_bytes(b"source")
    (root / "verify-receipt.json").write_text("{}")
    return manifest


def record(root, **changes):
    value = {"version": 1, "sha": SHA, "tree": TREE, "release_manifest_sha256": file_info(root / "release-manifest.json")["sha256"],
             "workflow": WORKFLOW, "repository": rp.REPOSITORY, "manifest_digest": MANIFEST_DIGEST,
             "reference": f"{rp.REPOSITORY}@{MANIFEST_DIGEST}", "config_id": CONFIG, "os": "linux", "architecture": "amd64",
             "layers": [{"digest": "sha256:" + "f" * 64, "size": 1, "diff_id": layer} for layer in LAYERS],
             "transfer": {"total_bytes": 194_500_000, "new_bytes": 38_500_000, "previous": {"sha": "9" * 40}}}
    value.update(changes)
    return value


class FakeGitHub:
    def __init__(self, root, registry, name=None, files=None, digest=None):
        self.root, self.registry, self.name = root, registry, name or f"registry-release-{SHA}-attempt-2"
        self.files, self.digest = files, digest

    def package(self):
        files = self.files or {name: (self.root / name).read_bytes() for name in rp.SMALL_FILES}
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as package:
            for name, data in {**files, "registry.json": json.dumps(self.registry).encode()}.items():
                package.writestr(zipfile.ZipInfo(name, (2026, 12, 4, 0, 0, 0)), data)
        return buffer.getvalue()

    def __call__(self, path, output=None):
        data = self.package()
        if output is None:
            assert path == f"actions/runs/{WORKFLOW['run_id']}/artifacts?per_page=100"
            digest = self.digest or "sha256:" + hashlib.sha256(data).hexdigest()
            return {"artifacts": [{"id": 7, "name": self.name, "expired": False, "digest": digest}]}
        assert path == "actions/artifacts/7/zip"
        output.write_bytes(data)
        return None


class FetchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.manifest = bundle(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def test_plan_carries_the_digest_reference_estimate_and_bundle_size(self):
        plan = rp.fetch(SHA, self.root, FakeGitHub(self.root, record(self.root)))
        rp.check_plan(plan)
        self.assertEqual(plan["reference"], f"{rp.REPOSITORY}@{MANIFEST_DIGEST}")
        self.assertEqual((plan["new_bytes"], plan["bundle_bytes"], plan["unpacked_bytes"]), (38_500_000, 236_000_000, 600_000_000))

    def test_record_must_describe_the_verified_bundle(self):
        cases = {
            "another commit": {"sha": "0" * 40},
            "tree mismatch": {"tree": "0" * 40},
            "another release manifest": {"release_manifest_sha256": "0" * 64},
            "another run": {"workflow": {**WORKFLOW, "run_attempt": "1"}},
            "repository or digest": {"repository": "ghcr.io/other/image"},
            "not by digest": {"reference": f"{rp.REPOSITORY}:sha-{SHA}"},
            "not the verified config": {"config_id": "sha256:" + "0" * 64},
            "platform": {"architecture": "arm64"},
            "not the verified layers": {"layers": []},
            "sizes invalid": {"transfer": {"total_bytes": "1", "new_bytes": 1}},
        }
        for message, change in cases.items():
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                rp.fetch(SHA, self.root, FakeGitHub(self.root, record(self.root, **change)))

    def test_artifact_must_be_this_runs_and_match_the_bundle(self):
        with self.assertRaises(rp.Skip):
            rp.fetch(SHA, self.root, FakeGitHub(self.root, record(self.root), name=f"registry-release-{SHA}-attempt-1"))
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            rp.fetch(SHA, self.root, FakeGitHub(self.root, record(self.root), digest="sha256:" + "0" * 64))
        changed = {name: (self.root / name).read_bytes() for name in rp.SMALL_FILES}
        changed["source.tar.gz"] = b"other source"
        with self.assertRaisesRegex(ValueError, "source.tar.gz differs"):
            rp.fetch(SHA, self.root, FakeGitHub(self.root, record(self.root), files=changed))
        with self.assertRaisesRegex(ValueError, "three small files"):
            rp.fetch(SHA, self.root, FakeGitHub(self.root, record(self.root), files={"source.tar.gz": b"source"}))


def plan(**changes):
    return {"result": "planned", "sha": SHA, "reference": f"{rp.REPOSITORY}@{MANIFEST_DIGEST}", "manifest_digest": MANIFEST_DIGEST,
            "config_id": CONFIG, "rootfs_layers": LAYERS, "os": "linux", "architecture": "amd64", "total_bytes": 194_500_000,
            "new_bytes": 38_500_000, "unpacked_bytes": 600_000_000, "bundle_bytes": 236_000_000, "manifest_sha256": "9" * 64,
            "previous": {"sha": "9" * 40, "manifest_digest": OLD_DIGEST, "config_id": "sha256:" + "8" * 64}, **changes}


ROOMY = lambda planned: {"passed": True}


class FakeDocker(rp.Docker):
    """Images by reference; records every command so tests can see what was removed."""

    def __init__(self, images=None, pull=None, tag_fails=False):
        self.images = dict(images or {})
        self.pull_result = pull
        self.tag_fails = tag_fails
        self.calls = []
        super().__init__(self.run_command)

    def run_command(self, argv, capture_output, text, timeout):
        assert argv[:3] == ["docker", "--host", rp.SOCKET] and capture_output and text
        args = argv[3:]
        self.calls.append(args)
        done = lambda code=0, out="", err="": SimpleNamespace(returncode=code, stdout=out, stderr=err)
        if args[0] == "pull":
            if isinstance(self.pull_result, Exception):
                raise self.pull_result
            code, image = self.pull_result
            if code == 0:
                self.images[args[-1]] = image
            return done(code, err="" if code == 0 else "toomanyrequests: rate limited\n")
        if args[:2] == ["image", "inspect"]:
            image = self.images.get(args[-1]) or next((x for x in self.images.values() if x["Id"] == args[-1]), None)
            return done(0, json.dumps(image)) if image else done(1, err="No such image")
        if args[:2] == ["image", "tag"]:
            if self.tag_fails:
                return done(1, err="Error response from daemon: tag failed\n")
            self.images[args[3]] = self.images[args[2]]
            return done()
        if args[:2] == ["image", "rm"]:
            self.images.pop(args[2], None)
            return done()
        raise AssertionError(args)


def pulled(identity=MANIFEST_DIGEST, layers=LAYERS, reference=None):
    return {"Id": identity, "RootFS": {"Layers": layers}, "Os": "linux", "Architecture": "amd64",
            "RepoDigests": [reference or f"{rp.REPOSITORY}@{MANIFEST_DIGEST}"]}


def clock(*values):
    values = iter(values)
    return lambda: next(values)


class PullTests(unittest.TestCase):
    def run_pull(self, docker, planned=None, check=ROOMY, ticks=(0.0, 1.0)):
        return rp.pull(planned or plan(), docker, check, free=lambda: 20 * GIB, clock=clock(*ticks))

    def test_pull_times_checks_and_keeps_one_shadow_image(self):
        old = pulled(OLD_DIGEST, reference=f"{rp.REPOSITORY}@{OLD_DIGEST}")
        # Classic store: the old shadow may share its ID with a formal release image, which keeps its own tag.
        docker = FakeDocker({rp.SHADOW_TAG: old, f"{rp.REPOSITORY}@{OLD_DIGEST}": old, "amp-release:current": old}, (0, pulled()))
        outcome = self.run_pull(docker, ticks=(10.0, 52.25))
        self.assertEqual((outcome["result"], outcome["seconds"], outcome["sample"]), ("ok", 42.2, "incremental"))
        self.assertEqual(outcome["held_before"], [OLD_DIGEST])
        self.assertEqual(docker.images[rp.SHADOW_TAG]["Id"], MANIFEST_DIGEST)
        self.assertNotIn(f"{rp.REPOSITORY}@{OLD_DIGEST}", docker.images)
        self.assertIn("amp-release:current", docker.images)
        removed = [args[2:] for args in docker.calls if args[:2] == ["image", "rm"]]
        self.assertEqual(removed, [[f"{rp.REPOSITORY}@{OLD_DIGEST}"]])  # our exact name only: no image ID, no -f
        self.assertIn(["pull", "--quiet", f"{rp.REPOSITORY}@{MANIFEST_DIGEST}"], docker.calls)

    def test_samples_name_the_baseline_actually_held(self):
        other = "sha256:" + "7" * 64
        cases = [("cold", {}), ("same", {rp.SHADOW_TAG: pulled()}),
                 ("other-baseline", {rp.SHADOW_TAG: pulled(other, reference=f"{rp.REPOSITORY}@{other}")})]
        for sample, images in cases:
            with self.subTest(sample=sample):
                self.assertEqual(self.run_pull(FakeDocker(images, (0, pulled())))["sample"], sample)
        no_baseline = plan(previous=None)
        held = {rp.SHADOW_TAG: pulled(OLD_DIGEST, reference=f"{rp.REPOSITORY}@{OLD_DIGEST}")}
        self.assertEqual(self.run_pull(FakeDocker(held, (0, pulled())), no_baseline)["sample"], "other-baseline")

    def test_classic_store_identity_and_a_repeated_pull_are_accepted(self):
        same = pulled(CONFIG)
        docker = FakeDocker({rp.SHADOW_TAG: same, f"{rp.REPOSITORY}@{MANIFEST_DIGEST}": same}, (0, same))
        self.assertEqual(self.run_pull(docker)["result"], "ok")
        self.assertFalse([args for args in docker.calls if args[:2] == ["image", "rm"]])

    def test_mismatch_removes_only_the_name_it_added_and_keeps_the_old_shadow(self):
        old = pulled(OLD_DIGEST, reference=f"{rp.REPOSITORY}@{OLD_DIGEST}")
        for problem, image in [("layers", pulled(layers=LAYERS[:2])), ("id", pulled("sha256:" + "0" * 64))]:
            with self.subTest(problem=problem):
                docker = FakeDocker({rp.SHADOW_TAG: old, f"{rp.REPOSITORY}@{OLD_DIGEST}": old}, (0, image))
                outcome = self.run_pull(docker)
                self.assertEqual((outcome["result"], outcome["reason"]), ("mismatch", problem))
                self.assertEqual([args for args in docker.calls if args[:2] == ["image", "rm"]],
                                 [["image", "rm", f"{rp.REPOSITORY}@{MANIFEST_DIGEST}"]])
                self.assertEqual(docker.images[rp.SHADOW_TAG]["Id"], OLD_DIGEST)
        existing = pulled(layers=LAYERS[:2])
        docker = FakeDocker({f"{rp.REPOSITORY}@{MANIFEST_DIGEST}": existing}, (0, existing))
        self.assertEqual(self.run_pull(docker)["result"], "mismatch")
        self.assertFalse([args for args in docker.calls if args[:2] == ["image", "rm"]])  # it was there before

    def test_failure_and_timeout_keep_the_old_shadow(self):
        old = pulled(OLD_DIGEST, reference=f"{rp.REPOSITORY}@{OLD_DIGEST}")
        for pulling, result in [((1, None), "failed"), (subprocess.TimeoutExpired("docker", rp.PULL_SECONDS), "timeout")]:
            with self.subTest(result=result):
                docker = FakeDocker({rp.SHADOW_TAG: old, f"{rp.REPOSITORY}@{OLD_DIGEST}": old}, pulling)
                outcome = self.run_pull(docker)
                self.assertEqual(outcome["result"], result)
                self.assertEqual(docker.images[rp.SHADOW_TAG]["Id"], OLD_DIGEST)
                self.assertFalse([args for args in docker.calls if args[:2] == ["image", "rm"]])
        self.assertEqual(self.run_pull(FakeDocker({}, (1, None)))["reason"], "toomanyrequests: rate limited")

    def test_no_margin_skips_before_pulling_and_gives_back_the_old_shadow(self):
        def tight(planned):
            raise rp.Skip("formal release would lose its capacity margin")
        old = pulled(OLD_DIGEST, reference=f"{rp.REPOSITORY}@{OLD_DIGEST}")
        ours = [rp.SHADOW_TAG, f"{rp.REPOSITORY}@{OLD_DIGEST}"]
        # Both of our names must go, or Docker keeps the image and its space.
        docker = FakeDocker({name: old for name in ours}, (0, pulled()))
        with self.assertRaisesRegex(rp.Skip, r"margin; old shadow: image freed \(2 of 2 names removed\)"):
            self.run_pull(docker, check=tight)
        self.assertFalse([args for args in docker.calls if args[0] == "pull"])
        self.assertEqual([args[2:] for args in docker.calls if args[:2] == ["image", "rm"]], [[name] for name in ours])
        # Classic store: same ID as the running release. Only our names go; the release keeps its tag and image.
        docker = FakeDocker({**{name: old for name in ours}, "amp-release:current": old}, (0, pulled()))
        with self.assertRaisesRegex(rp.Skip, "still used by other tags"):
            self.run_pull(docker, check=tight)
        self.assertEqual(set(docker.images), {"amp-release:current"})
        with self.assertRaisesRegex(rp.Skip, "none held"):
            self.run_pull(FakeDocker({}, (0, pulled())), check=tight)

    def test_tag_failure_is_not_a_sample_and_the_next_run_still_has_the_old_baseline(self):
        old = pulled(OLD_DIGEST, reference=f"{rp.REPOSITORY}@{OLD_DIGEST}")
        before = {rp.SHADOW_TAG: old, f"{rp.REPOSITORY}@{OLD_DIGEST}": old}
        docker = FakeDocker(before, (0, pulled()), tag_fails=True)
        outcome = self.run_pull(docker)
        self.assertEqual((outcome["result"], outcome["reason"]), ("tag-failed", "Error response from daemon: tag failed"))
        self.assertEqual(docker.images, before)  # only the name this pull created is gone; the old shadow is untouched
        docker.tag_fails = False
        again = self.run_pull(docker)
        self.assertEqual((again["result"], again["sample"], again["held_before"]), ("ok", "incremental", [OLD_DIGEST]))
        # A name that existed before this pull is never taken back.
        same = pulled()
        docker = FakeDocker({f"{rp.REPOSITORY}@{MANIFEST_DIGEST}": same}, (0, same), tag_fails=True)
        self.assertEqual(self.run_pull(docker)["result"], "tag-failed")
        self.assertIn(f"{rp.REPOSITORY}@{MANIFEST_DIGEST}", docker.images)

    def test_plan_must_pull_by_digest(self):
        for change in [{"reference": f"{rp.REPOSITORY}:sha-{SHA}"}, {"manifest_digest": "latest"}, {"rootfs_layers": []},
                       {"total_bytes": -1}, {"manifest_sha256": ""}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.run_pull(FakeDocker(), plan(**change))

    def test_busy_release_lock_skips(self):
        with tempfile.TemporaryDirectory() as temp:
            lock = Path(temp) / "release.lock"
            lock.touch()
            import fcntl
            with lock.open("r+") as holder:
                fcntl.flock(holder, fcntl.LOCK_EX)
                with self.assertRaisesRegex(rp.Skip, "lock busy"):
                    rp.locked(lock, 3, lambda: "ran", sleep=lambda _: None)
            self.assertEqual(rp.locked(lock, 3, lambda: "ran"), "ran")


class CapacityTests(unittest.TestCase):
    """What runs after the shadow must still pass without its space: prepare, both formal preflights, the import."""

    MANIFEST = {"source": {"sha": SHA, "tree": TREE, "tar_bytes": 40_000_000, "bytes": 12_000_000},
                "image": {"tar_bytes": 900_000_000, "layer_blob_bytes": 650_000_000, "layer_tar_bytes": 600_000_000, "bytes": 236_000_000},
                "receipt": {"bytes": 4_000}}
    BACKUP = {"dump_bytes": 100_000_000, "program_named_bytes": 80_000_000, "persistent_bytes": 0}
    DOCKER = Path("/var/lib/docker")

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.manifest = Path(self.temp.name) / "release-manifest.json"
        self.manifest.write_text(json.dumps(self.MANIFEST))
        self.planned = plan(manifest_sha256=file_info(self.manifest)["sha256"])
        self.shadow = self.planned["total_bytes"] + self.planned["unpacked_bytes"]
        self.files = (self.MANIFEST["image"]["bytes"] + self.MANIFEST["source"]["bytes"] + self.MANIFEST["receipt"]["bytes"]
                      + self.manifest.stat().st_size)
        self.bundle = 2 * self.files

    def tearDown(self):
        self.temp.cleanup()

    def fs(self, device, available):
        return {"path": "/", "device": device, "total_bytes": 100 * GIB, "free_bytes": available, "available_bytes": available,
                "inodes_total": 1_000_000, "inodes_available": 900_000}

    def formal_required(self, persistent=0, root="1", backup="1"):
        """Per device, what the formal preflight needs with nothing taken away: the bar the shadow must leave intact."""
        observed = {"root": self.fs(root, 0), "backup": self.fs(backup, 0), "memory_available_bytes": 4 * GIB}
        need = {}
        for phase in rp.PHASES:
            sample = {**self.BACKUP, "persistent_bytes": persistent}
            for check in rp.release_capacity.evaluate(self.MANIFEST, sample, observed, phase)["checks"]:
                if check["name"] == "disk_available":
                    need[check["device"]] = max(need.get(check["device"], 0), check["required"])
        return need

    def run_capacity(self, devices, persistent=0, staged=0):
        """devices: path -> (device, available)."""
        filesystems = {path: self.fs(*value) for path, value in devices.items()}
        return rp.capacity(self.planned, self.manifest, self.DOCKER, lambda: persistent, observe=filesystems.__getitem__,
                           memory=lambda: 4 * GIB, backup=lambda _: dict(self.BACKUP), staged=lambda: staged)

    def same_disk(self, available, **options):
        return self.run_capacity({path: ("1", available) for path in (rp.ROOT, rp.BACKUP_ROOT, rp.STAGE, self.DOCKER)}, **options)

    def test_a_margin_the_formal_release_passes_with_is_not_enough_for_the_shadow_too(self):
        required = self.formal_required()["1"]
        tight = required + 35_000_000  # Codex's 6bd41c1c case: the formal release passes, a 100 MB shadow would not
        with self.assertRaisesRegex(rp.Skip, "capacity margin"):
            self.same_disk(tight)
        result = self.same_disk(required + self.shadow + self.bundle)
        self.assertEqual((result["passed"], result["phases"], result["prepare"]), (True, {"before_import": True, "before_backup": True}, True))

    def test_the_bundle_not_yet_transferred_is_reserved_too(self):
        # Codex review of #636: the shadow runs before the bundle arrives, and the formal preflight assumes it is there.
        required = self.formal_required()["1"]
        with self.assertRaisesRegex(rp.Skip, "capacity margin"):
            self.same_disk(required + self.shadow)
        # Docker on another device than root and staging: each reservation comes off its own device only.
        result = self.run_capacity({rp.ROOT: ("1", required + self.bundle), rp.BACKUP_ROOT: ("1", required + self.bundle),
                                    rp.STAGE: ("1", required + self.bundle), self.DOCKER: ("2", rp.DISK_FLOOR + 1_250_000_000 + self.shadow)})
        self.assertEqual((result["passed"], result["bundle_reserve_bytes"]), (True, self.bundle))

    def test_persistent_files_are_measured_like_the_formal_release(self):
        # Codex review of #636: last archive's persistent files 0, this release 560 MB.
        persistent = 560_000_000
        old = self.formal_required()["1"] + self.shadow + self.bundle
        with self.assertRaisesRegex(rp.Skip, "capacity margin"):
            self.same_disk(old, persistent=persistent)
        self.assertTrue(self.same_disk(self.formal_required(persistent)["1"] + self.shadow + self.bundle, persistent=persistent)["passed"])
        # Backup on its own disk: the persistent archive lands there, the shadow and bundle do not.
        need = self.formal_required(persistent, backup="3")
        layout = lambda backup: {rp.ROOT: ("1", need["1"] + self.shadow + self.bundle), rp.STAGE: ("1", need["1"] + self.shadow + self.bundle),
                                 self.DOCKER: ("1", need["1"] + self.shadow + self.bundle), rp.BACKUP_ROOT: ("3", backup)}
        with self.assertRaisesRegex(rp.Skip, "capacity margin"):
            self.run_capacity(layout(self.formal_required(0, backup="3")["3"]), persistent=persistent)
        self.assertTrue(self.run_capacity(layout(need["3"]), persistent=persistent)["passed"])

    def test_prepare_keeps_room_for_its_temporary_basis(self):
        staged = 900_000_000
        gate = rp.DISK_FLOOR + 2 * self.files + staged
        roomy = 50 * GIB
        layout = lambda stage: {rp.ROOT: ("1", roomy), rp.BACKUP_ROOT: ("1", roomy), self.DOCKER: ("1", roomy), rp.STAGE: ("4", stage)}
        with self.assertRaisesRegex(rp.Skip, '"prepare": false'):
            self.run_capacity(layout(gate - 1), staged=staged)
        self.assertTrue(self.run_capacity(layout(gate), staged=staged)["prepare"])
        # Staging shares Docker's disk: prepare also loses the shadow, which is already pulled by then.
        shared = {path: ("1", roomy) for path in (rp.ROOT, rp.BACKUP_ROOT)}
        with self.assertRaisesRegex(rp.Skip, '"prepare": false'):
            self.run_capacity({**shared, self.DOCKER: ("5", roomy), rp.STAGE: ("5", gate + self.shadow - 1)}, staged=staged)
        self.assertTrue(self.run_capacity({**shared, self.DOCKER: ("5", roomy), rp.STAGE: ("5", gate + self.shadow)}, staged=staged)["prepare"])

    def test_staged_basis_bound_is_the_largest_staged_image(self):
        with tempfile.TemporaryDirectory() as temp:
            stage = Path(temp)
            self.assertEqual(rp.staged_image_tar_bytes(stage), 0)
            for name, size in [("channel-" + "a" * 40 + "/files", 700), ("old", 900)]:
                (stage / name).mkdir(parents=True)
                (stage / name / "release-manifest.json").write_text(json.dumps({"image": {"tar_bytes": size}}))
            self.assertEqual(rp.staged_image_tar_bytes(stage), 900)

    def test_an_explicit_basis_outside_the_staging_tree_counts(self):
        # Codex review of #636, round 3: release-one.sh accepts AIMINE_BASIS_DIR outside the staging tree, and
        # release-transfer.py prepare budgets its real image size.
        with tempfile.TemporaryDirectory() as temp:
            stage, basis = Path(temp) / "stage", Path(temp) / "elsewhere"
            stage.mkdir(); basis.mkdir()
            (basis / "release-manifest.json").write_text(json.dumps({"image": {"tar_bytes": 2_500_000_000}}))
            self.assertEqual(rp.staged_image_tar_bytes(stage), 0)
            staged = rp.staged_image_tar_bytes(stage, basis)
            self.assertEqual(staged, 2_500_000_000)
            with self.assertRaisesRegex(ValueError, "explicit basis bundle unreadable"):
                rp.staged_image_tar_bytes(stage, Path(temp) / "missing")
        roomy = 50 * GIB
        gate = rp.DISK_FLOOR + 2 * self.files + staged
        layout = lambda stage_space: {rp.ROOT: ("1", roomy), rp.BACKUP_ROOT: ("1", roomy), self.DOCKER: ("4", roomy), rp.STAGE: ("4", stage_space)}
        # Space the formal prepare passes with when the shadow is skipped, but not after the shadow takes its share.
        with self.assertRaisesRegex(rp.Skip, '"prepare": false'):
            self.run_capacity(layout(gate + self.shadow - 1), staged=staged)
        self.assertTrue(self.run_capacity(layout(gate + self.shadow), staged=staged)["prepare"])

    def test_release_one_hands_the_explicit_basis_to_the_shadow(self):
        source = Path(__file__).with_name("release-one.sh").read_text()
        self.assertLess(source.index('shadow_basis="--basis $AIMINE_BASIS_DIR"'), source.index("phase=registry-shadow"))
        self.assertIn("$tools/shadow-manifest.json $shadow_basis", source)

    def test_docker_on_its_own_device_must_also_keep_the_import(self):
        required = self.formal_required()["1"]
        retained = self.MANIFEST["image"]["layer_blob_bytes"] + self.MANIFEST["image"]["layer_tar_bytes"]
        root = required + self.bundle
        layout = lambda docker: {rp.ROOT: ("1", root), rp.BACKUP_ROOT: ("1", root), rp.STAGE: ("1", root), self.DOCKER: ("2", docker)}
        with self.assertRaisesRegex(rp.Skip, "capacity margin"):
            self.run_capacity(layout(rp.DISK_FLOOR + retained))
        self.assertTrue(self.run_capacity(layout(rp.DISK_FLOOR + retained + self.shadow))["docker_separate_device_ok"])

    def test_unknown_inputs_skip(self):
        big = 50 * GIB
        self.manifest.write_text("{}")
        with self.assertRaisesRegex(rp.Skip, "capacity unknown"):
            self.same_disk(big)
        self.manifest.write_text(json.dumps(self.MANIFEST))

        def unreadable():
            raise ValueError("persistent file size unavailable")
        with self.assertRaisesRegex(rp.Skip, "capacity unknown"):
            rp.capacity(self.planned, self.manifest, self.DOCKER, unreadable, observe=lambda path: self.fs("1", big),
                        memory=lambda: 4 * GIB, backup=lambda _: dict(self.BACKUP), staged=lambda: 0)

        def no_backup(root):
            raise ValueError("No completed release backup size sample")
        with self.assertRaisesRegex(rp.Skip, "capacity unknown"):
            rp.capacity(self.planned, self.manifest, self.DOCKER, lambda: 0, observe=lambda path: self.fs("1", big),
                        memory=lambda: 4 * GIB, backup=no_backup, staged=lambda: 0)

    def test_persistent_measurement_is_the_formal_one(self):
        source = Path(__file__).with_name("production-release.sh").read_text()
        body = source[source.index("persistent_bytes() {"):]
        script = body[body.index("node --input-type=module -e '") + len("node --input-type=module -e '"):]
        self.assertEqual(script[:script.index("'\n}")], rp.PERSISTENT_SCRIPT)


class ReleaseWrapperTests(unittest.TestCase):
    def test_shadow_image_is_never_a_retention_candidate(self):
        spec = importlib.util.spec_from_file_location("retention", Path(__file__).with_name("release-retention.py"))
        retention = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(retention)
        ident = lambda i: "sha256:" + str(i) * 64
        names = [*retention.APP_NAMES, "/amp-db-1", "/amp-caddy-1"]
        containers = [{"name": name, "image": ident(1 if name in retention.APP_NAMES else 9), "running": True,
                       "started": "2026-10-10T00:00:00Z"} for name in names]
        images = {ident(i): {"id": ident(i), "created": "2026-10-09T00:00:00Z", "tags": [f"amp-release:release{i}"]} for i in range(1, 10)}
        images[ident(5)]["tags"] = [rp.SHADOW_TAG]
        result = retention.plan(containers, images, [], [ident(2), ident(3)], 1791810000, managed={ident(5): ["amp-release:old"]})
        self.assertIn(ident(4), {x["id"] for x in result["candidates"]})
        self.assertNotIn(ident(5), {x["id"] for x in result["candidates"]})

    def test_release_continues_when_the_shadow_step_breaks(self):
        source = Path(__file__).with_name("release-one.sh").read_text()
        block = source[source.index("phase=registry-shadow"):source.index("phase=transfer\nremote ")]
        with tempfile.TemporaryDirectory() as temp:
            stub = Path(temp) / "python3"
            stub.write_text("#!/bin/sh\nexit 3\n")
            stub.chmod(0o755)
            script = ("set -Eeuo pipefail; trap 'echo trapped; exit 9' ERR; here=/x; sha=s; local_dir=" + temp
                      + "; ssh_opts=(-q); shadow_basis=; host=h; tools=/t\nscp() { return 1; }\nremote() { return 1; }\n" + block + "echo continued")
            result = subprocess.run(["bash", "-c", script], capture_output=True, text=True, env={"PATH": f"{temp}:/usr/bin:/bin"})
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(result.stdout.splitlines()[-2:], ['{"result": "failed", "reason": "shadow step did not run"}', "continued"])

    def test_report_times_the_bundle_transfer_on_its_own(self):
        # Codex review of #636: the report must compare the rsync alone with the shadow pull, not the whole release.
        source = Path(__file__).with_name("release-one.sh").read_text()
        rsync = source.index('"$rsync_bin" --checksum')
        self.assertLess(source.index("transfer_start=$SECONDS"), rsync)
        self.assertLess(source.index("phase=registry-shadow"), source.index("transfer_start=$SECONDS"))
        self.assertIn('"$sent" "$transfer_seconds" "$((SECONDS - start))"', source)

    def test_main_turns_any_fetch_error_into_a_skipped_plan(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "plan.json"
            command = ["python3", "-B", str(Path(__file__).with_name("registry_pull.py")), "fetch", "not-a-sha", temp, str(output)]
            result = subprocess.run(command, capture_output=True, text=True, cwd=temp)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(output.read_text())["result"], "skipped")
            pulled_output = subprocess.run(["python3", "-B", command[2], "pull", str(output), str(output)], capture_output=True, text=True, cwd=temp)
            self.assertEqual(json.loads(pulled_output.stdout)["result"], "skipped")


if __name__ == "__main__":
    unittest.main()
