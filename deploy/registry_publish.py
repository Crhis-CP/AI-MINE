#!/usr/bin/env python3
"""Push the image a full main verification exported to ghcr.io unchanged, then read it back (TASK-0760).

Only for a release (TASK-0771): the job runs when main is verified by hand with publish=true. The image gets the tags
sha-<commit> and candidate-<commit>; release-<commit> is added only once the site is seen running that commit (a later
run reads /api/health), and to the commits released before TASK-0771. Tags are only added, never moved. Afterwards the
versions earlier merges pushed and no release ever used are deleted.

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
import urllib.error
import urllib.request

from release_artifact import file_info, require, verify_bundle

REGISTRY = "ghcr.io"
REPOSITORY = "ghcr.io/crhis-cp/ai-mine"
ANCESTORS = 200  # first-parent ancestors searched for the comparison image, by one tag list (TASK-0771)
HEALTH = "https://aiminingpolicy.com/api/health"
PACKAGE_OWNER, PACKAGE = "Crhis-CP", "ai-mine"
PRUNE_LIMIT = 200  # versions one run may delete
COMMIT_TAG = re.compile(r"sha-([a-f0-9]{40})")
# Commits pushed the old way (a version per merge, tag sha- only) that were then released. Codex checks this list
# against the production release log before TASK-0771 goes live; these get release-<commit> and are never deleted.
RELEASED_BEFORE_0771 = frozenset({"7f02ed9b35e041a8deaaeebd45e30df5c73b75dc"})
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
        try:
            result = self.run(["skopeo", *args[:1], "--authfile", str(self.authfile), *args[1:]], capture_output=True, timeout=1800)
        except subprocess.TimeoutExpired as error:
            raise RegistryError([f"skopeo {args[0]} timed out after {error.timeout} s"]) from None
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

    def add_tag(self, source, reference):
        """One more tag on manifest bytes already pushed: nothing is converted or uploaded again."""
        self.skopeo("copy", "--retry-times", "3", "--preserve-digests", "docker://" + source, "docker://" + reference)

    def list_tags(self, repository):
        return json.loads(self.skopeo("list-tags", "--retry-times", "3", "docker://" + repository))["Tags"]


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


def previous_image(registry, repository, ancestors, tags):
    """The nearest ancestor's image, for the transfer estimate only: never a reason to fail. Releases are far apart
    (TASK-0771), so the nearest of ANCESTORS commits with a tag in the registry's tag list is taken."""
    found = [sha for sha in ancestors if f"sha-{sha}" in tags][:1]
    if not found:
        return None, "no image for any of the nearest ancestor commits"
    sha = found[0]
    try:
        raw = registry.raw(f"{repository}:sha-{sha}")
        manifest = single_manifest(raw, "previous image")
        config = json.loads(registry.config(f"{repository}@{sha256(raw)}"))
        return {"sha": sha, "manifest_digest": sha256(raw), "config_id": manifest["config"]["digest"], "layers": manifest["layers"],
                "diff_ids": config.get("rootfs", {}).get("diff_ids", [])}, None
    except (RegistryError, ValueError, KeyError, json.JSONDecodeError) as error:
        return None, f"{sha[:12]}: {str(error)[:200]}"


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
    # Tags are only added, never moved (TASK-0771): the push goes to a tag of its own for this run attempt, and the
    # commit's tags are added afterwards only where they are missing. A re-run of the same commit can build another
    # manifest; then the commit's existing tags stay where they are and the conflict is reported. Without the tag
    # list nothing can be decided, so nothing is pushed.
    before = set(registry.list_tags(repository))
    previous, previous_error = previous_image(registry, repository, ancestors, before)
    build_tag = f"build-{sha}-{(workflow or {}).get('run_id') or 'local'}-{(workflow or {}).get('run_attempt') or '0'}"
    require(build_tag not in before, f"Tag {build_tag} already exists")
    with tempfile.TemporaryDirectory(dir=directory.parent) as temporary:
        archive = Path(temporary) / "image.tar"
        expand_image(directory, archive)
        digest = registry.push_archive(archive, f"{repository}:{build_tag}", Path(temporary) / "digest")
    require(DIGEST.fullmatch(digest), "skopeo returned no manifest digest")
    pushed = check_published(registry, repository, digest, expected)
    tags = {"added": [], "present": [], "conflicts": []}
    # Pushed the new way, not yet released: release-<commit> waits until the site runs it.
    for tag in (f"sha-{sha}", f"candidate-{sha}"):
        if tag not in before:
            add_tag(registry, repository, digest, tag)
            tags["added"].append(tag)
        elif (existing := sha256(registry.raw(f"{repository}:{tag}"))) == digest:
            tags["present"].append(tag)
        else:
            tags["conflicts"].append({"tag": tag, "existing": existing, "pushed": digest})
    layers, transfer = transfer_estimate(pushed, expected["rootfs_layers"], previous)
    record = {
        "version": 1,
        "sha": sha,
        "tree": tree,
        "release_manifest_sha256": manifest_sha256,
        "repository": repository,
        "tag": f"sha-{sha}",
        "candidate_tag": f"candidate-{sha}",
        "build_tag": build_tag,
        "tags": tags,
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


def add_tag(registry, repository, digest, tag):
    registry.add_tag(f"{repository}@{digest}", f"{repository}:{tag}")
    require(sha256(registry.raw(f"{repository}:{tag}")) == digest, f"Tag {tag} names another manifest")


def commit_digests(registry, repository, tags, commit):
    """Every manifest the registry holds for one commit, by its sha-, candidate- and build- tags."""
    names = [tag for tag in tags if tag in (f"sha-{commit}", f"candidate-{commit}") or tag.startswith(f"build-{commit}-")]
    return {sha256(registry.raw(f"{repository}:{tag}")) for tag in sorted(names)}


def release_tags(registry, repository, live):
    """release-<commit> for the live release when its 12 characters name exactly one pushed commit, and for the
    commits in RELEASED_BEFORE_0771, but only while the registry holds one manifest for that commit: with two builds
    of it, which one the site imported cannot be told from here, so nothing is tagged and it is reported. A tag
    already there is checked against that manifest, never moved; every failure is recorded, none raises."""
    result = {"live": live, "tagged": [], "present": [], "missing": [], "ambiguous": [], "failed": [], "unconfirmed": None}
    try:
        tags = set(registry.list_tags(repository))
    except (RegistryError, ValueError, KeyError, TypeError) as error:
        result["unconfirmed"] = f"tag list: {str(error)[:200]}"
        return result
    commits = {m.group(1) for tag in tags if (m := COMMIT_TAG.fullmatch(tag))}
    wanted = set(RELEASED_BEFORE_0771 & commits)
    result["missing"] = sorted(RELEASED_BEFORE_0771 - commits)
    if live is None:
        result["unconfirmed"] = "the live release is unknown"
    else:
        matches = sorted(commit for commit in commits if commit.startswith(live))
        if len(matches) == 1:
            wanted.add(matches[0])
        else:
            result["unconfirmed"] = f"live release {live} matches {len(matches)} pushed commits"
    for commit in sorted(wanted):
        try:
            digests = commit_digests(registry, repository, tags, commit)
            if len(digests) != 1:
                result["ambiguous"].append({"commit": commit, "digests": sorted(digests)})
                continue
            digest = digests.pop()
            if f"release-{commit}" in tags:
                existing = sha256(registry.raw(f"{repository}:release-{commit}"))
                if existing != digest:
                    result["failed"].append({"commit": commit, "error": f"release-{commit} names {existing}, the commit's image is {digest}"})
                else:
                    result["present"].append(commit)
                continue
            add_tag(registry, repository, digest, f"release-{commit}")
            result["tagged"].append(commit)
        except (RegistryError, ValueError) as error:
            result["failed"].append({"commit": commit, "error": f"{type(error).__name__}: {str(error)[:200]}"})
    return result


class Packages:
    """GitHub's package versions REST API with the job's token, held in memory only."""

    def __init__(self, token, owner=PACKAGE_OWNER, package=PACKAGE, opener=urllib.request.urlopen):
        self.token, self.opener = token, opener
        self.base = f"https://api.github.com/users/{owner}/packages/container/{package}/versions"

    def request(self, url, method="GET"):
        request = urllib.request.Request(url, method=method, headers={
            "Authorization": "Bearer " + self.token, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
        with self.opener(request, timeout=60) as response:
            body = response.read()
        return json.loads(body) if body else None

    def versions(self):
        found, page = [], 1
        while True:
            batch = self.request(f"{self.base}?per_page=100&page={page}")
            require(isinstance(batch, list), "Unexpected package version list")
            found += batch
            if len(batch) < 100:
                return found
            page += 1

    def version(self, version_id):
        return self.request(f"{self.base}/{int(version_id)}")

    def delete(self, version_id):
        self.request(f"{self.base}/{int(version_id)}", method="DELETE")


def live_release(opener=urllib.request.urlopen):
    with opener(urllib.request.Request(HEALTH, headers={"Accept": "application/json"}), timeout=30) as response:
        health = json.loads(response.read())
    require(health.get("ok") is True and re.fullmatch(r"[a-f0-9]{12}", str(health.get("release", ""))), "The live release is unknown")
    return health["release"]


def version_tags(version):
    return list(((version.get("metadata") or {}).get("container") or {}).get("tags") or [])


def temporary_commits(version):
    """The commits of a version only earlier merges pushed: it has tags and every one is sha-<commit> (two merges
    with the same image share a version). None for any other version."""
    tags = version_tags(version)
    commits = [m.group(1) for tag in tags if (m := COMMIT_TAG.fullmatch(tag))]
    return set(commits) if tags and len(commits) == len(tags) else None


def prune(packages, sha, live, limit=PRUNE_LIMIT, journal=lambda result, event: None):
    """Delete the versions earlier merges pushed that no release used (TASK-0771). A version goes only when every tag
    it has is sha-<commit> (the new way always adds candidate- and build-), none of those commits is the live release,
    in RELEASED_BEFORE_0771 or this run's, and the version reads the same again just before the delete. `limit` counts
    delete requests sent, whatever came back. Nothing goes if the live release is unknown. `journal` is told before
    each request and after its outcome (deleted, failed, or unknown when neither the answer nor a read-back settles
    it), so an interrupted run leaves its record behind. Nothing raises."""
    empty = {"deleted": [], "failed": [], "unknown": [], "changed": [], "requests": 0, "kept": None}
    if live is None:
        return {"skipped": "the live release is unknown", **empty}
    try:
        versions = packages.versions()
    except (OSError, ValueError, KeyError, TypeError) as error:
        return {"skipped": f"{type(error).__name__}: {str(error)[:200]}", **empty}
    result = {"skipped": None, "live": live, **empty, "kept": 0}
    for version in versions:
        commits = temporary_commits(version)
        protected = commits is None or any(c.startswith(live) or c in RELEASED_BEFORE_0771 or c == sha for c in commits)
        if protected or result["requests"] >= limit:
            result["kept"] += 1
            continue
        item = {"id": version.get("id"), "digest": version.get("name"), "tags": version_tags(version)}
        try:
            again = packages.version(item["id"])
        except (OSError, ValueError, KeyError, TypeError) as error:
            result["failed"].append({**item, "error": f"read before delete: {type(error).__name__}: {str(error)[:200]}"})
            continue
        if again.get("name") != item["digest"] or sorted(version_tags(again)) != sorted(item["tags"]):
            result["changed"].append(item)
            result["kept"] += 1
            continue
        result["requests"] += 1
        journal(result, {"event": "deleting", **item})
        outcome, error = delete_version(packages, item["id"])
        if error:
            item = {**item, "error": error}
        result[outcome].append(item)
        journal(result, {"event": outcome, **item})
    return result


def delete_version(packages, version_id):
    """deleted, failed or unknown. A refusal (4xx other than 404) failed; any other error is settled by reading the
    version back: gone is deleted, still there failed, unreadable unknown."""
    try:
        packages.delete(version_id)
        return "deleted", None
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return "deleted", None
        if error.code < 500:
            return "failed", f"HTTP {error.code}: {str(error)[:200]}"
        first = f"HTTP {error.code}"
    except (OSError, ValueError) as error:
        first = f"{type(error).__name__}: {str(error)[:200]}"
    try:
        packages.version(version_id)
        return "failed", first + "; the version is still there"
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return "deleted", None
        return "unknown", f"{first}; read back: HTTP {error.code}"
    except (OSError, ValueError) as error:
        return "unknown", f"{first}; read back: {type(error).__name__}: {str(error)[:200]}"


def release_lines(result):
    lines = ["", "### Release tags (TASK-0771)", ""]
    if result["tagged"]:
        lines.append("- Tagged release-: " + ", ".join(f"`{commit[:12]}`" for commit in result["tagged"]))
    if result["present"]:
        lines.append("- Already tagged release-: " + ", ".join(f"`{commit[:12]}`" for commit in result["present"]))
    if result["unconfirmed"]:
        lines.append(f"- Live release not tagged: {result['unconfirmed']}")
    if result["ambiguous"]:
        lines.append("- **Not tagged, more than one image for the commit** (check which one production imported): "
                     + ", ".join(f"`{item['commit'][:12]}` ({len(item['digests'])})" for item in result["ambiguous"]))
    if result["missing"]:
        lines.append("- Released before TASK-0771 but not in the registry: " + ", ".join(f"`{commit[:12]}`" for commit in result["missing"]))
    if result["failed"]:
        lines.append(f"- **Could not tag {len(result['failed'])}**:")
        lines += [f"  - `{item['commit'][:12]}`: {item['error']}" for item in result["failed"]]
    return lines


def prune_lines(result):
    lines = ["", "### Temporary versions (TASK-0771)", ""]
    if result["skipped"]:
        return lines + [f"- Not pruned: {result['skipped']}"]
    lines.append(f"- Deleted {len(result['deleted'])} of {result['requests']} delete requests, kept {result['kept']} (live release `{result['live']}`, every release-, candidate- and build- version and the commits released before TASK-0771 kept)")
    if result["unknown"]:
        lines.append(f"- **Outcome unknown for {len(result['unknown'])}**: " + ", ".join(f"`{item['id']}` ({item['error']})" for item in result["unknown"]))
    if result["changed"]:
        lines.append(f"- Kept {len(result['changed'])} that changed between the list and the delete: " + ", ".join(f"`{item['id']}`" for item in result["changed"]))
    if result["failed"]:
        lines.append(f"- **Could not delete {len(result['failed'])}**:")
        lines += [f"  - `{item['id']}` {', '.join(item['tags'])}: {item['error']}" for item in result["failed"]]
    return lines


def tag_lines(record):
    conflicts = record.get("tags", {}).get("conflicts") or []
    if not conflicts:
        return []
    return ["", "### Tag conflicts (TASK-0771)", "", "- **Not moved**: this run built another image of the same commit; the existing tags stay:"] + [
        f"  - `{item['tag']}` names `{item['existing']}`, this run pushed `{item['pushed']}` (under `{record['build_tag']}`)" for item in conflicts]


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
        record = publish(directory, args.sha, tree, manifest_sha256, args.output.resolve(), registry, workflow=workflow, ancestors=ancestors)
        try:
            live = live_release()
        except (OSError, ValueError, KeyError, TypeError, urllib.error.URLError):
            live = None
        record["release"] = release_tags(registry, REPOSITORY, live)
        record_file = args.output.resolve() / "registry.json"

        def journal(result, event):
            # One line in the job log and the record on disk before and after every delete request.
            print("prune " + json.dumps(event, sort_keys=True), flush=True)
            record["prune"] = result
            record_file.write_text(json.dumps(record, indent=2) + "\n")

        record_file.write_text(json.dumps(record, indent=2) + "\n")
        record["prune"] = prune(Packages(token), args.sha, live, journal=journal)
    del token
    record_file.write_text(json.dumps(record, indent=2) + "\n")
    lines = summary_lines(record) + tag_lines(record) + release_lines(record["release"]) + prune_lines(record["prune"])
    print("\n".join(lines))
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            summary.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
