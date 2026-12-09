import argparse
import contextlib
import importlib.util
import hashlib
import json
import os
import re
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, MagicMock

spec = importlib.util.spec_from_file_location("retention", Path(__file__).with_name("release-retention.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
NOW = 1791810000


def ident(i):
    return "sha256:" + str(i) * 64


def fixture():
    names = [*m.APP_NAMES, "/amp-db-1", "/amp-caddy-1"]
    containers = [{"name": name, "image": ident(1 if name in m.APP_NAMES else 9), "running": True, "started": "2026-10-10T00:00:00Z"} for name in names]
    images = {ident(i): {"id": ident(i), "created": "2026-10-09T00:00:00Z", "tags": [f"amp-release:release{i}"]} for i in range(1, 10)}
    images[ident(4)]["tags"] = ["amp-app:latest"]
    images[ident(8)]["tags"] = ["unrelated:keep"]
    return containers, images


class RetentionTests(unittest.TestCase):
    def test_health_reads_the_actual_port_and_keeps_direct_host_check(self):
        for port in [3000, 43123]:
            with self.subTest(port=port), patch.object(m, "docker", return_value=f"127.0.0.1:{port}") as docker, patch.object(m.urllib.request, "build_opener") as build:
                response = MagicMock(); response.__enter__.return_value.read.return_value = b'{"ok":true,"db":"ok","release":"aaaaaaaaaaaa"}'
                build.return_value.open.return_value = response
                self.assertEqual(m.health(), "a" * 12)
                docker.assert_called_once_with("port", "amp-web-1", "3000/tcp")
                request = build.return_value.open.call_args.args[0]
                self.assertEqual(request.full_url, f"http://127.0.0.1:{port}/api/health")
                self.assertEqual(request.get_header("Host"), m.HOST)
                self.assertEqual(build.call_args.args[0].proxies, {})
        for address in ["", "127.0.0.1:0", "127.0.0.1:65536", "0.0.0.0:3000", "127.0.0.1:3000\n127.0.0.1:3001"]:
            with self.subTest(address=address), patch.object(m, "docker", return_value=address), patch.object(m.urllib.request, "build_opener") as build:
                with self.assertRaisesRegex(RuntimeError, "Invalid local web endpoint"): m.health()
                build.assert_not_called()

    def backup(self, root, suffix, previous, candidate, persistent=False):
        directory = root / ("release-" + f"{suffix:012x}")
        directory.mkdir()
        payloads = {name: (name + str(suffix)).encode() for name in
                    ["database.dump", "host-program.tar.gz", "api-program.tar.gz", "web-program.tar.gz", "worker-program.tar.gz"]}
        if persistent:
            payloads["persistent-files.tar.gz"] = b"SYNTHETIC uploads and site files"
            (directory / "persistent-files-list.txt").write_text("uploads/fixture\n")
        for name, data in payloads.items(): (directory / name).write_bytes(data)
        hashes = {name: hashlib.sha256(data).hexdigest() for name, data in payloads.items()}
        (directory / "backup-sha256.txt").write_text("".join(f"{value}  {directory / name}\n" for name, value in hashes.items()))
        (directory / "environment").write_text("SYNTHETIC SECRET DO NOT COPY")
        (directory / "database-restore-list.txt").write_text("SYNTHETIC readable dump inventory")
        (directory / "previous-image.txt").write_text(previous)
        (directory / "candidate-image.txt").write_text(candidate)
        (directory / "previous-health.json").write_text(json.dumps({"ok": True, "db": "ok", "release": "a" * 12}))
        (directory / "health.json").write_text(json.dumps({"ok": True, "db": "ok", "release": f"{suffix:012x}"}))
        if persistent:
            (directory / "recovery-point.json").write_text(json.dumps({"version": 1, "previous_image": previous,
                "previous_release": "a" * 12, "attempted_release": f"{suffix:012x}" + "b" * 28,
                "files": [{"file": name, "sha256": hashes[name], "bytes": len(data)} for name, data in payloads.items()]}))
        return directory

    def test_backup_window_uses_predecessor_not_candidate_or_mtime_and_keeps_persistent_proof(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root, ops = Path(temporary) / "backups", Path(temporary) / "ops"
            root.mkdir(); ops.mkdir()
            first = self.backup(root, 10, ident(2), ident(1), persistent=True)
            second = self.backup(root, 11, ident(3), ident(2))
            old = self.backup(root, 12, ident(5), ident(3), persistent=True)
            current = self.backup(root, 13, ident(1), ident(6))
            # Directory freshness and its candidate identity cannot turn this expired predecessor into a required point.
            m.os.utime(old, (NOW + 999, NOW + 999))
            window = m.recovery_window(root, [ident(1), ident(2), ident(3)])
            self.assertEqual({p["directory"] for p in window["keep"]}, {first.name, second.name})
            self.assertEqual([p["directory"] for p in window["remove"]], [old.name, current.name])
            removed = m.remove_expired_recovery(root, window, ops / "result.json")
            self.assertEqual(removed, [old.name, current.name]); self.assertFalse(old.exists()); self.assertFalse(current.exists())
            self.assertTrue((first / "persistent-files.tar.gz").exists()); self.assertTrue(second.exists())
            evidence = (ops / "result.json").read_text()
            self.assertIn("persistent-files.tar.gz", evidence)
            self.assertNotIn("SYNTHETIC SECRET", evidence)

    def test_repeated_success_keeps_newest_complete_database_for_each_rollback(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root, ops = Path(temporary) / "backups", Path(temporary) / "ops"
            root.mkdir(); ops.mkdir()
            older = self.backup(root, 30, ident(2), ident(1), persistent=True)
            newer = self.backup(root, 10, ident(2), ident(1), persistent=True)
            second = self.backup(root, 20, ident(3), ident(2))
            for directory, at in [(older, "2026-10-12T00:00:00Z"), (newer, "2026-10-13T00:00:00Z")]:
                path = directory / "recovery-point.json"
                point = json.loads(path.read_text()); point["at"] = at; path.write_text(json.dumps(point))
            m.os.utime(older, (NOW + 999, NOW + 999))
            window = m.recovery_window(root, [ident(1), ident(2), ident(3)])
            self.assertEqual({p["directory"] for p in window["keep"]}, {newer.name, second.name})
            self.assertEqual([p["directory"] for p in window["remove"]], [older.name])
            before = (newer / "database.dump").read_bytes()
            m.remove_expired_recovery(root, window, ops / "result.json")
            self.assertEqual((newer / "database.dump").read_bytes(), before)
            self.assertEqual(len(list(root.iterdir())), 2)

    def test_one_rollback_window_keeps_its_point_and_releases_the_older_rollback(self):
        # TASK-0792 (Owner 2026-12-06): the live release and one rollback; the point that restored the release before
        # that rollback is no longer necessary and is removed with the rest, after the same full re-check.
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root, ops = Path(temporary) / "backups", Path(temporary) / "ops"
            root.mkdir(); ops.mkdir()
            rollback = self.backup(root, 10, ident(2), ident(1), persistent=True)
            older = self.backup(root, 11, ident(3), ident(2))
            history = m.plan(*fixture(), [], [ident(2), ident(3)], NOW)["history"]
            self.assertEqual(history, [ident(1), ident(2)])
            window = m.recovery_window(root, history)
            self.assertEqual([p["directory"] for p in window["keep"]], [rollback.name])
            self.assertEqual([p["directory"] for p in window["remove"]], [older.name])
            self.assertEqual(m.remove_expired_recovery(root, window, ops / "result.json"), [older.name])
            self.assertTrue((rollback / "persistent-files.tar.gz").exists()); self.assertFalse(older.exists())

    def test_held_history_point_survives_after_the_older_rollback_was_removed_by_hand(self):
        # TASK-0792, Codex review 6212993573: the older rollback's point was deleted by hand; another, older point exists
        # outside the window. Only a directory-specific Owner approval may remove it, so it is held and reported.
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root, ops = Path(temporary) / "backups", Path(temporary) / "ops"
            root.mkdir(); ops.mkdir()
            rollback = self.backup(root, 10, ident(2), ident(1), persistent=True)
            held = self.backup(root, 12, ident(5), ident(4))
            stale = self.backup(root, 13, ident(6), ident(5))
            (root / m.HOLD_FILE).write_text(json.dumps({"directories": [held.name]}))
            window = m.recovery_window(root, [ident(1), ident(2)])
            self.assertEqual([p["directory"] for p in window["keep"]], [rollback.name])
            self.assertEqual([p["directory"] for p in window["retained_held"]], [held.name])
            self.assertEqual([p["directory"] for p in window["remove"]], [stale.name])
            references, blocked = m.backup_references(root, {p["directory"] for p in window["remove"]})
            self.assertEqual(blocked, [])
            self.assertIn(ident(5), references.values())  # the held point's program images stay protected
            self.assertEqual(m.remove_expired_recovery(root, window, ops / "result.json"), [stale.name])
            self.assertTrue(held.exists() and rollback.exists())
            # A retry after a partial first run plans again from the same hold and never touches the held point.
            again = m.recovery_window(root, [ident(1), ident(2)])
            self.assertEqual(again["remove"], [])
            self.assertEqual(m.remove_expired_recovery(root, again, ops / "retry.json"), [])
            self.assertTrue(held.exists())

    def test_partial_failure_retry_and_mid_run_hold_never_remove_a_held_point(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root = Path(temporary) / "backups"; root.mkdir()
            self.backup(root, 10, ident(2), ident(1))
            held = self.backup(root, 11, ident(4), ident(3))
            first, second = self.backup(root, 12, ident(5), ident(4)), self.backup(root, 13, ident(6), ident(5))
            (root / m.HOLD_FILE).write_text(json.dumps({"directories": [held.name]}))
            window = m.recovery_window(root, [ident(1), ident(2)])
            real = m.shutil.rmtree
            def flaky(path, *args, **kwargs):
                if Path(path).name == second.name: raise OSError("disk busy")
                return real(path, *args, **kwargs)
            with patch.object(m.shutil, "rmtree", side_effect=flaky), self.assertRaises(OSError):
                m.remove_expired_recovery(root, window, root.parent / "first.json")
            self.assertFalse(first.exists()); self.assertTrue(second.exists() and held.exists())
            self.assertEqual(json.loads((root.parent / "first.json").read_text())["failure"]["directory"], second.name)
            retry = m.recovery_window(root, [ident(1), ident(2)])
            self.assertEqual([p["directory"] for p in retry["remove"]], [second.name])
            self.assertEqual(m.remove_expired_recovery(root, retry, root.parent / "retry.json"), [second.name])
            self.assertTrue(held.exists())
            # A directory added to the hold while a run is deleting stops the run before it is touched.
            late = self.backup(root, 14, ident(7), ident(6))
            plan = m.recovery_window(root, [ident(1), ident(2)])
            self.assertEqual([p["directory"] for p in plan["remove"]], [late.name])
            def hold_now(path, *args, **kwargs): raise AssertionError("must not delete")
            original = m.recheck_recovery_window
            def recheck_then_hold(r, w):
                original(r, w); (root / m.HOLD_FILE).write_text(json.dumps({"directories": [held.name, late.name]}))
            with patch.object(m, "recheck_recovery_window", side_effect=recheck_then_hold), patch.object(m.shutil, "rmtree", side_effect=hold_now):
                with self.assertRaisesRegex(RuntimeError, "hold changed during cleanup"): m.remove_expired_recovery(root, plan, root.parent / "late.json")
            self.assertTrue(late.exists())

    def test_more_than_one_seed_is_rejected(self):
        with patch.object(sys, "argv", ["release-retention.py", "--seed", ident(2), "--seed", ident(3)]), patch.object(m, "execute") as run:
            with self.assertRaises(SystemExit): m.main()
            run.assert_not_called()

    def test_invalid_or_changed_recovery_hold_stops_the_whole_cleanup(self):
        bad = ["not json", json.dumps(["release-x"]), json.dumps({"directories": ["../x"]}), json.dumps({"directories": ["release-missing"]}),
               json.dumps({"directories": [], "extra": 1}), json.dumps({"directories": ["a", "a"]}),
               '{"directories": ["release-00000000000b"], "directories": []}']
        for body in bad:
            with self.subTest(body=body), tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
                root = Path(temporary)
                self.backup(root, 10, ident(2), ident(1)); old = self.backup(root, 11, ident(3), ident(2))
                (root / m.HOLD_FILE).write_text(body)
                with self.assertRaisesRegex(ValueError, "hold"): m.recovery_window(root, [ident(1), ident(2)])
                self.assertTrue(old.exists())
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root = Path(temporary)
            self.backup(root, 10, ident(2), ident(1)); old = self.backup(root, 11, ident(3), ident(2))
            (root / m.HOLD_FILE).write_text(json.dumps({"directories": []}))
            window = m.recovery_window(root, [ident(1), ident(2)])
            self.assertEqual([p["directory"] for p in window["remove"]], [old.name])
            (root / m.HOLD_FILE).write_text(json.dumps({"directories": [old.name]}))  # held after planning
            with self.assertRaisesRegex(RuntimeError, "hold changed"): m.remove_expired_recovery(root, window, root / "never.json")
            self.assertTrue(old.exists()); self.assertFalse((root / "never.json").exists())

    def test_missing_rollback_recovery_point_aborts_before_any_deletion(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "backups"; root.mkdir()
            # Only an older release's point exists; the one rollback kept (ident 2) has none.
            self.backup(root, 11, ident(3), ident(2))
            old = self.backup(root, 12, ident(5), ident(3))
            args = argparse.Namespace(apply=True, automatic=False, seed=[ident(2), ident(3)], state_dir=temporary, backup_dir=str(root))
            with patch.object(m, "inventory", return_value=fixture()), patch.object(m, "health", return_value="a" * 12), patch.object(m.time, "time", return_value=NOW), patch.object(m, "quality_blockers", return_value=[]), patch.object(m, "retry_pending"), patch.object(m, "docker", side_effect=lambda *args: args[-1]) as docker:
                with self.assertRaisesRegex(ValueError, "Necessary rollback"): m.execute(args)
            self.assertTrue(old.exists())
            self.assertTrue(all(call.args[:2] == ("image", "inspect") for call in docker.call_args_list))
            self.assertEqual(json.loads((Path(temporary) / "state.json").read_text())["history"], [ident(1)])

    def test_hash_symlink_failed_and_unmapped_points_are_kept_explicitly(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
            root = Path(temporary)
            self.backup(root, 10, ident(2), ident(1)); self.backup(root, 11, ident(3), ident(2))
            for suffix, failure in [(12, "hash"), (13, "symlink"), (14, "failed"), (15, "persistent")]:
                item = self.backup(root, suffix, ident(5), ident(6), persistent=failure == "persistent")
                if failure == "hash": (item / "database.dump").write_bytes(b"changed")
                if failure == "symlink":
                    (item / "web-program.tar.gz").unlink(); (item / "web-program.tar.gz").symlink_to(root / "outside")
                if failure == "failed": (item / "health.json").write_text('{"ok":false}')
                if failure == "persistent": (item / "persistent-files.tar.gz").unlink()
            (root / "program-retention-legacy").mkdir()
            window = m.recovery_window(root, [ident(1), ident(2), ident(3)])
            self.assertEqual(window["remove"], [])
            self.assertEqual(len(window["retained_uncertain"]), 5)

    def test_changed_retained_input_or_late_inventory_blocks_the_whole_delete_plan(self):
        for change in ["required-dump", "late-directory"]:
            with self.subTest(change=change), tempfile.TemporaryDirectory() as temporary, patch.object(m, "docker", side_effect=lambda *args: args[-1]):
                root = Path(temporary)
                first = self.backup(root, 10, ident(2), ident(1)); self.backup(root, 11, ident(3), ident(2))
                old = self.backup(root, 12, ident(5), ident(3))
                window = m.recovery_window(root, [ident(1), ident(2), ident(3)])
                if change == "required-dump": (first / "database.dump").write_bytes(b"changed")
                else: (root / "release-unexpected").mkdir()
                with self.assertRaises(RuntimeError): m.remove_expired_recovery(root, window, root / "never-written.json")
                self.assertTrue(old.exists()); self.assertFalse((root / "never-written.json").exists())

    def test_old_latest_tag_has_no_special_exemption_but_current_latest_remains_protected(self):
        containers, images = fixture()
        result = m.plan(containers, images, [], [ident(2), ident(3)], NOW)
        self.assertIn(ident(4), {x["id"] for x in result["candidates"]})
        images[ident(1)]["tags"].append("amp-app:latest")
        self.assertNotIn(ident(1), {x["id"] for x in m.plan(containers, images, [], [ident(2), ident(3)], NOW)["candidates"]})

    def test_missing_image_requires_a_verified_overlay_recipe_and_protects_its_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            release = root / "release-123456789abc"
            release.mkdir()
            original = release / "previous-image.txt"
            original.write_text(ident(5))
            missing = m.subprocess.CalledProcessError(1, ["docker", "image", "inspect"])
            with patch.object(m, "docker", side_effect=missing), patch.object(m, "RecoveryBindings") as factory:
                factory.return_value.resolve.return_value = ident(6)
                references, blocked = m.backup_references(root)
                self.assertEqual(references, {"release-123456789abc/previous-image.txt": ident(6)})
                self.assertEqual(blocked, [])
                factory.return_value.resolve.assert_called_once_with(ident(5), "release-123456789abc")
                self.assertEqual(original.read_text(), ident(5))
                containers, images = fixture()
                result = m.plan(containers, images, [], [ident(2), ident(3)], NOW, backup_images=references.values())
                self.assertNotIn(ident(6), {item["id"] for item in result["candidates"]})
                factory.return_value.resolve.side_effect = ValueError("Unproved recovery")
                self.assertTrue(m.backup_references(root)[1])
                second = root / "release-23456789abcd"
                second.mkdir()
                (second / "previous-image.txt").write_text(ident(5))
                def resolve(image, snapshot):
                    if snapshot == release.name:
                        return ident(6)
                    raise ValueError("This snapshot has no restore proof")
                factory.return_value.resolve.side_effect = resolve
                references, blocked = m.backup_references(root)
                self.assertEqual(references["release-123456789abc/previous-image.txt"], ident(6))
                self.assertTrue(any(second.name in message for message in blocked))

    def test_container_config_digest_resolves_to_manifest_digest(self):
        container = {"image": ident(1), "name": "/amp-web-1"}
        image = {"id": ident(4), "tags": ["amp-app:latest"]}
        def docker(*args):
            if args[0] == "ps": return "container-id"
            if args[0] == "inspect": return json.dumps(container)
            if args[:2] == ("image", "ls"): return ident(4)
            if args[3] == "{{.Id}}": return ident(4)
            return json.dumps(image)
        with patch.object(m, "docker", side_effect=docker):
            containers, images = m.inventory()
        self.assertEqual(containers[0]["image"], ident(4))
        self.assertIn(containers[0]["image"], images)

    def test_protects_running_rollback_other_and_stopped(self):
        containers, images = fixture()
        containers.append({"name": "/amp-setup-1", "image": ident(7), "running": False})
        result = m.plan(containers, images, [], [ident(2), ident(3)], NOW)
        # One rollback is kept (TASK-0792): the second-oldest release (ident 3) is no longer protected.
        self.assertEqual({x["id"] for x in result["candidates"]}, {ident(3), ident(4), ident(5), ident(6)})
        images[ident(5)]["tags"].append("other-project:hold")
        self.assertNotIn(ident(5), {x["id"] for x in m.plan(containers, images, [], [ident(2), ident(3)], NOW)["candidates"]})

    def test_untagged_cleanup_requires_recorded_ownership_and_preserves_backup_references(self):
        containers, images = fixture()
        managed = m.provenance(images, {})
        for index in [5, 6, 8]: images[ident(index)]["tags"] = []
        result = m.plan(containers, images, [], [ident(2), ident(3)], NOW, managed, [ident(6)])
        self.assertIn(ident(5), {x["id"] for x in result["candidates"]})
        self.assertNotIn(ident(6), {x["id"] for x in result["candidates"]})
        self.assertNotIn(ident(8), {x["id"] for x in result["candidates"]})
        self.assertEqual(m.provenance(images, managed)[ident(5)], ["amp-release:release5"])
        images[ident(5)]["tags"] = ["unrelated:keep"]
        self.assertNotIn(ident(5), {x["id"] for x in m.plan(containers, images, [], [ident(2), ident(3)], NOW, managed)["candidates"]})

    def test_backup_predecessor_alias_resolves_and_unmapped_snapshot_blocks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            release = root / "release-target"
            release.mkdir()
            (release / "previous-image.txt").write_text(ident(5))
            with patch.object(m, "docker", return_value=ident(6)):
                references, blocked = m.backup_references(root)
                self.assertEqual(references, {"release-target/previous-image.txt": ident(6)})
                self.assertEqual(blocked, [])
                (release / "candidate-image.txt").symlink_to(root / "missing")
                self.assertTrue(m.backup_references(root)[1])
                snapshot = root / "program-retention-old"
                snapshot.mkdir()
                self.assertTrue(m.backup_references(root)[1])
                (release / "previous-image.txt").write_text("not an image ID")
                self.assertEqual(m.backup_references(root)[0], {})
                overlays = [{"container": name[1:], "archive": name[1:] + "-program.tar.gz", "sha256": "a" * 64, "bytes": 1} for name in m.APP_NAMES]
                for item in overlays: (snapshot / item["archive"]).write_bytes(b"x")
                (snapshot / "current-image.oci.tar").write_bytes(b"x")
                (snapshot / "manifest.json").write_text(json.dumps({"current_image": ident(7), "runtime_manifest": ident(8), "program_overlays": overlays}))
                references = m.program_references(snapshot)
                self.assertEqual(set(references.values()), {ident(7), ident(8)})
                self.assertEqual(len(references), 6)
                (snapshot / overlays[0]["archive"]).unlink()
                with self.assertRaises(ValueError): m.program_references(snapshot)

    def test_quality_record_requires_accepted_exact_release_and_timestamp(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "quality.json"
            self.assertTrue(m.quality_blockers("a" * 12, path))
            for status, sha, at, blocked in [("pending", "a" * 40, "2026-10-10T00:00:00Z", True),
                    ("accepted", "b" * 40, "2026-10-10T00:00:00Z", True), ("accepted", "a" * 40, "invalid", True),
                    ("accepted", "a" * 40, "2026-10-10T00:00:00Z", False)]:
                path.write_text(json.dumps({"status": status, "sha": sha, "at": at}))
                self.assertEqual(bool(m.quality_blockers("a" * 12, path)), blocked)

    def test_rotates_only_after_new_current_and_protects_recent_staging(self):
        containers, images = fixture()
        for item in containers:
            if item["name"] in m.APP_NAMES:
                item["image"] = ident(6)
        images[ident(5)]["created"] = "2026-10-12T11:00:00Z"
        result = m.plan(containers, images, [ident(1), ident(2), ident(3)], [], NOW)
        self.assertEqual(result["history"], [ident(6), ident(1)])
        self.assertNotIn(ident(5), {x["id"] for x in result["candidates"]})

    def test_unhealthy_mixed_recent_and_missing_rollback_fail_closed(self):
        for kind in ["missing", "mixed", "stopped", "recent", "no-rollback", "lost-rollback"]:
            with self.subTest(kind=kind):
                containers, images = fixture()
                seeds = [ident(2), ident(3)]
                if kind == "missing": containers.pop(0)
                if kind == "mixed": containers[0]["image"] = ident(7)
                if kind == "stopped": containers[0]["running"] = False
                if kind == "recent": containers[0]["started"] = m.dt.datetime.fromtimestamp(NOW - 10, m.dt.timezone.utc).isoformat()
                if kind == "no-rollback": seeds = []
                if kind == "lost-rollback": del images[ident(2)]
                with self.assertRaises(RuntimeError): m.plan(containers, images, [], seeds, NOW)

    def test_unified_api_accepts_stopped_legacy_containers_but_preserves_their_images(self):
        containers, images = fixture()
        for item in containers:
            if item["name"] in {"/amp-public-api-1", "/amp-private-api-1"}:
                item["running"] = False
                item["image"] = ident(7)
        containers.append({"name": "/amp-api-1", "image": ident(1), "running": True, "started": "2026-10-10T00:00:00Z"})
        result = m.plan(containers, images, [], [ident(2), ident(3)], NOW)
        self.assertEqual(result["history"], [ident(1), ident(2)])
        self.assertNotIn(ident(7), {x["id"] for x in result["candidates"]})
        for item in containers:
            if item["name"] == "/amp-private-api-1": item["running"] = True
        with self.assertRaises(RuntimeError): m.plan(containers, images, [], [ident(2), ident(3)], NOW)

    def test_unified_api_missing_recent_or_mixed_services_fail_closed(self):
        for kind in ["missing", "mixed", "recent"]:
            with self.subTest(kind=kind):
                containers, images = fixture()
                containers = [x for x in containers if x["name"] not in {"/amp-public-api-1", "/amp-private-api-1"}]
                if kind != "missing":
                    containers.append({"name": "/amp-api-1", "image": ident(7 if kind == "mixed" else 1), "running": True,
                                       "started": m.dt.datetime.fromtimestamp(NOW - 10, m.dt.timezone.utc).isoformat()})
                with self.assertRaises(RuntimeError): m.plan(containers, images, [], [ident(2), ident(3)], NOW)

    def run_execute(self, apply, automatic=False, drift=False, dangling=False, quality_pending=False, ops=None, hook=None, error=None):
        containers, images = fixture()
        # Exactly one delete candidate, to make command-boundary assertions unambiguous.
        del images[ident(3)], images[ident(4)], images[ident(6)], images[ident(7)]
        calls = []
        managed = m.provenance(images, {})
        if dangling: images[ident(5)]["tags"] = []
        def docker(*args):
            calls.append(args)
            if hook: hook(args)
            if args[:2] == ("image", "inspect"): return ident(6) if drift else ident(5)
            if args[:2] == ("image", "rm"):
                if args[-1] == ident(5): del images[ident(5)]
                else: images[ident(5)]["tags"].remove(args[-1])
            return "Total reclaimed space: 1GB"
        with tempfile.TemporaryDirectory() as directory:
            args = argparse.Namespace(apply=apply, automatic=automatic, seed=[ident(2), ident(3)], state_dir=directory, backup_dir=directory + "/backups")
            if automatic or dangling:
                Path(directory, "state.json").write_text(json.dumps({"history": [ident(1), ident(2), ident(3)], "managed_images": managed, "cleaned_at": NOW - 1}))
            with patch.object(m, "inventory", return_value=(containers, images)), patch.object(m, "health", return_value="a" * 12), patch.object(m.time, "time", return_value=NOW), patch.object(m, "docker", side_effect=docker), patch.object(m, "backup_references", return_value=({}, [])), patch.object(m, "quality_blockers", return_value=["pending"] if quality_pending else []), patch.object(m, "recovery_window", return_value={"keep": [], "remove": [], "retained_uncertain": []}) as window, patch.object(m, "recheck_recovery_window"), patch.object(m, "remove_expired_recovery", return_value=[]), \
                    patch.object(m, "OPS", ops) if ops else contextlib.nullcontext():
                if drift or error:
                    with self.assertRaisesRegex(RuntimeError, error or ""): m.execute(args)
                else: m.execute(args)
            state = list(Path(directory).iterdir())
            if not apply and not automatic: self.assertEqual(state, [])
            if apply and not drift and not quality_pending and not error:
                self.assertEqual(json.loads(Path(directory, "state.json").read_text())["managed_images"], managed)
            if quality_pending:
                if apply: self.assertEqual(json.loads(Path(directory, "state.json").read_text())["history"], [ident(1)])
                else: self.assertEqual(state, [])
            if quality_pending or automatic: window.assert_not_called()
        return calls

    def test_dry_run_and_unchanged_automatic_do_not_mutate(self):
        self.assertEqual(self.run_execute(False), [])
        self.assertEqual(self.run_execute(True, automatic=True), [])

    def test_apply_only_removes_exact_old_tag_and_cache(self):
        calls = self.run_execute(True)
        self.assertIn(("image", "rm", "--no-prune", "amp-release:release5"), calls)
        self.assertIn(("builder", "prune", "--all", "--force", "--filter", "until=24h", "--keep-storage", "2GB"), calls)
        self.assertTrue(all(x[0] in {"image", "builder"} for x in calls))
        self.assertTrue(all("--force" not in x for x in calls if x[:2] == ("image", "rm")))

    def test_retagged_candidate_aborts_before_removal(self):
        self.assertFalse(any(x[:2] == ("image", "rm") for x in self.run_execute(True, drift=True)))

    def test_owned_dangling_image_is_removed_by_exact_id_without_force_or_parent_prune(self):
        calls = self.run_execute(True, dangling=True)
        self.assertIn(("image", "rm", "--no-prune", ident(5)), calls)
        self.assertFalse(any("--force" in x for x in calls if x[:2] == ("image", "rm")))

    def test_six_hours_requires_unbroken_observations_for_same_running_release(self):
        containers, _ = fixture()
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "OPS", Path(temporary)):
            sample = Path(temporary) / "samples"
            release = "a" * 12
            for elapsed in range(0, 21601, 900):
                self.assertEqual(m.healthy_interval(sample, release, containers, NOW + elapsed, True), elapsed)
            gate = m.OPS / "release-quality-gate.json"
            m.save(gate, {"status": "pending", "sha": "a" * 40})
            journal = m.OPS / ("release-" + release + "-attempt.json")
            m.save(journal, {"phase": "deployed_origin_verified", "sha": "a" * 40})
            m.save(journal, {"phase": "database_backup", "sha": "a" * 40})
            self.assertFalse(m.accept_healthy_release(release, 21600))
            m.save(journal, {"phase": "deployed_origin_verified", "sha": "a" * 40})
            self.assertFalse(m.accept_healthy_release(release, 21599))
            self.assertTrue(m.accept_healthy_release(release, 21600))
            self.assertEqual(m.quality_blockers(release), [])
            self.assertEqual(m.healthy_interval(sample, release, containers, NOW + 24000, True), 21600)
            containers[0]["started"] = "new boot"
            self.assertEqual(m.healthy_interval(sample, release, containers, NOW + 24900, True), 0)
            self.assertEqual(m.healthy_interval(sample, "b" * 12, containers, NOW + 25800, True), 0)

    def test_pending_quality_never_reclaims_images_or_cache(self):
        self.assertEqual(self.run_execute(True, quality_pending=True), [])
        self.assertEqual(self.run_execute(False, quality_pending=True), [])

    def test_formal_predecessor_observation_handles_rapid_releases_and_rejects_failed_candidates(self):
        script = Path(__file__).with_name("production-release.sh").read_text()
        observation = re.search(r"python3 -B - .*? <<'PYOBSERVE'\n(.*?)\nPYOBSERVE", script, re.S)
        self.assertIsNotNone(observation)
        start = script.index("<<'PYOBSERVE'")
        self.assertLess(script.index('flock -w 5 9'), start)
        self.assertLess(script.index('== "$RELEASE_OLD_IMAGE" ]]'), start)
        self.assertLess(start, script.index('phase import_verified_image'))
        containers, images = fixture()
        for container in containers:
            container["started"] = m.dt.datetime.fromtimestamp(NOW - 1, m.dt.timezone.utc).isoformat()
            if container["name"] in m.APP_NAMES: container["image"] = ident(6)
        with tempfile.TemporaryDirectory() as temporary:
            state_path = Path(temporary) / "state.json"
            state_path.write_text(json.dumps({"history": [ident(1), ident(2), ident(3)], "cleaned_at": NOW - 1}))
            code = observation.group(1).replace('/var/lib/aimine-maintenance/state.json', str(state_path))
            tools = str(Path(__file__).resolve().parent)
            with patch.object(m, "inventory", return_value=(containers, images)), patch.object(m, "health", return_value="a" * 12) as health, \
                    patch.object(m.time, "time", return_value=NOW), patch("runpy.run_path", return_value=m.__dict__), \
                    patch.object(sys, "path", sys.path.copy()), patch.object(sys, "argv", ["-", tools, ident(6), "a" * 12]):
                exec(compile(code, "formal-observe-previous", "exec"), {})
                self.assertEqual(json.loads(state_path.read_text())["history"], [ident(6), ident(1)])
                # A second actual release is observed before the timer/ten-minute cleanup interval.
                for container in containers:
                    if container["name"] in m.APP_NAMES: container["image"] = ident(7)
                sys.argv[2] = ident(7)
                exec(compile(code, "formal-observe-previous", "exec"), {})
                self.assertEqual(json.loads(state_path.read_text())["history"], [ident(7), ident(6)])
                before = state_path.read_bytes()
                sys.argv[2] = ident(8)  # Staged/failed candidate exists, but it is not running.
                with self.assertRaisesRegex(RuntimeError, "predecessor changed"):
                    exec(compile(code, "formal-observe-previous", "exec"), {})
                self.assertEqual(state_path.read_bytes(), before)
                sys.argv[2] = ident(7)
                health.side_effect = RuntimeError("synthetic unhealthy response")
                with self.assertRaisesRegex(RuntimeError, "unhealthy"):
                    exec(compile(code, "formal-observe-previous", "exec"), {})
                self.assertEqual(state_path.read_bytes(), before)
                with self.assertRaises(RuntimeError): m.plan(containers, images, [ident(7), ident(6), ident(1)], [], NOW)

    def test_observation_dry_run_and_symlink_state_do_not_write(self):
        containers, images = fixture()
        with tempfile.TemporaryDirectory() as temporary, patch.object(m, "inventory", return_value=(containers, images)), \
                patch.object(m, "health", return_value="a" * 12), patch.object(m.time, "time", return_value=NOW):
            root = Path(temporary)
            missing = root / "absent" / "state.json"
            m.observe_current(missing, apply=False)
            self.assertFalse(missing.parent.exists())
            target = root / "original.json"; target.write_text('{"history":[]}')
            linked = root / "state.json"; linked.symlink_to(target)
            with self.assertRaisesRegex(RuntimeError, "regular file"): m.observe_current(linked, apply=True)
            self.assertEqual(target.read_text(), '{"history":[]}')

    def approval_plan(self):
        # Real recovery files and plan digest. Only Docker and the live health probes are replaced.
        import io
        from contextlib import redirect_stdout
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        backups = root / "backups"; backups.mkdir()
        ops = root / "ops"; ops.mkdir()
        self.backup(backups, 10, ident(2), ident(1))
        self.backup(backups, 20, ident(3), ident(2))
        expired = self.backup(backups, 30, ident(4), ident(3))
        containers, images = fixture()
        for image in images.values():
            image["created"] = m.dt.datetime.fromtimestamp(NOW, m.dt.timezone.utc).isoformat()
        mocks = [
            patch.object(m, "OPS", ops), patch.object(m, "inventory", return_value=(containers, images)),
            patch.object(m, "health", return_value="a" * 12), patch.object(m.time, "time", return_value=NOW),
            patch.object(m, "docker", side_effect=lambda *cmd: cmd[-1] if cmd[:2] == ("image", "inspect") else ""),
            patch.object(m, "quality_blockers", return_value=[]), patch.object(m, "healthy_interval", return_value=21600),
            patch.object(m, "retry_pending"),
        ]
        for mock in mocks:
            mock.start()
            self.addCleanup(mock.stop)
        state = root / "state.json"
        state.write_text(json.dumps({"history": [ident(1), ident(2), ident(3)]}))

        def run(apply=False, automatic=False):
            output = io.StringIO()
            args = argparse.Namespace(apply=apply, automatic=automatic, seed=[], state_dir=tmp.name, backup_dir=str(backups))
            with redirect_stdout(output):
                m.execute(args)
            return json.loads(output.getvalue().splitlines()[-1])

        return run, ops / "retention-armed", state, expired

    def test_unreviewed_hex_digest_blocks_manual_and_automatic_removal(self):
        run, marker, _, expired = self.approval_plan()
        digest = run()["plan_sha256"]
        for value in (None, "0" * 64):
            if value is not None:
                marker.write_text(value)
            for automatic in (False, True):
                with self.subTest(value=value, automatic=automatic):
                    blocked = run(True, automatic)
                    self.assertEqual(blocked["reason"], "owner_reviewed_dry_run_required")
                    self.assertNotIn("plan_sha256", blocked)
                    self.assertNotIn(digest, json.dumps(blocked))
                    self.assertTrue((expired / "database.dump").is_file())
        marker.write_text(digest)
        self.assertEqual(run(True)["status"], "cleaned")
        self.assertFalse(expired.exists())

    def test_previous_approval_cannot_delete_a_new_recovery_point(self):
        run, marker, state, expired = self.approval_plan()
        approved = run()["plan_sha256"]
        marker.write_text(approved)
        self.assertEqual(run(True, True)["status"], "cleaned")
        self.assertEqual(json.loads(state.read_text())["armed_dry_run"], approved)
        new = self.backup(expired.parent, 40, ident(5), ident(4))
        with patch.object(m.time, "time", return_value=NOW + 86401):
            self.assertNotEqual(run()["plan_sha256"], approved)
            for automatic in (False, True):
                self.assertEqual(run(True, automatic)["reason"], "owner_reviewed_dry_run_required")
                self.assertTrue((new / "database.dump").is_file())

    def test_recovery_checksum_manifest_bytes_bind_approval(self):
        run, marker, _, expired = self.approval_plan()
        first = run()
        marker.write_text(first["plan_sha256"])
        checksum = expired / "backup-sha256.txt"
        # Reordering valid entries preserves every payload and filename while changing the evidence.
        checksum.write_bytes(b"".join(reversed(checksum.read_bytes().splitlines(keepends=True))))
        second = run()
        self.assertEqual(second["expired_recovery"], first["expired_recovery"])
        self.assertNotEqual(second["plan_sha256"], first["plan_sha256"])
        self.assertEqual(run(True, True)["reason"], "owner_reviewed_dry_run_required")
        self.assertTrue((expired / "database.dump").exists())

    def standing(self, ops, raw=None, mode=0o600, **changes):
        """Write the standing authorisation as the operator would; `changes` replaces fields, None drops one."""
        value = {"policy": "live-plus-one-rollback", "keep_releases": m.KEEP_RELEASES, "authorized_at": "2026-10-01T08:00:00Z",
                 "evidence": "https://example.invalid/issues/348#issuecomment-1", **changes}
        path = ops / m.STANDING_FILE
        text = raw if raw is not None else json.dumps({k: v for k, v in value.items() if v is not None})
        path.write_bytes(text if isinstance(text, bytes) else text.encode())
        path.chmod(mode)
        return path

    def test_standing_authorization_cleans_each_new_expired_point_without_a_new_digest(self):
        for automatic in (False, True):
            with self.subTest(automatic=automatic):
                run, marker, state, expired = self.approval_plan()
                granted = self.standing(marker.parent)
                self.assertEqual(run()["authorization"], "standing")
                cleaned = run(True, automatic)
                self.assertEqual((cleaned["status"], cleaned["authorization"]["mode"]), ("cleaned", "standing"))
                self.assertRegex(cleaned["plan_sha256"], "^[0-9a-f]{64}$")
                self.assertFalse(expired.exists())
                self.assertFalse(marker.exists(), "the maintainer never arms itself")
                self.assertNotIn("armed_dry_run", json.loads(state.read_text()), "a standing run leaves no digest behind to reuse")
                record = {"mode": "standing", "file_sha256": m.hashlib.sha256(granted.read_bytes()).hexdigest(), "policy": "live-plus-one-rollback",
                          "keep_releases": m.KEEP_RELEASES, "authorized_at": "2026-10-01T08:00:00Z",
                          "evidence": "https://example.invalid/issues/348#issuecomment-1"}
                self.assertEqual(cleaned["authorization"], record, "the journal line alone shows which file allowed the run")
                evidence = json.loads(next(marker.parent.glob("backup-retention-*.json")).read_text())
                self.assertEqual(evidence["authorization"], {**record, "plan_sha256": cleaned["plan_sha256"]})
                self.assertIn(expired.name, evidence["removed"])
                self.assertEqual(evidence["removed"], cleaned["removed_recovery"])
                last = json.loads((state.parent / "last-result.json").read_text())
                self.assertEqual((last["authorization"]["mode"], last["plan_sha256"]), ("standing", cleaned["plan_sha256"]))
                # The next release leaves another point outside the window: no one has to review a digest for it.
                new = self.backup(expired.parent, 40, ident(5), ident(4))
                again_due = lambda: state.write_text(json.dumps({**json.loads(state.read_text()), "cleaned_at": 0}))  # as a new release does
                again_due()
                again = run(True, automatic)
                self.assertEqual((again["status"], again["removed_recovery"]), ("cleaned", [new.name]))
                self.assertNotEqual(again["plan_sha256"], cleaned["plan_sha256"])
                granted.unlink()
                newest = self.backup(expired.parent, 50, ident(6), ident(5))
                again_due()
                self.assertEqual(run(True, automatic)["reason"], "owner_reviewed_dry_run_required", "withdrawn: back to one digest per plan")
                self.assertTrue((newest / "database.dump").is_file())

    def test_invalid_standing_authorization_stops_cleanup_even_beside_an_approved_digest(self):
        whole = json.dumps({"policy": "live-plus-one-rollback", "keep_releases": m.KEEP_RELEASES, "authorized_at": "2026-10-01T08:00:00Z",
                            "evidence": "https://example.invalid/x"})
        faults = {
            "another policy": ("policy is not", {"policy": "keep-nothing"}),
            "another count": ("keep_releases", {"keep_releases": m.KEEP_RELEASES + 1}),
            "count as text": ("keep_releases", {"keep_releases": str(m.KEEP_RELEASES)}),
            "count as boolean": ("keep_releases", {"keep_releases": True}),
            "count as a fraction": ("keep_releases", {"keep_releases": float(m.KEEP_RELEASES)}),
            "missing key": ("keys must be exactly", {"evidence": None}),
            "extra key": ("keys must be exactly", {"scope": "everything"}),
            "time without zone": ("authorized_at is not a time with a zone", {"authorized_at": "2026-10-01T08:00:00"}),
            "time in the future": ("in the future", {"authorized_at": "2099-01-01T00:00:00Z"}),
            "time not a time": ("authorized_at is not a time", {"authorized_at": "yesterday"}),
            "time not text": ("authorized_at is not a time", {"authorized_at": 1791000000}),
            "evidence not https": ("evidence", {"evidence": "http://example.invalid/x"}),
            "evidence with a space": ("evidence", {"evidence": "https://example.invalid/ x"}),
            "evidence not text": ("evidence", {"evidence": ["https://example.invalid/x"]}),
            "repeated key": ("unique keys", {"raw": whole.replace('{"policy"', '{"policy": "keep-nothing", "policy"')}),
            "not an object": ("keys must be exactly", {"raw": '["live-plus-one-rollback"]'}),
            "not JSON": ("not a JSON object", {"raw": "live-plus-one-rollback"}),
            "empty": ("not a JSON object", {"raw": ""}),
            "not UTF-8 text": ("not a JSON object", {"raw": whole.encode().replace(b"x", b"\xff")}),
            "too large": ("larger than 4096 bytes", {"raw": whole + " " * 4096}),
            "group writable": ("writable by group or others", {"mode": 0o620}),
            "world writable": ("writable by group or others", {"mode": 0o602}),
        }
        for name, (detail, fault) in faults.items():
            with self.subTest(fault=name):
                run, marker, _, expired = self.approval_plan()
                self.standing(marker.parent, **fault)
                dry = run()
                self.assertEqual(dry["authorization"], "invalid")
                marker.write_text(dry["plan_sha256"])  # Even the right digest does not stand in for a damaged approval.
                for automatic in (False, True):
                    blocked = run(True, automatic)
                    self.assertEqual((blocked["status"], blocked["reason"]), ("blocked", "standing_authorization_invalid"), blocked)
                    self.assertIn(detail, blocked["detail"])
                    self.assertTrue((expired / "database.dump").is_file())
        for name in ("symlink", "directory", "another owner"):
            with self.subTest(fault=name):
                run, marker, _, expired = self.approval_plan()
                path = marker.parent / m.STANDING_FILE
                if name == "symlink":
                    real = self.standing(marker.parent)
                    real.rename(marker.parent / "elsewhere.json")
                    path.symlink_to(marker.parent / "elsewhere.json")
                elif name == "directory":
                    path.mkdir()
                else:
                    self.standing(marker.parent)
                with patch.object(m.os, "geteuid", return_value=os.geteuid() + 1) if name == "another owner" else contextlib.nullcontext():
                    marker.write_text(run()["plan_sha256"])
                    for automatic in (False, True):
                        blocked = run(True, automatic)
                        self.assertEqual(blocked["reason"], "standing_authorization_invalid")
                        self.assertIn({"symlink": "not a readable regular file", "directory": "not a regular file", "another owner": "not owned"}[name], blocked["detail"])
                self.assertTrue((expired / "database.dump").is_file())

    def test_standing_authorization_dated_after_its_own_file_never_starts_to_count(self):
        run, marker, _, expired = self.approval_plan()
        granted = self.standing(marker.parent, authorized_at="2026-10-05T00:00:00Z")  # before the test clock, after the file below
        os.utime(granted, (NOW - 30 * 86400, NOW - 30 * 86400))
        blocked = run(True, True)
        self.assertEqual(blocked["reason"], "standing_authorization_invalid")
        self.assertIn("later than the file itself", blocked["detail"])
        os.utime(granted, (NOW, NOW))  # written again, after the moment it names
        self.assertEqual(run(True, True)["status"], "cleaned")
        self.assertFalse(expired.exists())

    def test_invalid_standing_authorization_also_stops_an_apply_that_needs_no_approval(self):
        with tempfile.TemporaryDirectory() as temporary:
            ops = Path(temporary)
            self.standing(ops, policy="keep-nothing")
            import io
            from contextlib import redirect_stdout
            output = io.StringIO()
            with redirect_stdout(output):
                calls = self.run_execute(True, ops=ops)
            self.assertEqual(json.loads(output.getvalue().splitlines()[-1])["reason"], "standing_authorization_invalid")
            self.assertFalse(any(call[:2] in (("image", "rm"), ("builder", "prune"), ("image", "tag")) for call in calls))

    def test_unreadable_digest_file_fails_as_before_when_no_standing_authorization_exists(self):
        run, marker, _, expired = self.approval_plan()
        marker.write_bytes(b"\xff" * 64)
        with self.assertRaises(UnicodeDecodeError):
            run(True, True)
        self.assertTrue((expired / "database.dump").is_file())

    def test_standing_authorization_withdrawn_between_removals_stops_at_once(self):
        # Between two recovery points.
        run, marker, _, expired = self.approval_plan()
        granted = self.standing(marker.parent)
        remove, removed = m.shutil.rmtree, []

        def first_then_withdraw(path, *args, **kwargs):
            remove(path, *args, **kwargs)
            removed.append(Path(path).name)
            granted.unlink(missing_ok=True)

        with patch.object(m.shutil, "rmtree", side_effect=first_then_withdraw) as rmtree:
            rmtree.avoids_symlink_attacks = True
            with self.assertRaisesRegex(RuntimeError, "Standing authorisation changed; stopped"):
                run(True, True)
        self.assertEqual(len(removed), 1)
        self.assertTrue((expired / "database.dump").is_file() or removed == [expired.name])
        left = sorted(p.name for p in expired.parent.iterdir())
        self.assertEqual(len(left), 2, "the point after the withdrawal and the rollback's own point both remain")
        evidence = json.loads(next(marker.parent.glob("backup-retention-*.json")).read_text())
        self.assertEqual((evidence["removed"], evidence["failure"]["reason"]), (removed, "Standing authorisation changed; stopped"))
        # Before the first image, and before the build cache.
        for moment, never in ((("image", "tag"), {("image", "rm"), ("builder", "prune")}), (("image", "rm"), {("builder", "prune")})):
            with self.subTest(moment=moment), tempfile.TemporaryDirectory() as temporary:
                ops = Path(temporary)
                granted = self.standing(ops)
                calls = self.run_execute(True, ops=ops, hook=lambda args: granted.unlink(missing_ok=True) if args[:2] == moment else None,
                                         error="Standing authorisation changed; stopped")
                self.assertTrue(any(call[:2] == moment for call in calls))
                self.assertFalse(any(call[:2] in never for call in calls))

    def test_standing_authorization_lifts_no_other_check(self):
        run, marker, state, expired = self.approval_plan()
        self.standing(marker.parent)
        with patch.object(m, "quality_blockers", return_value=["Current release quality acceptance is pending"]):
            self.assertEqual(run(True, True)["status"], "blocked")
        with patch.object(m, "healthy_interval", return_value=21599):
            self.assertEqual(run(True, True)["status"], "waiting")
        self.assertTrue(expired.exists())
        (expired.parent / m.HOLD_FILE).write_text(json.dumps({"directories": [expired.name]}))
        held = run(True, True)
        self.assertEqual((held["status"], held["retained_held"]), ("cleaned", [expired.name]))
        self.assertNotIn(expired.name, held["removed_recovery"])
        self.assertTrue((expired / "database.dump").is_file(), "a held point stays under a standing authorisation")
        (expired.parent / m.HOLD_FILE).unlink()
        stray = expired.parent / "release-unfinished"
        stray.mkdir()
        (stray / "previous-image.txt").write_text(ident(3))
        state.write_text(json.dumps({**json.loads(state.read_text()), "cleaned_at": 0}))
        kept = run(True, True)
        self.assertEqual((kept["removed_recovery"], kept["retained_uncertain"]), ([expired.name], [stray.name]))
        self.assertTrue(stray.is_dir(), "what cannot be proved complete is kept and reported")
        newest = self.backup(expired.parent, 40, ident(5), ident(4))
        state.write_text(json.dumps({**json.loads(state.read_text()), "cleaned_at": 0}))
        with patch.object(m, "backup_references", return_value=({}, ["Backup image cannot be resolved: x"])):
            with self.assertRaisesRegex(RuntimeError, "must be resolved before cleanup"):
                run(True, True)
        with patch.object(m, "current_release", side_effect=[ident(1), ident(1), ident(1), ident(9)]):
            with self.assertRaisesRegex(RuntimeError, "changed before cleanup"):
                run(True, True)
        self.assertTrue((newest / "database.dump").is_file())

    def test_standing_authorization_withdrawn_or_edited_mid_run_removes_nothing(self):
        for change in ("withdrawn", "edited", "damaged"):
            with self.subTest(change=change):
                run, marker, _, expired = self.approval_plan()
                granted = self.standing(marker.parent)
                recheck = m.recheck_recovery_window
                calls = []

                def late(root, window):
                    recheck(root, window)
                    if not calls:
                        calls.append(1)
                        if change == "withdrawn":
                            granted.unlink()
                        else:
                            self.standing(marker.parent, **({"evidence": "https://example.invalid/other"} if change == "edited" else {"raw": "{"}))

                with patch.object(m, "recheck_recovery_window", side_effect=late):
                    with self.assertRaisesRegex(RuntimeError, "Standing authorisation changed; stopped"):
                        run(True, True)
                self.assertTrue((expired / "database.dump").is_file())
                self.assertEqual(list(marker.parent.glob("backup-retention-*.json")), [])

    def test_a_digest_approval_is_recorded_as_such_and_never_becomes_standing(self):
        run, marker, state, expired = self.approval_plan()
        marker.write_text(run()["plan_sha256"])
        self.assertEqual(run()["authorization"], "plan-required")
        cleaned = run(True, True)
        self.assertEqual((cleaned["status"], cleaned["authorization"]), ("cleaned", {"mode": "plan", "approved": cleaned["plan_sha256"]}))
        evidence = json.loads(next(marker.parent.glob("backup-retention-*.json")).read_text())
        self.assertEqual(evidence["authorization"], {"mode": "plan", "approved": cleaned["plan_sha256"], "plan_sha256": cleaned["plan_sha256"]})
        self.assertEqual(json.loads(state.read_text())["armed_dry_run"], cleaned["plan_sha256"])
        self.assertFalse((marker.parent / m.STANDING_FILE).exists())

    def test_pending_running_release_is_kept_in_the_next_accepted_recovery_window(self):
        containers, images = fixture()
        for container in containers:
            if container["name"] in m.APP_NAMES: container["image"] = ident(6)
        # This test exercises real backup selection/removal, not image/cache reclamation.
        for image in images.values(): image["created"] = m.dt.datetime.fromtimestamp(NOW, m.dt.timezone.utc).isoformat()
        pending, calls = True, []
        def docker(*args):
            calls.append(args)
            return args[-1] if args[:2] == ("image", "inspect") else ""
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            state_path = root / "state.json"
            state_path.write_text(json.dumps({"history": [ident(1), ident(2), ident(3)], "cleaned_at": NOW - 1}))
            args = argparse.Namespace(apply=True, automatic=True, seed=[], state_dir=temporary, backup_dir=str(root / "backups"))
            ops = root / "ops"; ops.mkdir()
            with patch.object(m, "inventory", return_value=(containers, images)), patch.object(m, "health", return_value="a" * 12), \
                    patch.object(m.time, "time", return_value=NOW), patch.object(m, "docker", side_effect=docker), \
                    patch.object(m, "quality_blockers", side_effect=lambda _: ["pending"] if pending else []), \
                    patch.object(m, "healthy_interval", return_value=21600), patch.object(m, "retry_pending"), patch.object(m, "OPS", ops):
                m.execute(args)
                observed = json.loads(state_path.read_text())
                self.assertEqual(observed["history"], [ident(6), ident(1)])
                self.assertEqual(observed["cleaned_at"], 0)
                self.assertEqual(calls, [], "pending only records the healthy observation")
                self.assertFalse(Path(args.backup_dir).exists(), "pending must not require or scan backups")
                backups = Path(args.backup_dir); backups.mkdir()
                ece = self.backup(backups, 70, ident(6), ident(7))
                prior = self.backup(backups, 60, ident(1), ident(6))
                expired = self.backup(backups, 10, ident(2), ident(1))
                original = (ece / "database.dump").read_bytes()
                for container in containers:
                    if container["name"] in m.APP_NAMES: container["image"] = ident(7)
                pending = False
                with patch.object(m, "healthy_interval", return_value=21599), patch.object(m, "recovery_window") as preplan:
                    m.execute(args)
                    preplan.assert_not_called()
                m.execute(args)
                self.assertTrue(expired.exists(), "six hours alone cannot delete a recovery point")
                self.assertFalse(any(call[:2] in (("image", "rm"), ("builder", "prune")) for call in calls))
                from contextlib import redirect_stdout
                import io
                output = io.StringIO()
                with redirect_stdout(output):
                    m.execute(argparse.Namespace(**{**vars(args), "apply": False, "automatic": False}))
                receipt = json.loads(output.getvalue().splitlines()[-1])
                self.assertIn("image_upper_bound_bytes", receipt)
                (ops / "retention-armed").write_text(receipt["plan_sha256"])
                m.execute(args)
                self.assertEqual(json.loads(state_path.read_text())["history"], [ident(7), ident(6)])
                # One rollback (ident 6): its point stays; the point that restored ident 1 is now outside the window.
                self.assertEqual({p.name for p in backups.iterdir()}, {ece.name})
                self.assertEqual((ece / "database.dump").read_bytes(), original)
                self.assertFalse(expired.exists())


if __name__ == "__main__":
    unittest.main()
