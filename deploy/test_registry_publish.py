"""Registry publishing against a fake registry: no network, no Docker, no token in argv (TASK-0760)."""
import gzip
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import urllib.error
import registry_publish as rp

SHA, TREE = "a" * 40, "b" * 40
REPO = "ghcr.io/example/image"


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def image(contents, os_name="linux"):
    diff_ids = [digest(c) for c in contents]
    config = json.dumps({"os": os_name, "architecture": "amd64", "rootfs": {"type": "layers", "diff_ids": diff_ids}}).encode()
    blobs = [digest(b"gz:" + c) for c in contents]
    manifest = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.docker.distribution.manifest.v2+json",
                           "config": {"digest": digest(config), "size": len(config)},
                           "layers": [{"digest": b, "size": 100 * (i + 1)} for i, b in enumerate(blobs)]}).encode()
    expected = {"config_id": digest(config), "rootfs_layers": diff_ids, "os": "linux", "architecture": "amd64"}
    return manifest, config, expected


class FakeRegistry:
    """Holds manifests by digest and tag; push_archive uploads the image it was given."""

    def __init__(self, pushing, tags=None, store=None, tag_list=True):
        self.pushing = pushing  # (manifest, config) that a push produces
        self.store = dict(store or {})
        self.tags = dict(tags or {})
        self.tag_list = tag_list  # False: the tag list cannot be read
        self.calls = []

    def _resolve(self, reference):
        name = reference.rsplit("@", 1)[1] if "@" in reference else self.tags.get(reference.rsplit(":", 1)[1])
        if name not in self.store:
            raise rp.RegistryError(["manifest unknown"])
        return self.store[name]

    def raw(self, reference):
        self.calls.append(("raw", reference))
        return self._resolve(reference)[0]

    def config(self, reference):
        self.calls.append(("config", reference))
        return self._resolve(reference)[1]

    def push_archive(self, archive, reference, digestfile):
        self.calls.append(("push", reference))
        assert archive.read_bytes() == b"docker save tar"
        manifest, config = self.pushing
        self.store[digest(manifest)] = (manifest, config)
        self.tags[reference.rsplit(":", 1)[1]] = digest(manifest)
        return digest(manifest)

    def add_tag(self, source, reference):
        self.calls.append(("add_tag", reference))
        self.tags[reference.rsplit(":", 1)[1]] = source.rsplit("@", 1)[1]

    def list_tags(self, repository):
        self.calls.append(("list_tags", repository))
        if not self.tag_list:
            raise rp.RegistryError(["unauthorized"])
        return list(self.tags)

    def tag(self, sha):
        return self.tags.get(f"sha-{sha}")


def previous(registry, ancestors):
    return rp.previous_image(registry, REPO, ancestors, set(registry.tags))


class CheckPublished(unittest.TestCase):
    def test_verified_image_passes(self):
        manifest, config, expected = image([b"one", b"two"])
        registry = FakeRegistry(None, store={digest(manifest): (manifest, config)})
        self.assertEqual(rp.check_published(registry, REPO, digest(manifest), expected)["config"]["digest"], expected["config_id"])

    def test_other_config_is_refused(self):
        manifest, config, _ = image([b"one", b"two"])
        _, _, other = image([b"one", b"changed"])
        registry = FakeRegistry(None, store={digest(manifest): (manifest, config)})
        with self.assertRaisesRegex(ValueError, "not the verified config"):
            rp.check_published(registry, REPO, digest(manifest), other)

    def test_config_bytes_must_match_their_digest(self):
        manifest, config, expected = image([b"one"])
        registry = FakeRegistry(None, store={digest(manifest): (manifest, config + b" ")})
        with self.assertRaisesRegex(ValueError, "config bytes"):
            rp.check_published(registry, REPO, digest(manifest), expected)

    def test_layer_list_must_match(self):
        manifest, config, expected = image([b"one", b"two"])
        registry = FakeRegistry(None, store={digest(manifest): (manifest, config)})
        with self.assertRaisesRegex(ValueError, "not the verified layers"):
            rp.check_published(registry, REPO, digest(manifest), {**expected, "rootfs_layers": expected["rootfs_layers"][:1]})

    def test_manifest_bytes_must_match_the_digest_pulled(self):
        manifest, config, expected = image([b"one"])
        registry = FakeRegistry(None, store={digest(manifest): (manifest + b"\n", config)})
        with self.assertRaisesRegex(ValueError, "manifest bytes"):
            rp.check_published(registry, REPO, digest(manifest), expected)

    def test_an_index_is_not_one_image(self):
        index = json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": []}).encode()
        with self.assertRaisesRegex(ValueError, "index"):
            rp.single_manifest(index, "x")


PARENT, GRANDPARENT = "1" * 40, "2" * 40


class TransferEstimate(unittest.TestCase):
    def test_no_previous_image_means_everything_is_new_config_included(self):
        self.assertIsNone(previous(FakeRegistry(None), [PARENT])[0])
        manifest, config, expected = image([b"one", b"two"])
        _, transfer = rp.transfer_estimate(json.loads(manifest), expected["rootfs_layers"], None)
        # The same rule as with a previous image: every blob not held, the config included.
        self.assertEqual((transfer["new_bytes"], transfer["new_layers"], transfer["total_bytes"]), (300 + len(config), 2, 300 + len(config)))

    def test_only_missing_blobs_and_the_config_are_new(self):
        old_manifest, old_config, _ = image([b"base", b"deps", b"code-1"])
        manifest, config, expected = image([b"base", b"deps", b"code-2"])
        registry = FakeRegistry(None, tags={f"sha-{PARENT}": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        found, error = previous(registry, [PARENT])
        self.assertIsNone(error)
        _, transfer = rp.transfer_estimate(json.loads(manifest), expected["rootfs_layers"], found)
        self.assertEqual(transfer["new_layers"], 1)
        self.assertEqual(transfer["new_bytes"], 300 + len(config))
        self.assertEqual(transfer["same_content_new_blob"], 0)

    def test_an_identical_image_needs_nothing(self):
        manifest, config, expected = image([b"base", b"code"])
        registry = FakeRegistry(None, tags={f"sha-{PARENT}": digest(manifest)}, store={digest(manifest): (manifest, config)})
        _, transfer = rp.transfer_estimate(json.loads(manifest), expected["rootfs_layers"], previous(registry, [PARENT])[0])
        self.assertEqual((transfer["new_bytes"], transfer["new_layers"]), (0, 0))

    def test_releases_far_apart_the_tag_list_finds_the_nearest_published_ancestor(self):
        old_manifest, old_config, _ = image([b"base"])
        far = [f"{n:040x}" for n in range(1, 60)]
        registry = FakeRegistry(None, tags={f"sha-{far[-1]}": digest(old_manifest), f"release-{far[-1]}": digest(old_manifest)},
                                store={digest(old_manifest): (old_manifest, old_config)})
        found, _ = previous(registry, far)
        self.assertEqual(found["sha"], far[-1])
        self.assertEqual([kind for kind, _ in registry.calls].count("raw"), 1)  # one lookup, not one per ancestor

    def test_the_nearest_published_ancestor_is_used(self):
        old_manifest, old_config, _ = image([b"base"])
        registry = FakeRegistry(None, tags={f"sha-{GRANDPARENT}": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        found, _ = previous(registry, [PARENT, GRANDPARENT])
        self.assertEqual(found["sha"], GRANDPARENT)

    def test_same_content_with_different_compression_is_counted_apart(self):
        old_manifest, old_config, _ = image([b"base"])
        manifest, _, expected = image([b"base"])
        changed = json.loads(manifest)
        changed["layers"][0]["digest"] = digest(b"other compression")
        registry = FakeRegistry(None, tags={f"sha-{PARENT}": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        _, transfer = rp.transfer_estimate(changed, expected["rootfs_layers"], previous(registry, [PARENT])[0])
        self.assertEqual((transfer["new_layers"], transfer["same_content_new_blob"]), (1, 1))


class Publish(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.bundle = self.root / "bundle"
        self.bundle.mkdir()
        with gzip.open(self.bundle / "image.tar.gz", "wb") as f:
            f.write(b"docker save tar")
        for name in rp.SMALL_FILES:
            (self.bundle / name).write_bytes(name.encode())

    def tearDown(self):
        self.tmp.cleanup()

    def run_publish(self, registry, expected, sha=SHA, ancestors=(PARENT,), out="out", run=("100", "1")):
        verified = {"image": expected}
        workflow = {"run_id": run[0], "run_attempt": run[1]}
        with patch.object(rp, "verify_bundle", return_value=verified) as verify:
            record = rp.publish(self.bundle, sha, TREE, "c" * 64, self.root / out, registry, repository=REPO, ancestors=list(ancestors),
                                workflow=workflow)
        verify.assert_called_once_with(self.bundle, sha, TREE, "c" * 64)
        return record

    def test_publish_records_the_digest_under_the_commit_tag(self):
        old_manifest, old_config, _ = image([b"base", b"code-1"])
        manifest, config, expected = image([b"base", b"code-2"])
        registry = FakeRegistry((manifest, config), tags={f"sha-{PARENT}": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        record = self.run_publish(registry, expected)
        self.assertEqual(record["reference"], f"{REPO}@{digest(manifest)}")
        self.assertEqual(record["tag"], f"sha-{SHA}")
        self.assertEqual(registry.tag(SHA), digest(manifest))
        # The push goes to this run attempt's own tag; the commit's tags are added to that manifest afterwards.
        self.assertEqual(registry.calls[[kind for kind, _ in registry.calls].index("push")], ("push", f"{REPO}:build-{SHA}-100-1"))
        self.assertEqual((record["build_tag"], registry.tags[f"build-{SHA}-100-1"]), (f"build-{SHA}-100-1", digest(manifest)))
        self.assertEqual(record["tags"], {"added": [f"sha-{SHA}", f"candidate-{SHA}"], "present": [], "conflicts": []})
        # Pushed the new way (TASK-0771): the same manifest also under candidate-<commit>, read back by that tag;
        # release-<commit> waits until the site is seen running it.
        self.assertEqual((record["candidate_tag"], registry.tags[f"candidate-{SHA}"]), (f"candidate-{SHA}", digest(manifest)))
        self.assertIn(("raw", f"{REPO}:candidate-{SHA}"), registry.calls)
        self.assertNotIn(f"release-{SHA}", registry.tags)
        self.assertEqual(registry.tag(PARENT), digest(old_manifest))
        self.assertEqual(record["config_id"], expected["config_id"])
        self.assertEqual(record["transfer"]["previous"]["sha"], PARENT)
        self.assertEqual(record["transfer"]["new_layers"], 1)
        self.assertEqual(sorted(p.name for p in (self.root / "out").iterdir()), sorted([*rp.SMALL_FILES, "registry.json"]))
        self.assertEqual(json.loads((self.root / "out/registry.json").read_text())["manifest_digest"], digest(manifest))

    def test_an_older_commit_finishing_last_changes_nothing_for_the_newer(self):
        """Two main commits verify at once; the older one (or its re-run) finishes last. No tag is shared or moved."""
        old_manifest, old_config, old_expected = image([b"base", b"code-old"])
        new_manifest, new_config, new_expected = image([b"base", b"code-new"])
        registry = FakeRegistry((new_manifest, new_config))
        newer = self.run_publish(registry, new_expected, sha=PARENT, ancestors=(GRANDPARENT,), out="newer")
        registry.pushing = (old_manifest, old_config)
        older = self.run_publish(registry, old_expected, sha=GRANDPARENT, ancestors=(), out="older")
        self.assertEqual(registry.tag(PARENT), digest(new_manifest))
        self.assertEqual(registry.tag(GRANDPARENT), digest(old_manifest))
        self.assertEqual((newer["manifest_digest"], older["manifest_digest"]), (digest(new_manifest), digest(old_manifest)))
        self.assertEqual([kind for kind, _ in registry.calls if kind in ("push", "add_tag")], ["push", "add_tag", "add_tag"] * 2)
        # The next commit compares with its own parent, whatever finished last.
        registry.pushing = (new_manifest, new_config)
        nxt = self.run_publish(registry, new_expected, sha=SHA, ancestors=(PARENT, GRANDPARENT), out="next")
        self.assertEqual(nxt["transfer"]["previous"]["sha"], PARENT)

    def test_a_wrong_pushed_image_writes_no_record(self):
        manifest, config, _ = image([b"base", b"other"])
        _, _, expected = image([b"base", b"verified"])
        registry = FakeRegistry((manifest, config))
        with self.assertRaises(ValueError):
            self.run_publish(registry, expected)
        self.assertFalse((self.root / "out").exists())

    def test_first_push_has_no_previous_image(self):
        manifest, config, expected = image([b"base"])
        record = self.run_publish(FakeRegistry((manifest, config)), expected)
        self.assertIsNone(record["transfer"]["previous"])
        self.assertIn("no image for any", record["previous_error"])
        self.assertEqual(record["transfer"]["new_bytes"], record["transfer"]["total_bytes"])
        self.assertTrue(any("everything is new" in line for line in rp.summary_lines(record)))

    def test_without_the_tag_list_nothing_is_pushed(self):
        manifest, config, expected = image([b"base"])
        registry = FakeRegistry((manifest, config), tag_list=False)
        with self.assertRaisesRegex(rp.RegistryError, "unauthorized"):
            self.run_publish(registry, expected)
        self.assertNotIn("push", [kind for kind, _ in registry.calls])
        self.assertFalse((self.root / "out").exists())

    def test_a_rerun_of_the_same_commit_moves_no_tag(self):
        """A re-run builds the same image (tags already there) or another one (conflict reported, tags left)."""
        manifest, config, expected = image([b"base", b"code"])
        registry = FakeRegistry((manifest, config))
        self.run_publish(registry, expected, out="first")
        same = self.run_publish(registry, expected, out="same", run=("100", "2"))
        self.assertEqual(same["tags"], {"added": [], "present": [f"sha-{SHA}", f"candidate-{SHA}"], "conflicts": []})
        self.assertEqual(rp.tag_lines(same), [])
        other_manifest, other_config, other_expected = image([b"base", b"code", b"rebuilt"])
        registry.pushing = (other_manifest, other_config)
        other = self.run_publish(registry, other_expected, out="other", run=("101", "1"))
        self.assertEqual(other["tags"]["added"], [])
        self.assertEqual(other["tags"]["conflicts"], [{"tag": f"sha-{SHA}", "existing": digest(manifest), "pushed": digest(other_manifest)},
                                                      {"tag": f"candidate-{SHA}", "existing": digest(manifest), "pushed": digest(other_manifest)}])
        self.assertEqual((registry.tags[f"sha-{SHA}"], registry.tags[f"candidate-{SHA}"]), (digest(manifest), digest(manifest)))
        self.assertEqual(registry.tags[f"build-{SHA}-101-1"], digest(other_manifest))
        self.assertTrue(any("Not moved" in line for line in rp.tag_lines(other)))
        # The same run attempt never pushes twice.
        with self.assertRaisesRegex(ValueError, "already exists"):
            self.run_publish(registry, other_expected, out="again", run=("101", "1"))


def http_error(code):
    return urllib.error.HTTPError("https://api.github.com/x", code, "status", {}, None)


class FakePackages:
    """delete_errors: id -> the error a DELETE raises (the delete is then not done unless `applied`); reads: id -> what
    the reads of that version return or raise in turn, after which a deleted version reads as 404."""

    def __init__(self, versions, refuse=(), reread=None, delete_errors=None, applied=(), reads=None):
        self.list, self.deleted = versions, []
        self.delete_errors = {**{n: http_error(403) for n in refuse}, **(delete_errors or {})}
        self.applied = set(applied)
        self.reads = {n: list(r) for n, r in (reads or {}).items()}
        self.reread = reread or {}  # id -> the version as a second read finds it

    def versions(self):
        return self.list

    def version(self, version_id):
        if self.reads.get(version_id):
            answer = self.reads[version_id].pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        if version_id in self.deleted:
            raise http_error(404)
        return self.reread.get(version_id) or next(v for v in self.list if v["id"] == version_id)

    def delete(self, version_id):
        if version_id in self.applied:
            self.deleted.append(version_id)
        if version_id in self.delete_errors:
            raise self.delete_errors[version_id]
        self.deleted.append(version_id)


def version(number, *tags, name=None):
    return {"id": number, "name": name or f"sha256:{number:064x}", "metadata": {"container": {"tags": list(tags)}}}


OLD_RELEASE = sorted(rp.RELEASED_BEFORE_0771)[0]


class ReleaseTags(unittest.TestCase):
    def registry(self, commits, extra=()):
        store, tags = {}, {}
        for n, commit in enumerate(commits):
            manifest, config, _ = image([b"base", f"code-{n}".encode()])
            store[digest(manifest)] = (manifest, config)
            tags[f"sha-{commit}"] = digest(manifest)
        for tag, commit in extra:
            tags[tag] = tags[f"sha-{commit}"]
        return FakeRegistry(None, tags=tags, store=store)

    def test_the_live_release_is_tagged_only_when_it_names_one_pushed_commit(self):
        live = "1" * 40
        registry = self.registry([live, "2" * 40])
        result = rp.release_tags(registry, REPO, live[:12])
        self.assertEqual((result["tagged"], result["unconfirmed"]), ([live], None))
        self.assertEqual(registry.tags[f"release-{live}"], registry.tags[f"sha-{live}"])
        self.assertIn(("raw", f"{REPO}:release-{live}"), registry.calls, "the new tag is read back")
        again = rp.release_tags(registry, REPO, live[:12])
        self.assertEqual((again["tagged"], again["present"]), ([], [live]), "a tag already there is left as it is")

    def test_an_ambiguous_or_unknown_live_release_tags_nothing(self):
        twins = ["1" * 12 + "a" * 28, "1" * 12 + "b" * 28]
        registry = self.registry(twins)
        result = rp.release_tags(registry, REPO, "1" * 12)
        self.assertEqual(result["tagged"], [])
        self.assertIn("matches 2 pushed commits", result["unconfirmed"])
        result = rp.release_tags(registry, REPO, "9" * 12)
        self.assertIn("matches 0 pushed commits", result["unconfirmed"])
        result = rp.release_tags(registry, REPO, None)
        self.assertEqual(result["unconfirmed"], "the live release is unknown")
        self.assertFalse(any(tag.startswith("release-") for tag in registry.tags))
        self.assertTrue(any("Live release not tagged" in line for line in rp.release_lines(result)))

    def test_commits_released_before_0771_are_tagged_whatever_is_live(self):
        self.assertIn("7f02ed9b35e041a8deaaeebd45e30df5c73b75dc", rp.RELEASED_BEFORE_0771)
        registry = self.registry([OLD_RELEASE, "2" * 40])
        result = rp.release_tags(registry, REPO, None)
        self.assertEqual(result["tagged"], [OLD_RELEASE])
        self.assertEqual(registry.tags[f"release-{OLD_RELEASE}"], registry.tags[f"sha-{OLD_RELEASE}"])
        missing = rp.release_tags(self.registry(["2" * 40]), REPO, None)
        self.assertEqual(missing["missing"], [OLD_RELEASE])

    def test_two_images_of_one_commit_are_not_tagged(self):
        """A re-run built another image of the live commit: which one production imported cannot be told here."""
        live = "1" * 40
        registry = self.registry([live])
        manifest, config, _ = image([b"rebuilt"])
        registry.store[digest(manifest)] = (manifest, config)
        registry.tags[f"build-{live}-101-1"] = digest(manifest)
        result = rp.release_tags(registry, REPO, live[:12])
        self.assertEqual((result["tagged"], [item["commit"] for item in result["ambiguous"]]), ([], [live]))
        self.assertEqual(len(result["ambiguous"][0]["digests"]), 2)
        self.assertNotIn(f"release-{live}", registry.tags)
        self.assertTrue(any("more than one image" in line for line in rp.release_lines(result)))

    def test_a_release_tag_on_another_image_is_reported_not_moved(self):
        live = "1" * 40
        registry = self.registry([live, "2" * 40], extra=[(f"release-{live}", "2" * 40)])
        result = rp.release_tags(registry, REPO, live[:12])
        self.assertEqual([item["commit"] for item in result["failed"]], [live])
        self.assertIn("names", result["failed"][0]["error"])
        self.assertEqual(registry.tags[f"release-{live}"], registry.tags[f"sha-{'2' * 40}"])
        self.assertNotIn("add_tag", [kind for kind, _ in registry.calls])

    def test_a_failure_is_recorded_not_raised(self):
        live = "1" * 40
        registry = self.registry([live])
        registry.add_tag = lambda source, reference: (_ for _ in ()).throw(rp.RegistryError(["denied"]))
        result = rp.release_tags(registry, REPO, live[:12])
        self.assertEqual([item["commit"] for item in result["failed"]], [live])
        self.assertTrue(any("Could not tag 1" in line for line in rp.release_lines(result)))
        registry.tag_list = False
        self.assertIn("unauthorized", rp.release_tags(registry, REPO, live[:12])["unconfirmed"])


class Prune(unittest.TestCase):
    LIVE = "1" * 12

    def test_only_temporary_versions_go(self):
        packages = FakePackages([
            version(1, f"sha-{'1' * 40}"),                      # the live release: kept
            version(2, f"sha-{'2' * 40}"),                      # an earlier merge, never released: deleted
            version(3, f"sha-{'3' * 40}", f"release-{'3' * 40}"),  # a release: kept
            version(4, f"sha-{SHA}"),                           # this commit: kept
            version(5),                                         # untagged: kept
            version(6, f"sha-{'6' * 40}", "latest"),            # any other tag: kept
            version(7, f"sha-{'7' * 40}"),                      # deleted
            version(8, f"sha-{'8' * 40}", f"candidate-{'8' * 40}"),  # pushed the new way, not yet released: kept
            version(9, f"sha-{OLD_RELEASE}"),                   # released before TASK-0771: kept
            version(10, f"sha-{'d' * 40}", f"sha-{'e' * 40}"),  # two never-released merges with one image: deleted
            version(11, f"sha-{'c' * 40}", f"sha-{'1' * 40}"),  # one image, one of its commits live: kept
        ])
        result = rp.prune(packages, SHA, self.LIVE)
        self.assertEqual(packages.deleted, [2, 7, 10])
        self.assertEqual((result["kept"], result["failed"], result["skipped"]), (8, [], None))
        self.assertEqual(result["requests"], 3)
        self.assertTrue(any("Deleted 3 of 3 delete requests, kept 8" in line for line in rp.prune_lines(result)))

    def test_a_version_that_changed_since_the_list_is_kept(self):
        packages = FakePackages(
            [version(2, f"sha-{'2' * 40}"), version(3, f"sha-{'3' * 40}"), version(4, f"sha-{'4' * 40}")],
            reread={2: version(2, f"sha-{'2' * 40}", f"release-{'2' * 40}"), 3: version(3, f"sha-{'3' * 40}", name="sha256:" + "f" * 64)},
        )
        result = rp.prune(packages, SHA, self.LIVE)
        self.assertEqual(packages.deleted, [4])
        self.assertEqual([item["id"] for item in result["changed"]], [2, 3])
        self.assertTrue(any("changed between the list and the delete" in line for line in rp.prune_lines(result)))

    def test_nothing_goes_without_the_live_release(self):
        packages = FakePackages([version(2, f"sha-{'2' * 40}")])
        result = rp.prune(packages, SHA, None)
        self.assertEqual((packages.deleted, result["deleted"]), ([], []))
        self.assertEqual(result["skipped"], "the live release is unknown")
        self.assertTrue(any("Not pruned" in line for line in rp.prune_lines(result)))

    def test_the_limit_counts_requests_sent_and_every_failure_is_recorded(self):
        packages = FakePackages([version(n, f"sha-{n:040x}") for n in range(10, 20)], refuse={11})
        result = rp.prune(packages, SHA, self.LIVE, limit=4)
        # A refused request still counts: four requests, three deletions.
        self.assertEqual((packages.deleted, result["requests"]), ([10, 12, 13], 4))
        self.assertEqual([item["id"] for item in result["failed"]], [11])
        self.assertIn("403", result["failed"][0]["error"])
        self.assertTrue(any("Could not delete 1" in line for line in rp.prune_lines(result)))

    def test_an_unclear_delete_is_settled_by_reading_back(self):
        ids = range(20, 26)
        packages = FakePackages(
            [version(n, f"sha-{n:040x}") for n in ids],
            delete_errors={20: http_error(404), 21: http_error(502), 22: http_error(502), 23: OSError("timed out"), 24: OSError("reset")},
            applied={22},
            # The read before the delete returns the listed version; the read back after it as given.
            reads={21: [version(21, f"sha-{21:040x}"), version(21, f"sha-{21:040x}")],
                   23: [version(23, f"sha-{23:040x}"), http_error(503)],
                   24: [version(24, f"sha-{24:040x}"), OSError("unreachable")]},
        )
        events = []
        result = rp.prune(packages, SHA, self.LIVE, journal=lambda r, event: events.append((event["event"], event["id"])))
        self.assertEqual([item["id"] for item in result["deleted"]], [20, 22, 25])  # 404 on delete; gone on read back
        self.assertEqual([item["id"] for item in result["failed"]], [21])  # still there after a 502
        self.assertIn("still there", result["failed"][0]["error"])
        self.assertEqual([item["id"] for item in result["unknown"]], [23, 24])
        self.assertEqual(result["requests"], 6)
        # Each request is journaled before it is sent and again with its outcome.
        self.assertEqual(events, [e for n, outcome in zip(ids, ["deleted", "failed", "deleted", "unknown", "unknown", "deleted"])
                                  for e in (("deleting", n), (outcome, n))])
        self.assertTrue(any("Outcome unknown for 2" in line for line in rp.prune_lines(result)))

    def test_a_version_that_cannot_be_read_again_is_not_deleted(self):
        packages = FakePackages([version(30, f"sha-{30:040x}")], reads={30: [OSError("unreachable")]})
        result = rp.prune(packages, SHA, self.LIVE)
        self.assertEqual((packages.deleted, result["requests"]), ([], 0))
        self.assertIn("read before delete", result["failed"][0]["error"])

    def test_the_token_goes_in_a_header_and_pages_are_followed(self):
        token = "t-" + "y" * 30
        seen = []

        class Response:
            def __init__(self, body):
                self.body = body

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return self.body

        def opener(request, timeout):
            seen.append((request.get_method(), request.full_url, request.get_header("Authorization")))
            if request.get_method() == "DELETE":
                return Response(b"")
            page = int(request.full_url.rsplit("=", 1)[1])
            return Response(json.dumps([version(n) for n in range(100 if page == 1 else 3)]).encode())
        packages = rp.Packages(token, opener=opener)
        self.assertEqual(len(packages.versions()), 103)
        packages.delete(7)
        self.assertEqual(seen[-1][:2], ("DELETE", "https://api.github.com/users/Crhis-CP/packages/container/ai-mine/versions/7"))
        self.assertTrue(all(auth == "Bearer " + token and token not in url for _, url, auth in seen))


class Credentials(unittest.TestCase):
    def test_token_goes_to_a_private_file_never_to_argv(self):
        token = "t-" + "x" * 30
        with tempfile.TemporaryDirectory() as tmp:
            path = rp.write_authfile(tmp, "actor", token)
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            seen = []
            registry = rp.Registry(path, run=lambda argv, **kw: seen.append(argv) or SimpleNamespace(returncode=0, stdout=b"{}", stderr=b""))
            registry.raw(f"{REPO}:main")
            self.assertTrue(seen and all(token not in arg for argv in seen for arg in argv))
            self.assertIn("--authfile", seen[0])

    def test_missing_token_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(ValueError):
            rp.write_authfile(tmp, "actor", "")

    def test_skopeo_failure_names_its_last_line(self):
        registry = rp.Registry(Path("/nonexistent"), run=lambda argv, **kw: SimpleNamespace(returncode=1, stdout=b"", stderr=b"a\nmanifest unknown\n"))
        with self.assertRaisesRegex(rp.RegistryError, "manifest unknown"):
            registry.raw(f"{REPO}:main")


if __name__ == "__main__":
    unittest.main()
