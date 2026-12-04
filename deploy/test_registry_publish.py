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

    def __init__(self, pushing, tags=None, store=None):
        self.pushing = pushing  # (manifest, config) that a push produces
        self.store = dict(store or {})
        self.tags = dict(tags or {})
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

    def retag(self, source, reference):
        self.calls.append(("retag", reference))
        self.tags[reference.rsplit(":", 1)[1]] = source.rsplit("@", 1)[1]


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


class TransferEstimate(unittest.TestCase):
    def test_no_previous_image_means_everything_is_new(self):
        self.assertEqual(rp.previous_image(FakeRegistry(None), REPO)[0], None)
        manifest, _, expected = image([b"one", b"two"])
        layers, transfer = rp.transfer_estimate(json.loads(manifest), expected["rootfs_layers"], None)
        self.assertEqual((transfer["new_layer_bytes"], transfer["new_layers"], transfer["total_layer_bytes"]), (300, 2, 300))

    def test_only_missing_blobs_and_the_config_are_new(self):
        old_manifest, old_config, _ = image([b"base", b"deps", b"code-1"])
        manifest, config, expected = image([b"base", b"deps", b"code-2"])
        registry = FakeRegistry(None, tags={"main": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        previous, error = rp.previous_image(registry, REPO)
        self.assertIsNone(error)
        _, transfer = rp.transfer_estimate(json.loads(manifest), expected["rootfs_layers"], previous)
        self.assertEqual(transfer["new_layers"], 1)
        self.assertEqual(transfer["new_layer_bytes"], 300 + len(config))
        self.assertEqual(transfer["same_content_new_blob"], 0)

    def test_same_content_with_different_compression_is_counted_apart(self):
        old_manifest, old_config, _ = image([b"base"])
        manifest, _, expected = image([b"base"])
        changed = json.loads(manifest)
        changed["layers"][0]["digest"] = digest(b"other compression")
        registry = FakeRegistry(None, tags={"main": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        _, transfer = rp.transfer_estimate(changed, expected["rootfs_layers"], rp.previous_image(registry, REPO)[0])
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

    def run_publish(self, registry, expected):
        verified = {"image": expected}
        with patch.object(rp, "verify_bundle", return_value=verified) as verify:
            record = rp.publish(self.bundle, SHA, TREE, "c" * 64, self.root / "out", registry, repository=REPO)
        verify.assert_called_once_with(self.bundle, SHA, TREE, "c" * 64)
        return record

    def test_publish_records_the_digest_and_moves_main_after_the_check(self):
        old_manifest, old_config, _ = image([b"base", b"code-1"])
        manifest, config, expected = image([b"base", b"code-2"])
        registry = FakeRegistry((manifest, config), tags={"main": digest(old_manifest)}, store={digest(old_manifest): (old_manifest, old_config)})
        record = self.run_publish(registry, expected)
        self.assertEqual(record["reference"], f"{REPO}@{digest(manifest)}")
        self.assertEqual(record["config_id"], expected["config_id"])
        self.assertEqual(record["transfer"]["new_layers"], 1)
        self.assertEqual(registry.tags["main"], digest(manifest))
        kinds = [kind for kind, _ in registry.calls]
        self.assertLess(kinds.index("push"), kinds.index("retag"))
        self.assertEqual(sorted(p.name for p in (self.root / "out").iterdir()), sorted([*rp.SMALL_FILES, "registry.json"]))
        self.assertEqual(json.loads((self.root / "out/registry.json").read_text())["manifest_digest"], digest(manifest))

    def test_a_wrong_pushed_image_never_moves_main_or_writes_a_record(self):
        manifest, config, _ = image([b"base", b"other"])
        _, _, expected = image([b"base", b"verified"])
        registry = FakeRegistry((manifest, config))
        with self.assertRaises(ValueError):
            self.run_publish(registry, expected)
        self.assertNotIn("main", registry.tags)
        self.assertFalse((self.root / "out").exists())

    def test_first_push_has_no_previous_image(self):
        manifest, config, expected = image([b"base"])
        record = self.run_publish(FakeRegistry((manifest, config)), expected)
        self.assertIsNone(record["transfer"]["previous"])
        self.assertIn("manifest unknown", record["previous_error"])
        self.assertTrue(any("first push" in line or "manifest unknown" in line for line in rp.summary_lines(record)))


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
