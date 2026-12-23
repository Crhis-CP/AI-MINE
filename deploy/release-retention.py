#!/usr/bin/env python3
"""Dedicated AI-MINE host: retain releases, prune only unused build cache. Dry-run by default."""
import argparse
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import time
import urllib.request
from release_changelog import retry_pending
from recovery_bindings import RecoveryBindings

APP_NAMES = {"/amp-web-1", "/amp-public-api-1", "/amp-private-api-1", "/amp-worker-1"}
UNIFIED_APP_NAMES = {"/amp-web-1", "/amp-api-1", "/amp-worker-1"}
REPOS = {"amp-app", "amp-release", "amp-rollback", "amp-retained"}
IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}\Z")
# The live release and one rollback, with that rollback's recovery point (Owner 2026-12-06, TASK-0792; was two rollbacks).
KEEP_RELEASES = 2
SOCKET = "unix:///var/run/docker.sock"
# Deployment locations and the public host; defaults are the reference production values (DEC-78).
ROOT = os.environ.get("AIMINE_ROOT", "/opt/aimine")
BACKUP_ROOT = os.environ.get("AIMINE_BACKUP_ROOT", "/opt/aimine-backup")
HOST = os.environ.get("AIMINE_HOST", "aiminingpolicy.com")
OPS = Path(ROOT) / ".ops"


def docker(*args):
    return subprocess.check_output(
        ["docker", "--host", SOCKET, *args], text=True, timeout=600,
        env={"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root"},
    ).strip()


def stamp(value):
    # Docker emits nanoseconds; datetime accepts and truncates them to microseconds.
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def inventory():
    ids = docker("ps", "-aq").split()
    fmt = '{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Image}},"running":{{json .State.Running}},"started":{{json .State.StartedAt}}}'
    containers = [json.loads(x) for x in docker("inspect", "--format", fmt, *ids).splitlines()] if ids else []
    # Docker 29/containerd can expose a container's config digest while image ls uses
    # the manifest digest. Resolve through Docker before comparing retention identities.
    canonical = {value: docker("image", "inspect", "--format", "{{.Id}}", value) for value in {x["image"] for x in containers}}
    for item in containers:
        item["image"] = canonical[item["image"]]
    ids = sorted(set(docker("image", "ls", "-aq", "--no-trunc").split()) | {c["image"] for c in containers})
    fmt = '{"id":{{json .Id}},"created":{{json .Created}},"tags":{{json .RepoTags}},"size":{{json .Size}}}'
    images = [json.loads(x) for x in docker("image", "inspect", "--format", fmt, *ids).splitlines()] if ids else []
    return containers, {x["id"]: x for x in images}


def current_release(containers, now, minimum_uptime=600):
    running = {x["name"] for x in containers if x["running"] and x["name"] in APP_NAMES | UNIFIED_APP_NAMES}
    if running == UNIFIED_APP_NAMES:
        expected = UNIFIED_APP_NAMES
    elif running == APP_NAMES:
        expected = APP_NAMES
    else:
        raise RuntimeError("Application topology incomplete or mixed; keep everything")
    apps = [x for x in containers if x["name"] in expected]
    if len({x["image"] for x in apps}) != 1:
        raise RuntimeError("Application services missing or on mixed images; keep everything")
    for service in [*expected, "/amp-db-1", "/amp-caddy-1"]:
        item = next((x for x in containers if x["name"] == service), None)
        if not item or not item["running"] or now - stamp(item["started"]) < minimum_uptime:
            raise RuntimeError("Services are not running steadily for the required interval; keep everything")
    return apps[0]["image"]


def health():
    address = docker("port", "amp-web-1", "3000/tcp")
    match = re.fullmatch(r"127\.0\.0\.1:([0-9]{1,5})", address)
    if not match or not 1 <= int(match[1]) <= 65535:
        raise RuntimeError("Invalid local web endpoint; keep everything")
    request = urllib.request.Request(f"http://{address}/api/health", headers={"Host": HOST})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=10) as response:
        data = json.loads(response.read(4096))
    if data.get("ok") is not True or data.get("db") != "ok":
        raise RuntimeError("Health check failed; keep everything")
    return data.get("release")


def managed_tags(tags):
    return isinstance(tags, list) and bool(tags) and all(isinstance(t, str) and t.split(":", 1)[0] in REPOS for t in tags)


def provenance(images, recorded):
    """Remember exact owned identities before untagging; never adopt arbitrary dangling images."""
    if not isinstance(recorded, dict) or any(not IMAGE_ID.fullmatch(key) or not managed_tags(tags) for key, tags in recorded.items()):
        raise RuntimeError("Invalid managed image provenance; keep everything")
    observed = dict(recorded)
    for key, item in images.items():
        if managed_tags(item["tags"]):
            observed[key] = sorted(set([*observed.get(key, []), *item["tags"]]))
    return observed


def program_references(directory):
    path = directory / "manifest.json"
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
        raise ValueError("Program snapshot manifest unavailable")
    data = json.loads(path.read_text())
    identities = {key: data[key] for key in ["current_image", "runtime_manifest"]}
    if any(not IMAGE_ID.fullmatch(image) for image in identities.values()):
        raise ValueError("Program snapshot image identity invalid")
    # These checks establish the mapping only. The manifest's export_verified flag
    # is not an isolated restore receipt, and no backup payload is removed here.
    archive = directory / "current-image.oci.tar"
    if archive.is_symlink() or not archive.is_file() or archive.stat().st_size == 0:
        raise ValueError("Program snapshot runtime export unavailable")
    overlays = data["program_overlays"]
    names = {"/" + item["container"] for item in overlays}
    if names not in [APP_NAMES, UNIFIED_APP_NAMES] or len(overlays) != len(names):
        raise ValueError("Program snapshot overlay topology incomplete")
    for item in overlays:
        if item["archive"] != item["container"] + "-program.tar.gz" or not re.fullmatch("[0-9a-f]{64}", item["sha256"]):
            raise ValueError("Program snapshot overlay mapping invalid")
        archive = directory / item["archive"]
        if archive.is_symlink() or not archive.is_file() or not isinstance(item["bytes"], int) or item["bytes"] <= 0 or archive.stat().st_size != item["bytes"]:
            raise ValueError("Program snapshot overlay unavailable")
        identities[f"overlay/{item['archive']}"] = data["current_image"]
    return {f"{directory.name}/manifest.json#{key}": image for key, image in identities.items()}


def backup_references(root, excluded=()):
    """Read image identity metadata only; a release directory contains its predecessor."""
    root = Path(root)
    references, blocked = {}, []
    if root.is_symlink() or not root.is_dir():
        return references, ["Backup directory unavailable; recovery references unknown"]
    for directory in sorted(root.iterdir()):
        if directory.name in excluded:
            continue
        if not directory.is_dir() and not directory.is_symlink():
            continue
        if not directory.is_symlink() and directory.name.startswith("program-retention-"):
            try:
                references.update(program_references(directory))
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                blocked.append(f"Unmapped or incomplete program snapshot: {directory.name}")
            continue
        if directory.is_symlink() or not directory.name.startswith("release-"):
            blocked.append(f"Unmapped backup directory: {directory.name}")
            continue
        for name in ["previous-image.txt", "candidate-image.txt"]:
            path = directory / name
            if name == "candidate-image.txt" and not path.exists() and not path.is_symlink():
                continue  # A release can fail before it builds a candidate.
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 128:
                blocked.append(f"Missing or invalid image reference: {directory.name}/{name}")
                continue
            image = path.read_text().strip()
            if not IMAGE_ID.fullmatch(image):
                blocked.append(f"Invalid image identity: {directory.name}/{name}")
                continue
            references[str(path.relative_to(root))] = image
    resolved, direct = {}, {}
    recovery = RecoveryBindings(root, lambda image: docker("image", "inspect", "--format", "{{.Id}}", image))
    for reference, image in references.items():
        try:
            canonical = direct.get(image) or docker("image", "inspect", "--format", "{{.Id}}", image)
            if not IMAGE_ID.fullmatch(canonical):
                raise RuntimeError("Invalid canonical image identity")
            direct[image] = canonical
            resolved[reference] = canonical
        except (subprocess.CalledProcessError, RuntimeError):
            try:
                name = Path(reference).name
                if name == "previous-image.txt":
                    resolved[reference] = recovery.resolve(image, Path(reference).parent.name)
                elif name == "candidate-image.txt":
                    resolved[reference] = recovery.resolve_candidate(image)
                else:
                    raise ValueError("Program snapshots require their original OCI object")
            except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.CalledProcessError):
                blocked.append(f"Backup image cannot be resolved: {reference}: {image}")
    return {path: resolved.get(path, image) for path, image in references.items()}, blocked



def file_signature(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Non-regular recovery file: " + path.name)
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def completed_recovery(directory):
    """Only the existing successful release format; never inspect environment contents."""
    match = re.fullmatch(r"release-([a-f0-9]{12})(?:-[A-Za-z0-9]+)?", directory.name)
    if not match or directory.is_symlink() or not directory.is_dir():
        raise ValueError("Unmapped recovery directory")
    files = {p.name: file_signature(p) for p in directory.iterdir()}
    metadata_names = {"previous-image.txt", "candidate-image.txt", "previous-health.json", "health.json",
                      "backup-sha256.txt", "database-restore-list.txt", "previous-api-services.txt",
                      "disk-before.txt", "disk-after.txt", "previous-quality-gate.json", "recovery-point.json",
                      "persistent-files-list.txt", "resource-samples.jsonl"}
    metadata = {}
    for name in files.keys() & metadata_names:
        if files[name][2] > 16 * 1024 * 1024:
            raise ValueError("Recovery metadata too large: " + name)
        with os.fdopen(os.open(directory / name, os.O_RDONLY | os.O_NOFOLLOW), "r") as stream:
            metadata[name] = stream.read()
    previous, candidate = (metadata[name].strip() for name in ("previous-image.txt", "candidate-image.txt"))
    if not all(IMAGE_ID.fullmatch(value) for value in (previous, candidate)):
        raise ValueError("Invalid recovery image identity")
    old, healthy = (json.loads(metadata[name]) for name in ("previous-health.json", "health.json"))
    # auto_update.py replaces nothing but the image, so the predecessor's image is its whole program, and the
    # predecessor may have been ill: a repair gets in that way (TASK-1050).
    image_only = json.loads(metadata.get("recovery-point.json", "{}")).get("programs") == "image"
    if any(x.get("ok") is not True or x.get("db") != "ok" for x in ([healthy] if image_only else [old, healthy])) or healthy.get("release") != match[1]:
        raise ValueError("Release was not successfully observed; keep failed attempts")
    if not re.fullmatch(r"[a-f0-9]{7,40}", old.get("release", "")):
        raise ValueError("Predecessor release unavailable")
    programs = {name for name in files if name.endswith("-program.tar.gz")}
    roles = programs - {"host-program.tar.gz"}
    if programs if image_only else roles not in [{"api-program.tar.gz", "web-program.tar.gz", "worker-program.tar.gz"},
                                                 {"public-api-program.tar.gz", "private-api-program.tar.gz", "web-program.tar.gz", "worker-program.tar.gz"}]:
        raise ValueError("Incomplete predecessor programs")
    payloads = programs | {"database.dump"}
    if ((not image_only and "host-program.tar.gz" not in programs) or not files.get("environment", [0, 0, 0])[2]
            or not metadata.get("database-restore-list.txt", "").strip()):
        raise ValueError("Incomplete host/database recovery point")
    if "persistent-files.tar.gz" in files:
        payloads.add("persistent-files.tar.gz")
        if "persistent-files-list.txt" not in metadata:
            raise ValueError("Persistent file inventory missing")
    if files.keys() - payloads - metadata_names - {"environment", "environment-before-model-vault"}:
        raise ValueError("Unknown recovery contents; keep for review")
    hashes = {}
    for line in metadata["backup-sha256.txt"].splitlines():
        digest, filename = line.split("  ", 1)
        item = Path(filename)
        if item.parent != directory or item.name in hashes or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Unmapped or duplicate backup checksum")
        hashes[item.name] = digest
    if set(hashes) != payloads:
        raise ValueError("Backup checksum inventory incomplete")
    backup_time_ns, time_basis = files["database.dump"][3], "database.dump.mtime"
    if "recovery-point.json" in metadata:
        point = json.loads(metadata["recovery-point.json"])
        declared = point.get("files", [])
        if (point.get("version") != 1 or point.get("previous_image") != previous or
                point.get("previous_release") != old["release"] or
                not re.fullmatch(match[1] + r"[a-f0-9]{28}", point.get("attempted_release", "")) or
                "persistent-files.tar.gz" not in payloads or len(declared) != len(payloads) or
                {x["file"] for x in declared} != payloads or any(
                    x["sha256"] != hashes[x["file"]] or x["bytes"] != files[x["file"]][2] for x in declared)):
            raise ValueError("Recovery point/database/persistent files disagree")
        recorded_at = point.get("created_at", point.get("at"))
        if recorded_at is not None:
            if not isinstance(recorded_at, str):
                raise ValueError("Recovery timestamp is invalid")
            completed_at = dt.datetime.fromisoformat(recorded_at.replace("Z", "+00:00"))
            if completed_at.utcoffset() is None:
                raise ValueError("Recovery timestamp has no timezone")
            backup_time_ns, time_basis = int(completed_at.timestamp() * 1_000_000_000), "recovery-point.timestamp"
    for name in payloads:
        if not files.get(name, [0, 0, 0])[2]:
            raise ValueError("Empty recovery archive")
        with os.fdopen(os.open(directory / name, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != hashes[name]:
            raise ValueError("Recovery archive checksum mismatch: " + name)
    if files != {p.name: file_signature(p) for p in directory.iterdir()}:
        raise ValueError("Recovery point changed during validation")
    canonical = docker("image", "inspect", "--format", "{{.Id}}", previous)
    if not IMAGE_ID.fullmatch(canonical):
        raise ValueError("Predecessor image is not mapped")
    return {"directory": directory.name, "previous_image": previous, "resolved_previous_image": canonical,
            "candidate_image": candidate, "backup_time_ns": backup_time_ns, "backup_time_basis": time_basis,
            "files": files, "metadata": metadata}


HOLD_FILE = "retention-hold.json"


def unique_keys(pairs):
    """A hand-edited hold with a repeated key would silently keep only the last list."""
    keys = [key for key, _ in pairs]
    if len(set(keys)) != len(keys):
        raise json.JSONDecodeError("Duplicate key", "", 0)
    return dict(pairs)


def read_hold(root):
    """Recovery directories Codex holds outside the window until the Owner authorises that exact directory (TASK-0792).

    A shorter window is not a deletion approval for points that already existed. Absent means no hold; anything else
    that is not exactly {"directories": [existing directory names]} stops the whole cleanup.
    """
    path = Path(root) / HOLD_FILE
    if not path.exists() and not path.is_symlink():
        return []
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
        raise ValueError("Invalid recovery hold file")
    try:
        value = json.loads(path.read_text(), object_pairs_hook=unique_keys)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("Invalid recovery hold file") from error
    names = value.get("directories") if isinstance(value, dict) and set(value) == {"directories"} else None
    if not isinstance(names, list) or not all(isinstance(x, str) and x and "/" not in x and x not in {".", ".."} for x in names) or len(set(names)) != len(names):
        raise ValueError("Invalid recovery hold file")
    missing = [x for x in names if not (Path(root) / x).is_dir() or (Path(root) / x).is_symlink()]
    if missing:
        raise ValueError("Recovery hold names a missing directory: " + ", ".join(missing))
    return sorted(names)


def recovery_window(root, history):
    root = Path(root).absolute()
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Backup root unavailable")
    completed, uncertain = [], []
    hold = read_hold(root)
    names = sorted(p.name for p in root.iterdir())
    for directory in sorted(root.iterdir()):
        if not directory.is_dir() and not directory.is_symlink():
            continue
        try:
            point = completed_recovery(directory)
            completed.append(point)
        except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
            uncertain.append({"directory": directory.name, "reason": str(error)})
    keep = []
    for image in history[1:]:
        matches = [point for point in completed if point["resolved_previous_image"] == image]
        if not matches:
            raise ValueError("Necessary rollback recovery point missing or incomplete: " + image)
        # Only compare dates after proving the same predecessor and complete matching recovery files.
        keep.append(max(matches, key=lambda point: (point["backup_time_ns"], point["files"]["database.dump"][3], point["directory"])))
    selected = {point["directory"] for point in keep}
    held = [point for point in completed if point["directory"] in hold and point["directory"] not in selected]
    return {"root_entries": names, "hold": hold, "keep": keep,
            "remove": [point for point in completed if point["directory"] not in selected and point["directory"] not in hold],
            "retained_held": held, "retained_uncertain": uncertain}


def recheck_recovery_window(root, window):
    root = Path(root).absolute()
    if root.is_symlink() or sorted(p.name for p in root.iterdir()) != window["root_entries"]:
        raise RuntimeError("Recovery inventory changed; no backup removed")
    try:
        hold = read_hold(root)
    except (OSError, ValueError) as error:
        raise RuntimeError("Recovery hold changed; no backup removed") from error
    if hold != window.get("hold", []):
        raise RuntimeError("Recovery hold changed; no backup removed")
    # Validate the entire planned set before the first deletion, including the required rollback.
    for point in [*window["keep"], *window.get("retained_held", []), *window["remove"]]:
        directory = root / point["directory"]
        if directory.is_symlink() or {p.name: file_signature(p) for p in directory.iterdir()} != point["files"]:
            raise RuntimeError("Recovery point changed; no backup removed")


def remove_expired_recovery(root, window, evidence_path, authorization=None, digest=None):
    if not shutil.rmtree.avoids_symlink_attacks:
        raise RuntimeError("Safe directory removal is unavailable")
    recheck_recovery_window(root, window)
    evidence = {"at": dt.datetime.now(dt.timezone.utc).isoformat(),
                "authorization": {**authorization, "plan_sha256": digest} if authorization else None, "plan": window, "removed": []}
    save(evidence_path, evidence)  # Metadata proof survives deletion; environment contents are never copied.
    for point in window["remove"]:
        try:
            # Hold edits belong under release.lock; re-read anyway so a directory held mid-run is never removed.
            if read_hold(root) != window.get("hold", []):
                raise RuntimeError("Recovery hold changed during cleanup; stopped")
            still_authorized(authorization)
            shutil.rmtree(Path(root) / point["directory"])
        except (OSError, ValueError, RuntimeError) as error:
            evidence["failure"] = {"directory": point["directory"], "reason": str(error)}
            save(evidence_path, evidence)
            raise
        evidence["removed"].append(point["directory"])
        save(evidence_path, evidence)
    return evidence["removed"]

STANDING_FILE = "retention-standing.json"
# What a standing authorisation covers. Changing the scope or the number of releases kept changes these, so an
# authorisation written for the old rule stops matching and has to be given again.
STANDING_POLICY = "live-plus-one-rollback"


class StandingAuthorizationError(ValueError):
    """The standing authorisation file is present and cannot be accepted."""


def standing_authorization(ops=None):
    """The Owner's standing approval of this cleanup rule, placed on the server by the operator (TASK-0981).

    Returns None when the file is absent (each plan then needs its own reviewed digest), the audit record when it
    is valid, and raises StandingAuthorizationError naming the fault otherwise. An invalid file never falls back to
    a digest: a damaged approval is a reason to stop, not to look for another one. The maintainer never writes it.
    """
    path = Path(ops or OPS) / STANDING_FILE
    if not path.exists() and not path.is_symlink():
        return None
    try:
        # One descriptor for the checks and the read, so the file judged is the file read.
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as error:
        raise StandingAuthorizationError("not a readable regular file") from error
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise StandingAuthorizationError("not a regular file")
        if info.st_size > 4096:
            raise StandingAuthorizationError("larger than 4096 bytes")
        if info.st_uid != os.geteuid():
            raise StandingAuthorizationError("not owned by the maintenance user")
        if info.st_mode & 0o022:
            raise StandingAuthorizationError("writable by group or others")
        raw = os.read(descriptor, 4097)
    except OSError as error:
        raise StandingAuthorizationError("not a readable regular file") from error
    finally:
        os.close(descriptor)
    if len(raw) > 4096:
        raise StandingAuthorizationError("larger than 4096 bytes")
    try:
        value = json.loads(raw.decode(), object_pairs_hook=unique_keys)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise StandingAuthorizationError("not a JSON object with unique keys") from error
    if not isinstance(value, dict) or set(value) != {"policy", "keep_releases", "authorized_at", "evidence"}:
        raise StandingAuthorizationError("keys must be exactly policy, keep_releases, authorized_at, evidence")
    if value["policy"] != STANDING_POLICY:
        raise StandingAuthorizationError("policy is not " + STANDING_POLICY)
    if type(value["keep_releases"]) is not int or value["keep_releases"] != KEEP_RELEASES:
        raise StandingAuthorizationError("keep_releases does not match this program")
    at = value["authorized_at"]
    try:
        moment = dt.datetime.fromisoformat(at.replace("Z", "+00:00")) if isinstance(at, str) else None
    except ValueError:
        moment = None
    if moment is None or moment.tzinfo is None:
        raise StandingAuthorizationError("authorized_at is not a time with a zone")
    if moment.timestamp() > time.time():
        raise StandingAuthorizationError("authorized_at is in the future")
    # A file dated ahead of its own writing would start to count by itself once the clock passed that time.
    if moment.timestamp() > info.st_mtime:
        raise StandingAuthorizationError("authorized_at is later than the file itself; write the file again")
    evidence = value["evidence"]
    if not isinstance(evidence, str) or not re.fullmatch(r"https://[!-~]{1,500}", evidence):
        raise StandingAuthorizationError("evidence is not an https address")
    return {"mode": "standing", "file_sha256": hashlib.sha256(raw).hexdigest(), "policy": STANDING_POLICY,
            "keep_releases": KEEP_RELEASES, "authorized_at": at, "evidence": evidence}


def still_authorized(authorization):
    """Before each removal under a standing authorisation: the file must still say what it said at the start."""
    if not authorization or authorization["mode"] != "standing":
        return
    try:
        now = standing_authorization()
    except StandingAuthorizationError:
        now = None
    if now != authorization:
        raise RuntimeError("Standing authorisation changed; stopped")


def plan_authorization(digest, removes_recovery, previous_digest):
    """The reviewed digest of this very plan, written to retention-armed by the operator.

    A digest approved earlier still lets later image-only cleanups run, as before; it never grows into a standing
    authorisation and never unlocks a plan that removes a recovery point.
    """
    armed = OPS / "retention-armed"
    approved = armed.read_text().strip() if armed.is_file() and not armed.is_symlink() and armed.stat().st_size <= 128 else ""
    if re.fullmatch("[a-f0-9]{64}", approved) and (approved == digest or (not removes_recovery and approved == previous_digest)):
        return {"mode": "plan", "approved": approved}
    return None


def quality_blockers(release, path=None):
    path = path or str(OPS / "release-quality-gate.json")
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
        return ["Quality acceptance record missing or invalid"]
    try:
        gate = json.loads(path.read_text())
        sha = gate.get("sha", "")
        if gate.get("status") != "accepted":
            return ["Current release quality acceptance is pending"]
        if not re.fullmatch("[0-9a-f]{40}", sha) or not isinstance(release, str) or not re.fullmatch("[0-9a-f]{7,40}", release) or not sha.startswith(release):
            return ["Quality acceptance does not match the running release"]
        stamp(gate["at"])
    except (ValueError, TypeError, AttributeError, KeyError):
        return ["Quality acceptance record invalid"]
    return []


def plan(containers, images, previous, seeds, now, managed=None, backup_images=()):
    current = current_release(containers, now)
    history = list(dict.fromkeys([current, *previous, *seeds]))[:KEEP_RELEASES]
    if len(history) != KEEP_RELEASES or any(not IMAGE_ID.fullmatch(x) or x not in images for x in history):
        raise RuntimeError("Current and rollback images must exist before cleanup")
    protected = set(history) | {x["image"] for x in containers} | set(backup_images)
    candidates = []
    for key, item in images.items():
        tags = item["tags"] or []
        owned = managed_tags(tags) or (not tags and key in (managed or {}))
        if owned and key not in protected and now - stamp(item["created"]) >= 86400:
            candidates.append({"id": key, "tags": tags})
    return {"current": current, "history": history, "protected": sorted(protected), "candidates": candidates}


def save(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, indent=2) + "\n")
    os.replace(temp, path)


def observe_current(state_path, *, apply=False, expected_image=None, expected_release=None):
    """Record a healthy running identity; apply callers must hold the existing release lock.

    Observation does not grant cleanup: the plan still requires ten stable minutes, both
    rollback images and complete recovery points, and execute requires quality acceptance.
    """
    state_path = Path(state_path)
    if state_path.is_symlink() or (state_path.exists() and not state_path.is_file()):
        raise RuntimeError("Maintenance state is not a regular file")
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    if not isinstance(state, dict):
        raise RuntimeError("Invalid maintenance state")
    previous = state.get("history", [])
    if not isinstance(previous, list) or any(not isinstance(value, str) or not IMAGE_ID.fullmatch(value) for value in previous):
        raise RuntimeError("Invalid observed release history")
    containers, images = inventory()
    current = current_release(containers, time.time(), minimum_uptime=0)
    release = health()
    if current not in images or not IMAGE_ID.fullmatch(current) or not isinstance(release, str) or not re.fullmatch(r"[a-f0-9]{7,40}", release):
        raise RuntimeError("Healthy running release identity unavailable")
    if (expected_image is not None and current != expected_image) or (expected_release is not None and release != expected_release):
        raise RuntimeError("Running predecessor changed before history observation")
    history = list(dict.fromkeys([current, *previous]))[:KEEP_RELEASES]
    managed = provenance(images, state.get("managed_images", {}))
    observed = {**state, "history": history, "managed_images": managed}
    if history != previous or managed != state.get("managed_images", {}):
        observed["cleaned_at"] = 0
    if apply and observed != state:
        state_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        save(state_path, observed)
    return observed, containers, images, release


def healthy_interval(path, release, containers, now, persist):
    # Long gaps add no healthy time. A missed timer does not erase earlier successful observations.
    starts = {c["name"]: c["started"] for c in containers if c["name"] in APP_NAMES | UNIFIED_APP_NAMES | {"/amp-db-1", "/amp-caddy-1"}}
    prior = json.loads(path.read_text()) if path.is_file() else {}
    seconds = 0
    if prior.get("release") == release and prior.get("starts") == starts:
        delta = now - prior["last"]
        seconds = prior.get("seconds", 0) + (delta if 0 <= delta <= 20 * 60 else 0)
    if persist:
        save(path, {"release": release, "starts": starts, "seconds": seconds, "last": now})
    return seconds


def accept_healthy_release(release, seconds):
    gate_path = OPS / "release-quality-gate.json"
    if seconds < 6 * 3600 or gate_path.is_symlink() or not gate_path.is_file():
        return False
    gate = json.loads(gate_path.read_text())
    sha = gate.get("sha", "")
    if gate.get("status") != "pending" or not re.fullmatch("[0-9a-f]{40}", sha) or sha[:12] != release:
        return False
    journals = sorted(OPS.glob("release-" + release + "-*.json"))
    if not journals:
        return False
    journal = json.loads(journals[-1].read_text())
    if journal.get("sha") != sha or journal.get("phase") != "deployed_origin_verified":
        return False
    save(gate_path, {**gate, "status": "accepted", "at": dt.datetime.now(dt.timezone.utc).isoformat(),
                     "basis": "sampled_origin_health", "healthy_seconds": int(seconds)})
    return True


def execute(args):
    now = time.time()
    state_path = Path(args.state_dir) / "state.json"
    sample = state_path.parent / "health-samples.json"
    try:
        state, containers, images, release = observe_current(state_path, apply=args.apply)
    except Exception:
        if args.apply and sample.exists():
            save(sample, {})
        raise
    managed = state["managed_images"]
    result = {"current": state["history"][0], "history": state["history"], "release": release}
    if args.apply:
        retry_pending(ROOT, result["release"])
    quality_pending = quality_blockers(result["release"])
    if args.automatic or quality_pending:
        seconds = healthy_interval(sample, release, containers, now, args.apply)
        if args.automatic and seconds < 6 * 3600:
            print(json.dumps({"status": "waiting", "release": release, "healthy_seconds": int(seconds), "required_seconds": 21600}))
            return
        if quality_pending and args.apply and accept_healthy_release(release, seconds):
            quality_pending = quality_blockers(release)
    if quality_pending:
        print(json.dumps({"status": "blocked", "reasons": quality_pending, **result}), flush=True)
        return
    result.update(plan(containers, images, state["history"], args.seed, now, managed))
    if args.automatic and state.get("history", [None])[0] == result["current"] and now - state.get("cleaned_at", 0) < 86400 and managed == state.get("managed_images", {}):
        print(json.dumps({"status": "unchanged", "release": result["release"]}))
        return
    window = recovery_window(args.backup_dir, result["history"])
    backups, blocked = backup_references(args.backup_dir, {point["directory"] for point in window["remove"]})
    if blocked:
        print(json.dumps({"status": "blocked", "reasons": blocked, "retained_uncertain": window["retained_uncertain"]}), flush=True)
        raise RuntimeError("Retained backup image references must be resolved before cleanup")
    result.update(plan(containers, images, state.get("history", []), args.seed, now, managed, backups.values()))
    result["backup_references"] = backups
    result["recovery_window"] = window
    result["before_used_bytes"] = shutil.disk_usage("/").used
    summary = {"release": release, "kept": result["history"], "candidate_images": result["candidates"],
               "expired_recovery": [p["directory"] for p in window["remove"]],
               "retained_held": window.get("hold", [])}
    # Bind the first cleanup to exactly the reviewed identities and recovery contents.
    summary["candidate_images"] = sorted(summary["candidate_images"], key=lambda x: x["id"])
    proof = [summary, [(p["directory"], p["metadata"].get("backup-sha256.txt")) for p in window["remove"]]]
    digest = hashlib.sha256(json.dumps(proof, sort_keys=True).encode()).hexdigest()
    if not args.apply:
        blocks = {}
        for point in window["remove"]:
            for name in point["files"]:
                entry = (Path(args.backup_dir) / point["directory"] / name).lstat()
                key = (entry.st_dev, entry.st_ino)
                count = blocks.get(key, (0, 0, 0))[0] + 1
                blocks[key] = (count, entry.st_nlink, entry.st_blocks * 512)
        estimate = sum(size for count, links, size in blocks.values() if count == links)
        image_bytes = sum(images[x["id"]].get("size", 0) for x in result["candidates"])
        held = [{"directory": p["directory"], "previous_image": p["resolved_previous_image"], "files": sorted(p["files"]),
                 "backup_sha256": p["metadata"].get("backup-sha256.txt")} for p in window.get("retained_held", [])]
        try:
            mode = "standing" if standing_authorization() else "plan-required"
        except StandingAuthorizationError:
            mode = "invalid"
        print(json.dumps({"status": "dry-run", "estimated_recovery_bytes": estimate, "image_upper_bound_bytes": image_bytes,
                          "retained_held_points": held, "authorization": mode,
                          "plan_sha256": digest, **summary}), flush=True)
        return
    # A standing authorisation that is present and wrong stops every apply, also one that would need no approval.
    try:
        authorization = standing_authorization()
    except StandingAuthorizationError as error:
        print(json.dumps({"status": "blocked", "reason": "standing_authorization_invalid", "detail": str(error),
                          "next": "Correct or remove " + STANDING_FILE + "; nothing was cleaned"}), flush=True)
        return
    if not authorization and (args.automatic or window["remove"]):
        authorization = plan_authorization(digest, bool(window["remove"]), state.get("armed_dry_run"))
        if not authorization:
            print(json.dumps({"status": "blocked", "reason": "owner_reviewed_dry_run_required", "next": "Review the dry-run plan before authorizing cleanup"}), flush=True)
            return
    result["authorization"] = authorization
    result["plan_sha256"] = digest
    # All destructive work starts only after a complete plan and a second live observation.
    fresh, fresh_images = inventory()
    if (current_release(fresh, time.time()) != result["current"] or health() != result["release"] or quality_blockers(result["release"]) or
            any(image not in fresh_images for image in {*result["history"], *backups.values()})):
        raise RuntimeError("Release/quality/recovery images changed before cleanup")
    recheck_recovery_window(args.backup_dir, window)
    still_authorized(authorization)
    state_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Persist the newly observed healthy release BEFORE removing any older release.
    for image in result["history"]:
        docker("image", "tag", image, "amp-retained:" + image[7:19])
    save(state_path, {**state, "history": result["history"], "managed_images": managed, "cleaned_at": 0})
    evidence_path = OPS / ("backup-retention-" + str(time.time_ns()) + ".json") if window["remove"] else None
    result["removed_recovery_directories"] = remove_expired_recovery(args.backup_dir, window, evidence_path, authorization, digest) if evidence_path else []
    result["recovery_evidence"] = str(evidence_path) if evidence_path else None
    failures = []
    removed = []
    for item in result["candidates"]:
        live, fresh_images = inventory()
        backups, blocked = backup_references(args.backup_dir)
        if blocked:
            raise RuntimeError("Backup image references changed during cleanup")
        fresh = plan(live, fresh_images, result["history"], [], time.time(), managed, backups.values())
        if fresh["current"] != result["current"]:
            raise RuntimeError("Release changed during cleanup; stopped without touching containers")
        if item["id"] not in {x["id"] for x in fresh["candidates"]}:
            continue
        still_authorized(authorization)
        for tag in item["tags"]:
            # Never remove a tag that was moved to a different staged release.
            if docker("image", "inspect", "--format", "{{.Id}}", tag) != item["id"]:
                raise RuntimeError("Image tag changed during cleanup")
            try:
                docker("image", "rm", "--no-prune", tag)
                removed.append(tag)
            except subprocess.CalledProcessError:
                failures.append(tag)
        # Removing a tag can leave an owned dangling object. Recheck its identity,
        # tags and references; Docker still refuses container/child references.
        live, fresh_images = inventory()
        backups, blocked = backup_references(args.backup_dir)
        if blocked:
            raise RuntimeError("Backup image references changed before owned image cleanup")
        fresh = plan(live, fresh_images, result["history"], [], time.time(), managed, backups.values())
        if fresh["current"] != result["current"]:
            raise RuntimeError("Release changed before owned image cleanup")
        if any(x["id"] == item["id"] and not x["tags"] for x in fresh["candidates"]):
            try:
                docker("image", "rm", "--no-prune", item["id"])
                removed.append(item["id"])
            except subprocess.CalledProcessError:
                failures.append(item["id"])
    # This command concerns BUILD CACHE ONLY. No image/system/container/volume prune.
    # Active cache and image layers still referenced by retained images remain protected by Docker.
    fresh, _ = inventory()
    _, blocked = backup_references(args.backup_dir)
    if blocked:
        raise RuntimeError("Backup image references changed before cache cleanup")
    if current_release(fresh, time.time()) != result["current"]:
        raise RuntimeError("Release changed before cache cleanup")
    still_authorized(authorization)
    cache = docker("builder", "prune", "--all", "--force", "--filter", "until=24h", "--keep-storage", "2GB")
    result.update(removed=removed, failures=failures, cache=cache[-2000:], after_used_bytes=shutil.disk_usage("/").used)
    fresh, final_images = inventory()
    if current_release(fresh, time.time()) != result["current"] or health() != result["release"]:
        raise RuntimeError("Post-cleanup service observation changed")
    if any(image not in final_images for image in result["history"]):
        raise RuntimeError("Retained image is missing")
    # A successful CLI response is not evidence that a manifest object disappeared.
    failures.extend(image for image in removed if IMAGE_ID.fullmatch(image) and image in final_images)
    save(state_path.parent / "last-result.json", result)
    if failures:
        raise RuntimeError("Some old image references could not be removed; retained for retry")
    if args.automatic and authorization and authorization["mode"] == "plan":
        state["armed_dry_run"] = authorization["approved"]
    save(state_path, {**state, "history": result["history"], "managed_images": managed, "cleaned_at": now})
    print(json.dumps({"status": "cleaned", "release": release, "removed_images": removed,
                      "removed_recovery": result["removed_recovery_directories"], "cache": cache.splitlines()[-1:],
                      "released_bytes": result["before_used_bytes"] - result["after_used_bytes"],
                      "authorization": authorization, "plan_sha256": digest,
                      "retained_held": window.get("hold", []),
                      "retained_uncertain": [item["directory"] for item in window["retained_uncertain"]]}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--automatic", action="store_true")
    parser.add_argument("--seed", action="append", default=[], help="Initial exact rollback image ID (exactly one: one rollback is kept)")
    parser.add_argument("--state-dir", default="/var/lib/aimine-maintenance")
    parser.add_argument("--backup-dir", default=BACKUP_ROOT)
    args = parser.parse_args()
    if len(args.seed) > 1:
        parser.error("--seed takes one rollback image: only the live release and one rollback are kept (TASK-0792)")
    if args.apply:
        # Same lock used by production release operations. Never hold the app's database locks.
        with os.fdopen(os.open(OPS / "release.lock", os.O_RDWR | os.O_NOFOLLOW), "r+") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print('{"status":"deferred","reason":"release_lock_busy"}')
                return
            try:
                execute(args)
            except Exception as error:
                print(json.dumps({"status": "failed", "reason": str(error)}), flush=True)
                raise
    else:
        execute(args)


if __name__ == "__main__":
    main()
