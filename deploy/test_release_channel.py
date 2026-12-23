import gzip
import json
import sys
import importlib.util
import io
import os
from pathlib import Path
import random
import subprocess
import tarfile
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from release_artifact import encode_image, file_info


def module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + ".py"))
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


class ChannelTests(unittest.TestCase):
    def test_unchanged_layers_match_after_a_moved_member_and_interrupted_copy(self):
        # Use the installed GNU rsync on macOS; the Ubuntu runner already ships it on PATH.
        rsync = "/opt/homebrew/bin/rsync" if Path("/opt/homebrew/bin/rsync").exists() else "rsync"
        rng = random.Random(731)
        fixed = b"".join(rng.randbytes(n) * 15 for n in (1536, 227, 1250, 256, 1025) * 40)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for version, delta in [("basis", b"x"), ("candidate", b"new" * 2700)]:
                directory = root / version
                directory.mkdir()
                raw = directory / "image.tar"
                with tarfile.open(raw, "w") as archive:
                    for name, body in [("change", delta), ("fixed-production-layer", fixed)]:
                        header = tarfile.TarInfo(name)
                        header.size = len(body)
                        archive.addfile(header, io.BytesIO(body))
                with (directory / "image.tar.gz").open("xb") as out:
                    encode_image(lambda: raw.open("rb"), out, raw.stat().st_size)
                self.assertEqual(gzip.decompress((directory / "image.tar.gz").read_bytes()), raw.read_bytes())
                with (directory / "single.gz").open("wb") as target:
                    with gzip.GzipFile(filename="", mode="wb", fileobj=target, compresslevel=1, mtime=0) as zipped:
                        zipped.write(raw.read_bytes())
            dst = root / "files"
            dst.mkdir()
            candidate = root / "candidate/image.tar.gz"
            args = [rsync, "--no-whole-file", "--checksum", "--partial-dir=.rsync-partial", "--stats",
                    "--copy-dest=" + str(root / "basis"), str(candidate), str(dst) + "/"]
            stats = subprocess.check_output(args, text=True, env={**os.environ, "LC_ALL": "C"})
            literal = next(line for line in stats.splitlines() if line.startswith("Literal data:"))
            self.assertLess(int(literal.split()[2].replace(",", "")), candidate.stat().st_size // 5)
            single = candidate.with_name("single.gz")
            control = subprocess.check_output([*args[:-2], str(single), args[-1]], text=True, env={**os.environ, "LC_ALL": "C"})
            control_literal = next(line for line in control.splitlines() if line.startswith("Literal data:"))
            self.assertGreater(int(control_literal.split()[2].replace(",", "")), single.stat().st_size // 5)
            work = dst / ".rsync-partial"
            work.mkdir(exist_ok=True)
            (dst / candidate.name).rename(work / candidate.name)
            with (work / candidate.name).open("r+b") as out:
                out.truncate(candidate.stat().st_size // 2)
            subprocess.run(args, check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(file_info(candidate), file_info(dst / candidate.name))

    def test_wrapper_requires_and_forwards_scoring_confirmation(self):
        source = Path(__file__).with_name("release-one.sh").read_text()
        block = source[source.index("confirmation=${7:-}") :].split("\nREMOTE", 1)[0]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ("live", "candidate"):
                directory = root / name / "industry"
                (directory / "prompts").mkdir(parents=True)
                (directory / "prompts/score").write_text("same")
                (directory / "selection.ts").write_text("same")
                layout = directory.parent / "packages/backend/src/editorial/analysis-layout.ts"
                layout.parent.mkdir(parents=True)
                layout.write_text("same")
            env = root / "live/.env"
            env.write_text("UNRELATED=fixture-only\n")
            (root / "candidate/selection_env.py").write_bytes(Path(__file__).with_name("selection_env.py").read_bytes())
            deploy = root / "candidate/deploy"; deploy.mkdir()
            (deploy / "production-release.sh").write_text('printf "%s\\n" "$@"')
            script = 'set -eu; sha=A; slot=B; source=C; manifest=D; tree=E; tools=$1\n' + block.replace("/opt/aimine/", str(root / "live") + "/")
            def run(*confirmation):
                return subprocess.run(["bash", "-c", script, "test", str(root / "candidate"), "2", "3", "4", "5", "6", *confirmation],
                                      capture_output=True, text=True)
            unchanged = run()
            self.assertEqual(unchanged.returncode, 0, unchanged.stderr)
            for changed in (root / "candidate/industry/prompts/score", root / "candidate/industry/selection.ts",
                            root / "candidate/packages/backend/src/editorial/analysis-layout.ts"):
                changed.write_text("changed")
                self.assertNotEqual(run().returncode, 0)
                result = run("fixture-version")
                self.assertEqual(result.returncode, 0)
                self.assertEqual(result.stdout.splitlines()[-2:], ["--selection-confirmed-version", "fixture-version"])
                changed.write_text("same")
            live = "selection-score-shared@0123456789+weights@9876543210"
            env.write_text(f"export SELECTION_CONFIRMED_VERSION='{live}' # current policy\n")
            (root / "candidate/packages/backend/src/editorial/analysis-layout.ts").write_text("new recipe")
            inherited = run()
            self.assertEqual(inherited.returncode, 0, inherited.stderr)
            self.assertEqual(inherited.stdout.splitlines()[-2:], ["--selection-confirmed-version", live])
            self.assertEqual(run("explicit").stdout.splitlines()[-1], "explicit")
            for invalid in ("SELECTION_CONFIRMED_VERSION=x", f"SELECTION_CONFIRMED_VERSION={live}\nSELECTION_CONFIRMED_VERSION="):
                env.write_text(invalid)
                self.assertNotEqual(run().returncode, 0)

    def test_fetch_rejects_other_branches_events_repositories_and_artifact_names(self):
        f = module("fetch-release")
        sha = "a" * 40
        run = {"head_sha": sha, "head_branch": "main", "event": "push", "conclusion": "success",
               "head_repository": {"full_name": f.REPO}, "id": 1, "run_attempt": 1}
        artifact = {"name": f"verified-release-{sha}-attempt-1", "expired": False}
        for changes, entry in [({"head_branch": "other"}, artifact), ({"event": "pull_request"}, artifact),
                               ({"head_repository": {"full_name": "other/repo"}}, artifact), ({}, {**artifact, "name": "other"})]:
            with self.subTest(changes=changes, entry=entry), patch.object(f, "api", self.fetch_github(f, sha, [{**run, **changes}], {1: [entry]})):
                with self.assertRaisesRegex(ValueError, "No full main|No unexpired four files"):
                    f.fetch(sha, Path("unused"))

    def fetch_github(self, f, sha, runs, artifacts, later_page=False):
        """gh api for fetch-release: runs and, by run id, its artifacts; with later_page, both only on page 2."""
        def paged(path, items, filler):
            page = int(path.rsplit("page=", 1)[1])
            if later_page:
                return [filler(n) for n in range(100)] if page == 1 else items if page == 2 else []
            return items if page == 1 else []

        def api(path):
            if path.startswith("git/commits/"):
                return {"tree": {"sha": "b" * 40}}
            if path.startswith("actions/workflows/"):
                return {"workflow_runs": paged(path, runs, lambda n: {**runs[0], "head_sha": f"{n:040x}", "id": 1000 + n})}
            run_id = int(path.split("/")[2])
            return {"artifacts": paged(path, artifacts.get(run_id, []), lambda n: {"name": f"other-{n}", "expired": False, "id": 2000 + n})}
        return api

    def chosen(self, f, sha, runs, artifacts, run=None, attempt=None, **options):
        """The artifact id fetch-release downloads, or the error raised before."""
        class Chosen(Exception):
            pass

        def download(argv, stdout, check):
            raise Chosen(argv[-1].rsplit("/", 2)[-2])
        with tempfile.TemporaryDirectory() as folder, patch.object(f, "api", self.fetch_github(f, sha, runs, artifacts, **options)), \
                patch.object(f.subprocess, "run", download):
            try:
                f.fetch(sha, Path(folder) / "out", run, attempt)
            except Chosen as chosen:
                return int(str(chosen))

    def fetch_runs(self, f, sha):
        push = {"head_sha": sha, "head_branch": "main", "event": "push", "conclusion": "success", "head_repository": {"full_name": f.REPO},
                "id": 1, "run_attempt": 1, "run_started_at": "2026-12-01T10:00:00Z"}
        a = {**push, "event": "workflow_dispatch", "id": 2, "run_attempt": 1, "run_started_at": "2026-12-08T10:00:00Z"}
        b = {**push, "event": "workflow_dispatch", "id": 3, "run_attempt": 2, "run_started_at": "2026-12-09T10:00:00Z"}

        def art(run, n, kind="verified-release", expired=False):
            return {"name": f"{kind}-{sha}-attempt-{run['run_attempt']}", "expired": expired, "id": n}
        return push, a, b, art

    def test_fetch_takes_the_run_the_layer_route_chose_and_never_another(self):
        """Runs A and B of one commit hold different images; the layer route chose A (TASK-0773)."""
        f = module("fetch-release")
        sha = "a" * 40
        push, a, b, art = self.fetch_runs(f, sha)
        both = {2: [art(a, 20), art(a, 21, "registry-release")], 3: [art(b, 30), art(b, 31, "registry-release")]}
        self.assertEqual(self.chosen(f, sha, [push, a, b], both, run="2", attempt="1"), 20)  # B is newer and published: A all the same
        with self.assertRaisesRegex(ValueError, "missing or expired"):
            self.chosen(f, sha, [push, a, b], {**both, 2: [art(a, 20, expired=True)]}, run="2", attempt="1")
        with self.assertRaisesRegex(ValueError, "not a successful"):
            self.chosen(f, sha, [push, a, b], both, run="2", attempt="2")  # another attempt of A
        with self.assertRaisesRegex(ValueError, "go together"):
            self.chosen(f, sha, [push, a, b], both, run="2")

    def test_fetch_without_a_choice_follows_the_layer_routes_rule(self):
        f = module("fetch-release")
        sha = "a" * 40
        push, a, b, art = self.fetch_runs(f, sha)
        # The newest run that pushed an image, with its own four files.
        self.assertEqual(self.chosen(f, sha, [push, a, b], {1: [art(push, 10)], 2: [art(a, 20), art(a, 21, "registry-release")], 3: [art(b, 30)]}), 20)
        # Its four files expired: nothing, not an older run's image.
        with self.assertRaisesRegex(ValueError, "which pushed this commit's image"):
            self.chosen(f, sha, [push, a], {1: [art(push, 10)], 2: [art(a, 20, expired=True), art(a, 21, "registry-release")]})
        # Nothing pushed: only a push of main; a run by hand that pushed nothing is never used.
        self.assertEqual(self.chosen(f, sha, [push, a, b], {1: [art(push, 10)], 2: [art(a, 20)], 3: [art(b, 30)]}), 10)
        with self.assertRaisesRegex(ValueError, "publish=true"):
            self.chosen(f, sha, [push, a], {1: [art(push, 10, expired=True)], 2: [art(a, 20)]})
        # Listed only on the second page, after 100 others.
        self.assertEqual(self.chosen(f, sha, [a], {2: [art(a, 20), art(a, 21, "registry-release")]}, later_page=True), 20)
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            self.chosen(f, sha, [a], {2: [art(a, 20), art(a, 22), art(a, 21, "registry-release")]})

    def test_fetch_takes_a_pushed_image_however_the_jobs_after_the_push_ended(self):
        """The automatic release failed, still runs, or its last job was run again: that is when the manual one is needed (TASK-1051)."""
        f = module("fetch-release")
        sha = "a" * 40
        push, a, _, art = self.fetch_runs(f, sha)
        files = {1: [art(push, 10)], 2: [art(a, 20), art(a, 21, "registry-release")]}
        for state in ({"conclusion": "failure"}, {"conclusion": "cancelled"}, {"conclusion": None}, {"conclusion": "failure", "run_attempt": 3}):
            with self.subTest(state=state):
                self.assertEqual(self.chosen(f, sha, [push, {**a, **state}], files), 20)
                self.assertEqual(self.chosen(f, sha, [push, {**a, **state}], files, run="2", attempt="1"), 20)
        # Run again as a whole: the last attempt that pushed one.
        again = {**a, "run_attempt": 2, "conclusion": "failure"}
        self.assertEqual(self.chosen(f, sha, [again], {2: [*files[2], art(again, 22), art(again, 23, "registry-release")]}), 22)
        # Nothing pushed: only a push of main that is green counts.
        for run in ({**push, "conclusion": "failure"}, {**a, "conclusion": "failure"}, {**push, "conclusion": None}):
            with self.subTest(run=run), self.assertRaisesRegex(ValueError, "publish=true"):
                self.chosen(f, sha, [run], {run["id"]: [art(run, 10)]})
            with self.subTest(run=run), self.assertRaisesRegex(ValueError, "not a successful"):
                self.chosen(f, sha, [run], {run["id"]: [art(run, 10)]}, run=str(run["id"]), attempt="1")

    def test_fetch_reads_exactly_the_last_page_and_refuses_one_more(self):
        f = module("fetch-release")

        def lister(total):
            return lambda path: {"artifacts": [{}] * max(0, min(100, total - 100 * (int(path.rsplit("=", 1)[1]) - 1)))}
        self.assertEqual(len(f.listed(lister(300), "actions/runs/1/artifacts", "artifacts", pages=3)), 300)
        with self.assertRaisesRegex(ValueError, "More than 300 artifacts"):
            f.listed(lister(301), "actions/runs/1/artifacts", "artifacts", pages=3)

    def fetch_offline(self, f, sha, run, entry, folder, workflow=None, files=b"v1"):
        """fetch-release with GitHub and the download faked: the artifact's four files hold `files`."""
        manifest = {"workflow": workflow or {"repository": f.REPO, "run_id": str(run["id"]), "run_attempt": str(run["run_attempt"])},
                    "source": {"sha256": "s"}}

        def download(argv, stdout, check):
            with zipfile.ZipFile(stdout.name, "w") as z:
                for name in (*f.FILES.values(), "release-manifest.json"):
                    z.writestr(name, files)

        def verify(directory, sha_, tree, checksum):
            if file_info(directory / "release-manifest.json")["sha256"] != checksum:
                raise ValueError("manifest differs")
            return manifest
        with patch.object(f, "api", self.fetch_github(f, sha, [run], {run["id"]: [entry]})), patch.object(f.subprocess, "run", download), \
                patch.object(f, "unpack", lambda archive, dest, digest: zipfile.ZipFile(archive).extractall(dest)), \
                patch.object(f, "verify_bundle", verify):
            return f.fetch(sha, folder / "out", str(run["id"]), str(run["run_attempt"]))

    def test_fetch_keeps_the_same_files_replaces_others_and_records_the_run(self):
        f = module("fetch-release")
        sha = "a" * 40
        _, a, _, art = self.fetch_runs(f, sha)
        a = {**a, "html_url": "https://example.invalid/2"}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            proof = self.fetch_offline(f, sha, a, {**art(a, 20), "digest": "x"}, root)
            self.assertEqual({k: proof[k] for k in ("run_id", "run_attempt", "event", "bound", "directory")},
                             {"run_id": "2", "run_attempt": "1", "event": "workflow_dispatch", "bound": True, "directory": "new"})
            self.assertIn("manifest_sha256", proof)
            # A retry with the same run keeps the files; one with another run's files (another manifest) replaces them.
            self.assertEqual(self.fetch_offline(f, sha, a, {**art(a, 20), "digest": "x"}, root)["directory"], "reused")
            self.assertEqual(self.fetch_offline(f, sha, a, {**art(a, 20), "digest": "x"}, root, files=b"v2")["directory"], "replaced")
            self.assertEqual((root / "out" / "release-manifest.json").read_bytes(), b"v2")
            (root / "out" / "release-manifest.json").unlink()  # cut off
            (root / "out.replaced-1").mkdir()  # an earlier replacement cut short
            self.assertEqual(self.fetch_offline(f, sha, a, {**art(a, 20), "digest": "x"}, root, files=b"v2")["directory"], "replaced")
            self.assertEqual(sorted(p.name for p in root.iterdir()), ["out"])
            with self.assertRaisesRegex(ValueError, "Manifest workflow does not match"):
                self.fetch_offline(f, sha, a, {**art(a, 20), "digest": "x"}, root, workflow={"repository": f.REPO, "run_id": "1", "run_attempt": "1"})

    def test_transfer_preparation_verification_and_changed_running_release(self):
        t = module("release-transfer")
        old, new, tree, manifest = "a" * 12, "b" * 40, "c" * 40, "d" * 64
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            ops = root / ".ops"; ops.mkdir(); (ops / "release.lock").touch()
            basis = root / "active"; basis.mkdir()
            image = basis / "image.tar.gz"; image.write_bytes(b"verified basis")
            (basis / "release-manifest.json").write_text(json.dumps({"source": {"sha": old + "0" * 28},
                "image": {**file_info(image), "tar_bytes": 1024, "encoding": "gzip-per-member-v1"}}))
            stage = root / ("channel-" + new)
            with patch.object(t, "ROOT", root), patch.object(t, "STAGE", root), patch.object(t, "active_release", return_value=old) as active, \
                    patch.object(t, "DISK_FLOOR", 0), patch.object(t, "verify_bundle") as verify:
                def invoke(phase):
                    with patch.object(sys, "argv", ["transfer", phase, new, tree, manifest, "1024", "--basis", str(basis)]):
                        t.main()
                invoke("prepare")
                self.assertEqual((stage / "basis/image.tar.gz").read_bytes(), image.read_bytes())
                active.return_value = "e" * 12
                with self.assertRaisesRegex(ValueError, "changed during transfer"):
                    invoke("verify")
                verify.assert_not_called()
                active.return_value = old
                invoke("verify")
                verify.assert_called_once_with(stage / "files", new, tree, manifest)
                self.assertTrue(image.is_file())

    def test_transfer_without_a_bundle_of_the_running_release_sends_it_whole(self):
        # The running release came from the layer cache (TASK-0764): its folder has the small files but no image.
        t = module("release-transfer")
        old, new, tree, manifest = "a" * 12, "b" * 40, "c" * 40, "d" * 64
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            ops = root / ".ops"; ops.mkdir(); (ops / "release.lock").touch()
            layered = root / ("channel-" + old + "0" * 28) / "files"; layered.mkdir(parents=True)
            (layered / "release-manifest.json").write_text(json.dumps({"source": {"sha": old + "0" * 28}, "image": {"tar_bytes": 1024}}))
            stage = root / ("channel-" + new)
            with patch.object(t, "ROOT", root), patch.object(t, "STAGE", root), patch.object(t, "active_release", return_value=old), \
                    patch.object(t, "DISK_FLOOR", 0):
                with patch.object(sys, "argv", ["transfer", "prepare", new, tree, manifest, "1024"]):
                    t.main()
                self.assertEqual(list((stage / "basis").iterdir()), [])
                self.assertEqual((stage / "previous").read_text(), old)
                with patch.object(sys, "argv", ["transfer", "prepare", new, tree, manifest, "1024", "--basis", str(layered)]), \
                        self.assertRaisesRegex(ValueError, "Expected regular file"):
                    t.main()

    def test_cache_only_removes_completed_bundles_outside_the_live_and_rollback_versions(self):
        c = module("release-cache")
        shas = [str(n) * 40 for n in range(1, 6)]
        ids = ["sha256:" + str(n) * 64 for n in range(1, 6)]
        for local in (True, False):
            with tempfile.TemporaryDirectory() as d:
                root = Path(d); ops = root / "ops"; ops.mkdir()
                folders = []
                for i, (sha, image) in enumerate(zip(shas, ids)):
                    bundle = root / (("" if local else "channel-") + sha); folders.append(bundle)
                    files = bundle / "files"; files.mkdir(parents=True)
                    for name in c.FILES: (files / name).touch()
                    (files / "release-manifest.json").write_text(json.dumps({"source": {"sha": sha}}))
                    (bundle / "channel-release.json").write_text(json.dumps({"sha": sha, "image": image}))
                    if local:
                        (bundle / "proof.json").touch(); (bundle / "transfer.stats").touch()
                    else:
                        (bundle / "basis").mkdir(); (bundle / "previous").touch()
                    if i:
                        backup = ops / sha; backup.mkdir()
                        (backup / "previous-health.json").write_text(json.dumps({"release": shas[i-1][:12], "ok": True, "db": "ok"}))
                        (backup / "candidate-image.txt").write_text(image)
                        (backup / "previous-image.txt").write_text(ids[i-1])
                        (ops / f"release-{sha[:12]}-attempt.json").write_text(json.dumps({"sha": sha, "phase": "deployed_origin_verified", "backup": str(backup)}))
                (folders[0] / "unknown-file").touch()
                keep = c.protected_history(ops, shas[-1])
                # The live release and one rollback (TASK-0792).
                self.assertEqual(keep, {sha[:12]: image for sha, image in zip(shas[3:], ids[3:])})
                # Before a layer transfer the live release is known only by its 12-character prefix: the same history.
                self.assertEqual(c.protected_history(ops, shas[-1][:12]), keep)
                self.assertEqual(c.protected_history(ops, shas[-1][:11] + "f"), {})
                c.clean(root, shas[-1], keep, local)
                self.assertEqual([f.exists() for f in folders], [True, False, False, True, True])

    def test_fetch_binds_four_names_to_independent_archive_digest(self):
        fetch = module("fetch-release")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            zipped = root / "files.zip"
            with zipfile.ZipFile(zipped, "w") as z:
                for name in (*fetch.FILES.values(), "release-manifest.json"):
                    z.writestr(name, b"test")
            out = root / "out"
            out.mkdir()
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                fetch.unpack(zipped, out, "sha256:" + "0" * 64)
            fetch.unpack(zipped, out, "sha256:" + file_info(zipped)["sha256"])
            self.assertEqual(len(list(out.iterdir())), 4)
