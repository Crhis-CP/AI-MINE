#!/usr/bin/env python3
"""Push the image a full main verification exported to ghcr.io unchanged, then read it back (TASK-0760).

The image is not rebuilt: it is the image.tar.gz of the same run's four-file artifact, checked with
release_artifact.verify_bundle first. Layers are compressed on the way up, so the registry's manifest
digest differs from the local export; the config digest (which names every layer's content) must equal the
verified config_id, and the layer list must equal rootfs_layers, or nothing is recorded as published.

No tag moves. Each commit gets its own tag, sha-<commit>, and the comparison image is the nearest first-parent
ancestor that has one, so verifications of two main commits may finish, or be re-run, in any order.
"""
import argparse
import base64
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from release_artifact import file_info, require, verify_bundle

REGISTRY = "ghcr.io"
REPOSITORY = "ghcr.io/crhis-cp/ai-mine"
ANCESTORS = 10  # first-parent ancestors searched for the comparison image
SMALL_FILES = ("source.tar.gz", "verify-receipt.json", "release-manifest.json")
INDEX_TYPES = {"application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"}
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")


def sha256(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


class Registry:
    """skopeo with one 0600 auth file; the token never reaches a command line or the log."""

    def __init__(self, authfile, run=subprocess.run):
        self.authfile, self.run = authfile, run

    def skopeo(self, *args):
        result = self.run(["skopeo", *args[:1], "--authfile", str(self.authfile), *args[1:]], capture_output=True, timeout=1800)
        if result.returncode != 0:
            raise RegistryError(result.stderr.decode(errors="replace").strip().splitlines()[-1:] or ["skopeo failed"])
        return result.stdout

    def raw(self, reference):
        return self.skopeo("inspect", "--retry-times", "3", "--raw", "docker://" + reference)

    def config(self, reference):
        return self.skopeo("inspect", "--retry-times", "3", "--config", "--raw", "docker://" + reference)

    def push_archive(self, archive, reference, digestfile):
        self.skopeo("copy", "--retry-times", "3", "--digestfile", str(digestfile), "docker-archive:" + str(archive), "docker://" + reference)
        return digestfile.read_text().strip()


class RegistryError(Exception):
    def __init__(self, lines):
        super().__init__(" ".join(lines))


def write_authfile(directory, user, token):
    require(user and token, "Registry user and token required")
    path = Path(directory) / "auth.json"
    auth = base64.b64encode(f"{user}:{token}".encode()).decode()
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as stream:
        json.dump({"auths": {REGISTRY: {"auth": auth}}}, stream)
    return path


def single_manifest(raw, what):
    manifest = json.loads(raw)
    require(isinstance(manifest, dict) and manifest.get("schemaVersion") == 2, f"{what}: not a v2 manifest")
    require(manifest.get("mediaType") not in INDEX_TYPES and "manifests" not in manifest, f"{what}: an index, not one image")
    require(DIGEST.fullmatch(manifest.get("config", {}).get("digest", "")), f"{what}: no config digest")
    layers = manifest.get("layers")
    require(isinstance(layers, list) and layers and all(DIGEST.fullmatch(l.get("digest", "")) and type(l.get("size")) is int for l in layers),
            f"{what}: bad layer list")
    return manifest


def check_published(registry, repository, digest, expected):
    """Read the pushed image back by digest; it must be the verified config and layers."""
    reference = f"{repository}@{digest}"
    raw = registry.raw(reference)
    require(sha256(raw) == digest, "Registry manifest bytes do not match their digest")
    manifest = single_manifest(raw, "pushed image")
    require(manifest["config"]["digest"] == expected["config_id"], "Registry config is not the verified config")
    config = registry.config(reference)
    require(sha256(config) == expected["config_id"], "Registry config bytes do not match the verified config")
    parsed = json.loads(config)
    require(parsed.get("rootfs", {}).get("diff_ids") == expected["rootfs_layers"], "Registry layers are not the verified layers")
    require(parsed.get("os") == expected["os"] and parsed.get("architecture") == expected["architecture"], "Registry platform mismatch")
    require(len(manifest["layers"]) == len(expected["rootfs_layers"]), "Registry layer count mismatch")
    return manifest


def previous_image(registry, repository, ancestors):
    """The nearest ancestor's image, for the transfer estimate only: never a reason to fail."""
    misses = []
    for sha in ancestors:
        try:
            raw = registry.raw(f"{repository}:sha-{sha}")
            manifest = single_manifest(raw, "previous image")
            config = json.loads(registry.config(f"{repository}@{sha256(raw)}"))
            return {"sha": sha, "manifest_digest": sha256(raw), "config_id": manifest["config"]["digest"], "layers": manifest["layers"],
                    "diff_ids": config.get("rootfs", {}).get("diff_ids", [])}, None
        except (RegistryError, ValueError, KeyError, json.JSONDecodeError) as error:
            misses.append(f"{sha[:12]}: {str(error)[:120]}")
    return None, "; ".join(misses)[:600] or "no ancestor commit given"


def transfer_estimate(manifest, diff_ids, previous):
    """What a machine that already holds the previous image downloads: the layer blobs and config it lacks.
    One rule with or without a previous image: no previous image means nothing is held."""
    layers = [{"digest": layer["digest"], "size": layer["size"], "diff_id": diff_id} for layer, diff_id in zip(manifest["layers"], diff_ids)]
    have_blobs = {layer["digest"] for layer in previous["layers"]} if previous else set()
    have_content = set(previous["diff_ids"]) if previous else set()
    new = [layer for layer in layers if layer["digest"] not in have_blobs]
    config_new = previous is None or manifest["config"]["digest"] != previous["config_id"]
    return layers, {
        "total_bytes": sum(layer["size"] for layer in layers) + manifest["config"]["size"],
        "previous": None if previous is None else {"sha": previous["sha"], "manifest_digest": previous["manifest_digest"], "config_id": previous["config_id"]},
        "new_bytes": sum(layer["size"] for layer in new) + (manifest["config"]["size"] if config_new else 0),
        "new_layers": len(new),
        # Same content, different compressed bytes: would also download; reported apart so the cause is visible.
        "same_content_new_blob": sum(1 for layer in new if layer["diff_id"] in have_content),
    }


def expand_image(directory, target):
    """image.tar.gz is gzip restarted per tar member; one gzip reader reads all members back to Docker's tar."""
    with gzip.open(directory / "image.tar.gz", "rb") as source, target.open("xb") as output:
        shutil.copyfileobj(source, output, 1024 * 1024)


def summary_lines(record):
    estimate = record["transfer"]
    mb = lambda n: f"{n / 1_000_000:.1f} MB"
    lines = [
        "### Registry image (TASK-0760)",
        "",
        f"- Pull by digest: `{record['reference']}`",
        f"- Config (= verified image): `{record['config_id']}`",
        f"- Compressed size (layers and config): {mb(estimate['total_bytes'])} in {len(record['layers'])} layers",
    ]
    if estimate["previous"] is None:
        lines.append(f"- No ancestor image to compare, so everything is new: {mb(estimate['new_bytes'])} ({record.get('previous_error')})")
    else:
        lines.append(f"- New for a machine holding ancestor `{estimate['previous']['sha'][:12]}`: "
                     f"{mb(estimate['new_bytes'])}, {estimate['new_layers']} layers "
                     f"({estimate['same_content_new_blob']} of them same content, different compression)")
    lines += ["", "| layer | compressed |", "|---|---:|"]
    lines += [f"| `{layer['digest'][7:19]}` | {mb(layer['size'])} |" for layer in record["layers"]]
    return lines


def publish(directory, sha, tree, manifest_sha256, output, registry, repository=REPOSITORY, workflow=None, ancestors=()):
    manifest = verify_bundle(directory, sha, tree, manifest_sha256)
    expected = manifest["image"]
    require(not output.exists(), "Output directory must be new")
    previous, previous_error = previous_image(registry, repository, ancestors)
    with tempfile.TemporaryDirectory(dir=directory.parent) as temporary:
        archive = Path(temporary) / "image.tar"
        expand_image(directory, archive)
        digest = registry.push_archive(archive, f"{repository}:sha-{sha}", Path(temporary) / "digest")
    require(DIGEST.fullmatch(digest), "skopeo returned no manifest digest")
    pushed = check_published(registry, repository, digest, expected)
    layers, transfer = transfer_estimate(pushed, expected["rootfs_layers"], previous)
    record = {
        "version": 1,
        "sha": sha,
        "tree": tree,
        "release_manifest_sha256": manifest_sha256,
        "repository": repository,
        "tag": f"sha-{sha}",
        "manifest_digest": digest,
        "reference": f"{repository}@{digest}",
        "config_id": expected["config_id"],
        "os": expected["os"],
        "architecture": expected["architecture"],
        "layers": layers,
        "transfer": transfer,
        "previous_error": previous_error,
        "workflow": workflow or {},
    }
    output.mkdir(parents=True)
    for name in SMALL_FILES:
        shutil.copyfile(directory / name, output / name)
    (output / "registry.json").write_text(json.dumps(record, indent=2) + "\n")
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    child = commands.add_parser("publish")
    child.add_argument("--directory", type=Path, required=True, help="the downloaded four-file artifact")
    child.add_argument("--sha", required=True)
    child.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    directory = args.directory.resolve()
    tree = subprocess.check_output(["git", "--no-replace-objects", "rev-parse", f"{args.sha}^{{tree}}"], text=True).strip()
    # The checkout carries ANCESTORS first-parent commits; a shallower history only shortens the search.
    ancestors = subprocess.check_output(["git", "--no-replace-objects", "rev-list", "--first-parent", f"--max-count={ANCESTORS + 1}", args.sha],
                                        text=True).split()[1:]
    # The same run wrote the manifest; its hash is read here, and every other file is checked against it.
    manifest_sha256 = file_info(directory / "release-manifest.json")["sha256"]
    token = os.environ.pop("REGISTRY_TOKEN", "")
    workflow = {key: os.environ.get(env, "") for key, env in [("repository", "GITHUB_REPOSITORY"), ("run_id", "GITHUB_RUN_ID"), ("run_attempt", "GITHUB_RUN_ATTEMPT")]}
    with tempfile.TemporaryDirectory() as private:
        registry = Registry(write_authfile(private, os.environ.get("GITHUB_ACTOR", ""), token))
        del token
        record = publish(directory, args.sha, tree, manifest_sha256, args.output.resolve(), registry, workflow=workflow, ancestors=ancestors)
    lines = summary_lines(record)
    print("\n".join(lines))
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            summary.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
