#!/usr/bin/env python3
"""Release from a layer cache instead of the 237 MB bundle (TASK-0764).

ghcr.io keeps the verified image layer by layer, each named by its digest. The operator downloads only the blobs its
cache lacks; rsync --ignore-existing sends only the blobs the server lacks (a name is a digest, so an existing name
already holds the right bytes, and every blob is hashed again where it lands); the server streams an image archive
from its cache into docker image load. Any doubt falls back to the bundle route.

  fetch   (operator)  the same run's small artifact (registry.json and the three small files), checked against GitHub,
                      the release manifest and the registry manifest; then each missing blob, hashed while it downloads.
  prepare (server)    under release.lock: record the running release, drop damaged cached blobs, check space.
  verify  (server)    under release.lock: the running release is unchanged; every file and blob is the checked one.
  check   (server)    production-release.sh, which holds release.lock itself: the same checks.
  archive (server)    production-release.sh: the image as a tar on stdout, for docker image load.

Layout, on both machines: <root>/blobs/sha256/<hex>. The release's small files sit in <root>/<sha>/registry/ on the
operator and in <root>/channel-<sha>/files/ on the server; release-cache.py removes blobs no release there names.
"""
import argparse
import contextlib
import fcntl
import hashlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

from release_artifact import digest, file_info, require, verify_bundle
import release_capacity
from release_capacity import DISK_FLOOR

REPO = "Crhis-CP/AI-MINE"
REGISTRY = "https://ghcr.io"
NAME = "crhis-cp/ai-mine"
REPOSITORY = "ghcr.io/" + NAME
RECORD = "registry.json"
SMALL_FILES = ("source.tar.gz", "verify-receipt.json", "release-manifest.json")
MANIFEST_TYPES = {"application/vnd.docker.distribution.manifest.v2+json", "application/vnd.oci.image.manifest.v1+json"}
LAYER_TYPES = {"application/vnd.docker.image.rootfs.diff.tar.gzip", "application/vnd.oci.image.layer.v1.tar+gzip"}
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
LIMIT = 4 * 1024 * 1024  # manifest and config bytes
ROOT = Path("/opt/aimine")
STAGE = Path("/opt/aimine-release-stage")
BACKUP_ROOT = Path("/opt/aimine-backup")


class Skip(Exception):
    """This release cannot take the layer route; the bundle route still can."""


def sha256(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def blob(blobs, value):
    require(isinstance(value, str) and DIGEST.fullmatch(value), "Invalid blob digest")
    return blobs / "sha256" / value[7:]


def hashed(path):
    """Digest and size of a regular file, never through a symlink."""
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), "Blob is not a regular file")
        value, size = digest(stream)
    return "sha256:" + value, size


def intact(path, value, size=None):
    try:
        actual, length = hashed(path)
    except (OSError, ValueError):
        return False
    return actual == value and (size is None or length == size)


def small(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        data = stream.read(LIMIT + 1)
    require(len(data) <= LIMIT, "Oversized image metadata")
    return data


def check_record(record, manifest, manifest_sha256, sha):
    """registry.json must name exactly the verified image of this release, published by the same run."""
    image = manifest["image"]
    value = record.get("manifest_digest", "")
    require(record.get("version") == 1 and record.get("sha") == sha, "Registry record is for another commit")
    require(record.get("tree") == manifest["source"]["tree"], "Registry record tree mismatch")
    require(record.get("release_manifest_sha256") == manifest_sha256, "Registry record names another release manifest")
    require(record.get("workflow") == manifest.get("workflow"), "Registry record comes from another run")
    require(record.get("repository") == REPOSITORY and isinstance(value, str) and DIGEST.fullmatch(value), "Registry record repository or digest invalid")
    require(record.get("reference") == f"{REPOSITORY}@{value}", "Registry record reference is not by digest")
    require(record.get("config_id") == image["config_id"], "Registry record config is not the verified config")
    require(record.get("os") == image["os"] and record.get("architecture") == image["architecture"], "Registry record platform mismatch")
    layers = record.get("layers")
    require(isinstance(layers, list) and [layer.get("diff_id") for layer in layers] == image["rootfs_layers"],
            "Registry record layers are not the verified layers")
    require(all(isinstance(layer.get("digest"), str) and DIGEST.fullmatch(layer["digest"]) and type(layer.get("size")) is int
                and layer["size"] > 0 for layer in layers), "Registry record layer descriptors invalid")


def image_manifest(raw, record, image):
    """The registry manifest: its bytes hash to the recorded digest and it names the verified config and layers."""
    require(sha256(raw) == record["manifest_digest"], "Registry manifest bytes do not match their digest")
    manifest = json.loads(raw)
    require(isinstance(manifest, dict) and manifest.get("schemaVersion") == 2 and manifest.get("mediaType") in MANIFEST_TYPES
            and "manifests" not in manifest, "Registry manifest is not one image")
    config = manifest.get("config")
    require(isinstance(config, dict) and config.get("digest") == image["config_id"] and type(config.get("size")) is int
            and 0 < config["size"] <= LIMIT, "Registry manifest config is not the verified config")
    layers = manifest.get("layers")
    require(isinstance(layers, list) and all(isinstance(layer, dict) for layer in layers)
            and [(layer.get("digest"), layer.get("size")) for layer in layers] == [(layer["digest"], layer["size"]) for layer in record["layers"]],
            "Registry manifest layers differ from the registry record")
    require(all(layer.get("mediaType") in LAYER_TYPES for layer in layers), "Unsupported layer encoding")
    return manifest


def check_config(raw, image):
    require(sha256(raw) == image["config_id"], "Config bytes are not the verified config")
    config = json.loads(raw)
    require(config.get("rootfs", {}).get("diff_ids") == image["rootfs_layers"], "Config layers are not the verified layers")
    require(config.get("os") == image["os"] and config.get("architecture") == image["architecture"], "Config platform mismatch")


def wanted(record, manifest, raw):
    """Every blob the release needs, once each, with its size: manifest, config, layers."""
    items = {record["manifest_digest"]: len(raw), manifest["config"]["digest"]: manifest["config"]["size"]}
    for layer in manifest["layers"]:
        items.setdefault(layer["digest"], layer["size"])
    return [{"digest": key, "size": size} for key, size in items.items()]


def check(files, blobs, sha, tree, manifest_sha256, remove_damaged=False):
    """The three small files, the record, and every blob, hashed. Returns what archive() streams."""
    manifest = verify_bundle(files, sha, tree, manifest_sha256, with_image=False)
    record = json.loads(small(files / RECORD))
    check_record(record, manifest, manifest_sha256, sha)
    image = manifest["image"]
    raw = small(blob(blobs, record["manifest_digest"]))
    descriptor = image_manifest(raw, record, image)
    check_config(small(blob(blobs, image["config_id"])), image)
    damaged = [item for item in wanted(record, descriptor, raw)[2:] if not intact(blob(blobs, item["digest"]), item["digest"], item["size"])]
    if damaged and remove_damaged:
        for item in damaged:
            blob(blobs, item["digest"]).unlink(missing_ok=True)
    require(not damaged, f"{len(damaged)} layer(s) missing or damaged")
    return record, descriptor, raw


# ---- operator ----------------------------------------------------------------------------------------------------

def gh(path, output=None):
    command = ["gh", "api", "repos/" + REPO + "/" + path]
    if output is None:
        return json.loads(subprocess.check_output(command, timeout=120))
    with output.open("xb") as stream:
        subprocess.run(command, stdout=stream, check=True, timeout=600)
    return None


def tls_context():
    """Python from python.org on macOS may ship with no trusted roots; the system's bundle is at /etc/ssl/cert.pem."""
    context = ssl.create_default_context()
    if not context.cert_store_stats()["x509_ca"] and not ssl.get_default_verify_paths().capath and Path("/etc/ssl/cert.pem").is_file():
        context.load_verify_locations("/etc/ssl/cert.pem")
    return context


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Registry:
    """Anonymous reads of the public package, by digest only. Redirects to blob storage never carry the token."""

    def __init__(self, base=REGISTRY, name=NAME, opener=None, timeout=60):
        self.base, self.name, self.timeout = base, name, timeout
        self.opener = opener or urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=tls_context()))
        self.bearer = None

    def open(self, url, headers):
        for _ in range(5):
            try:
                return self.opener.open(urllib.request.Request(url, headers=headers), timeout=self.timeout)
            except urllib.error.HTTPError as error:
                location = error.headers.get("Location") if error.code in (301, 302, 303, 307, 308) else None
                if not location:
                    raise
                url, headers = urllib.parse.urljoin(url, location), {}
                require(url.startswith("https://"), "Registry redirected away from HTTPS")
        raise ValueError("Too many registry redirects")

    def token(self):
        if self.bearer is None:
            query = urllib.parse.urlencode({"scope": f"repository:{self.name}:pull", "service": urllib.parse.urlparse(self.base).netloc})
            with self.open(f"{self.base}/token?{query}", {}) as response:
                self.bearer = json.loads(response.read(LIMIT))["token"]
        return self.bearer

    def fetch(self, kind, value, stream):
        require(DIGEST.fullmatch(value), "Registry reads go by digest only")
        headers = {"Authorization": "Bearer " + self.token()}
        if kind == "manifests":
            headers["Accept"] = ", ".join(sorted(MANIFEST_TYPES))
        with self.open(f"{self.base}/v2/{self.name}/{kind}/{value}", headers) as response:
            shutil.copyfileobj(response, stream, 1024 * 1024)


def ensure(blobs, value, size, download, attempts=2):
    """Bytes downloaded for one blob: 0 if the cache already holds it intact; otherwise downloaded, hashed, and renamed
    into place only when digest and size match. The second failure gives up, and the release takes the bundle."""
    path = blob(blobs, value)
    if intact(path, value, size):
        return 0
    path.unlink(missing_ok=True)
    for attempt in range(attempts):
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".download-", delete=False) as stream:
            temporary = Path(stream.name)
            try:
                download(value, stream)
                problem = None
            except (OSError, http.client.HTTPException) as error:
                problem = f"{type(error).__name__}: {error}"
        if problem is None and intact(temporary, value, size):
            received = temporary.stat().st_size
            os.replace(temporary, path)
            return received
        temporary.unlink()
        problem = problem or "downloaded bytes do not match the digest"
    raise Skip(f"blob {value[7:19]}: {problem}")


@contextlib.contextmanager
def locked(path):
    with os.fdopen(os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def can_import(source, sha):
    """Only a candidate whose own production-release.sh imports from the layer cache can take this route."""
    with tarfile.open(source, "r:gz") as archive:
        return any(member.name == f"AI-MINE-{sha}/deploy/oci_cache.py" for member in archive)


def unpack(archive, checksum, target):
    require("sha256:" + file_info(archive)["sha256"] == checksum, "GitHub artifact digest mismatch")
    names = [*SMALL_FILES, RECORD]
    with zipfile.ZipFile(archive) as package:
        require(sorted(package.namelist()) == sorted(names), "Expected the registry record and three small files")
        for name in names:
            with package.open(name) as source, (target / name).open("xb") as output:
                shutil.copyfileobj(source, output, 1024 * 1024)


def listed(api, path, key, pages=10):
    """Every entry of a paged GitHub list, 100 a page, at most `pages` pages: one more page is read to tell exactly
    pages * 100 entries from more, which are refused, not cut short."""
    found = []
    for page in range(1, pages + 2):
        batch = api(f"{path}&per_page=100&page={page}" if "?" in path else f"{path}?per_page=100&page={page}")[key]
        require(page <= pages or not batch, f"More than {pages * 100} {key} listed for {path.split('?')[0]}")
        found += batch
        if len(batch) < 100:
            return found
    return found


def fetch(sha, out, cache, api=gh, registry=None, clock=time.monotonic):
    require(re.fullmatch(r"[a-f0-9]{40}", sha), "Expected a full commit SHA")
    started = clock()
    tree = api("git/commits/" + sha)["tree"]["sha"]
    # A release publishes from main verified by hand with publish=true (TASK-0771); before that, every push to main
    # published. Newest first, the first full main verification of this commit with a registry record: that is the last
    # thing the job leaves that pushes a verified image. How the run ended says nothing about it: the jobs after that one
    # (TASK-1051) may fail, still run, or be run again alone, which raises the run's attempt and leaves the record where it is.
    runs = listed(api, "actions/workflows/verify.yml/runs?branch=main&head_sha=" + sha, "workflow_runs")
    candidates = [{**r, "run_attempt": attempt} for r in runs for attempt in range(r["run_attempt"], 0, -1)
                  if r["head_sha"] == sha and r["head_branch"] == "main" and r["event"] in ("push", "workflow_dispatch") and r["head_repository"]["full_name"] == REPO]
    require(candidates, "No full main verification for this SHA")
    run = matches = None
    for candidate in sorted(candidates, key=lambda r: (r.get("run_started_at") or r.get("created_at") or "", r["id"]), reverse=True):
        name = f"registry-release-{sha}-attempt-{candidate['run_attempt']}"
        found = [item for item in listed(api, f"actions/runs/{candidate['id']}/artifacts", "artifacts")
                 if item["name"] == name and not item["expired"]]
        if found:
            run, matches = candidate, found
            break
    if run is None:
        raise Skip("no registry record for this commit: publish it first (verify.yml on main with publish=true, TASK-0771)")
    require(len(matches) == 1, "Registry artifact ambiguous")
    blobs = cache / "blobs"
    (blobs / "sha256").mkdir(parents=True, exist_ok=True)
    require(not blobs.is_symlink() and not (blobs / "sha256").is_symlink(), "Invalid layer cache")
    out.parent.mkdir(parents=True, exist_ok=True)
    registry = registry or Registry()
    # release-cache.py prunes the cache under the same lock, and only blobs no <sha>/registry/registry.json names.
    with locked(blobs / ".lock"), tempfile.TemporaryDirectory(dir=out.parent) as temporary:
        files = Path(temporary) / "registry"
        files.mkdir()
        archive = Path(temporary) / "registry.zip"
        api(f"actions/artifacts/{matches[0]['id']}/zip", archive)
        artifact_bytes = archive.stat().st_size
        unpack(archive, matches[0]["digest"], files)
        manifest_sha256 = file_info(files / "release-manifest.json")["sha256"]
        manifest = verify_bundle(files, sha, tree, manifest_sha256, with_image=False)
        require(manifest["workflow"] == {"repository": REPO, "run_id": str(run["id"]), "run_attempt": str(run["run_attempt"])},
                "Manifest workflow does not match GitHub")
        record = json.loads((files / RECORD).read_text())
        check_record(record, manifest, manifest_sha256, sha)
        if not can_import(files / "source.tar.gz", sha):
            raise Skip("this candidate's production-release.sh predates the layer import")
        image = manifest["image"]
        counts = [ensure(blobs, record["manifest_digest"], None, lambda value, stream: registry.fetch("manifests", value, stream))]
        raw = small(blob(blobs, record["manifest_digest"]))
        descriptor = image_manifest(raw, record, image)
        items = wanted(record, descriptor, raw)
        for item in items[1:]:
            counts.append(ensure(blobs, item["digest"], item["size"], lambda value, stream: registry.fetch("blobs", value, stream)))
        check(files, blobs, sha, tree, manifest_sha256)
        # An earlier download of this commit is kept when it is these exact files; one from another run (a retry that
        # chose a newer published run) or a damaged one is replaced (TASK-0773).
        for leftover in out.parent.glob(f"{out.name}.replaced-*"):
            shutil.rmtree(leftover)
        if out.exists():
            same = (sorted(p.name for p in out.iterdir()) == sorted([*SMALL_FILES, RECORD])
                    and all((out / n).read_bytes() == (files / n).read_bytes() for n in [*SMALL_FILES, RECORD]))
            if not same:
                stale = out.with_name(f"{out.name}.replaced-{os.getpid()}")
                out.rename(stale)
                files.rename(out)
                shutil.rmtree(stale)
        else:
            files.rename(out)
    return {"route": "layers", "sha": sha, "tree": tree, "manifest_sha256": manifest_sha256, "source_sha256": manifest["source"]["sha256"],
            "run": run["html_url"], "run_id": str(run["id"]), "run_attempt": str(run["run_attempt"]), "reference": record["reference"], "blobs": items,
            "blob_bytes": sum(item["size"] for item in items), "small_bytes": sum((out / n).stat().st_size for n in [*SMALL_FILES, RECORD]),
            "artifact_bytes": artifact_bytes, "downloaded_bytes": artifact_bytes + sum(counts), "downloaded_blobs": sum(1 for count in counts if count), "cached_blobs": sum(1 for count in counts if not count),
            "bundle_bytes": image["bytes"], "seconds": round(clock() - started, 1), "release_manifest": manifest}


# ---- server ------------------------------------------------------------------------------------------------------

def tool(name):
    """release-transfer.py or release-cache.py, which travel beside this file to the server's tools directory."""
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def active_release():
    return tool("release-transfer").active_release()


def bundle_room(slot, active, basis, size):
    """What release-transfer.py prepare will require for the bundle fallback, with the basis it will actually choose."""
    return tool("release-transfer").room(slot, active, basis, size)[0]


def protect_and_prune(stage, sha, active):
    """Under release.lock: the protected history from the live release back, and the cached layers no protected or
    recent release names removed (release-cache.py's one entry). Returns the history for the operator's own cache."""
    cache = tool("release-cache")
    history = cache.protected_history(ROOT / ".ops", active)
    return history, cache.prune(stage, False, history, sha)


@contextlib.contextmanager
def release_lock():
    with os.fdopen(os.open(ROOT / ".ops/release.lock", os.O_RDWR | os.O_NOFOLLOW), "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def private_directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    require(path.is_dir() and not path.is_symlink(), f"Invalid staging directory: {path.name}")


# The measurement production-release.sh makes before its formal preflight (persistent_bytes there); a test keeps
# the two identical.
PERSISTENT_SCRIPT = """
    import {lstat,readdir} from "node:fs/promises";
    import path from "node:path";
    async function size(file) {
      const item=await lstat(file);
      if(item.isDirectory()) { let n=1024; for(const name of await readdir(file))n+=await size(path.join(file,name)); return n; }
      return item.size+1024;
    }
    let n=0;
    for(const file of ["/data/uploads","/data/site/release-notes.json","/data/site/release-notes.json.announcements.json"]) {
      try { n+=await size(file); } catch(error) { if(error.code!=="ENOENT")throw error; }
    }
    console.log(n);
  """


def measured_persistent():
    value = subprocess.check_output(["docker", "exec", "amp-worker-1", "node", "--input-type=module", "-e", PERSISTENT_SCRIPT],
                                    text=True, timeout=300).strip()
    require(value.isdigit(), "Persistent file size unavailable")
    return int(value)


def leftovers(manifest):
    """What a failed layer import leaves (production-release.sh exits 75 without touching either), each where it is:
    this attempt's unpacked source in its stage directory (staging device), and the image Docker loaded, whole or in
    part, before the load or the identity check after it failed (the root device, where the formal preflight puts
    Docker). The image is counted the way release_capacity.evaluate counts an import, without assuming Docker reuses
    the layers."""
    image = manifest["image"]
    return {"source_bytes": manifest["source"]["tar_bytes"],
            "image_bytes": max(image["tar_bytes"], image["layer_blob_bytes"] + image["layer_tar_bytes"])}


def admission(stage, need, manifest, bundle, room, persistent=measured_persistent, observe=release_capacity.filesystem,
              memory=release_capacity.memory_available, backup=release_capacity.latest_backup):
    """The worst case of the layer route: the layers land (`need` bytes, staging device), the import fails and leaves
    its `leftovers` (source on the staging device, image on the root device), then the bundle (`bundle` bytes, staging
    device) comes after them. Each amount is taken from its own device, summed when they share one, the same at both
    checks: release-transfer.py prepare's own requirement for the bundle (`room`, with the basis it will choose) before
    the bundle arrives, and the formal preflight, both phases, by the same release_capacity.evaluate and
    persistent-file measurement, after it. The bundle route alone needs none of this; when it would pass and
    layers-then-bundle would not, the bundle route is taken. Anything unknown raises, and the bundle route is taken."""
    stage_fs, root_fs, backup_fs = observe(stage), observe(ROOT), observe(BACKUP_ROOT)
    left = leftovers(manifest)

    def less(fs, staged):
        taken = ((staged + left["source_bytes"]) if fs["device"] == stage_fs["device"] else 0) + \
                (left["image_bytes"] if fs["device"] == root_fs["device"] else 0)
        return {**fs, "available_bytes": fs["available_bytes"] - taken}
    observed = {"root": less(root_fs, need + bundle), "backup": less(backup_fs, need + bundle), "memory_available_bytes": memory()}
    previous = dict(backup(BACKUP_ROOT))
    previous["persistent_bytes"] = max(persistent(), previous.get("persistent_bytes", 0))
    phases = {phase: release_capacity.evaluate(manifest, previous, observed, phase)["passed"] for phase in ("before_import", "before_backup")}
    fits = less(stage_fs, need)["available_bytes"] >= room
    result = {"need_bytes": need, "leftovers": left, "bundle_bytes": bundle, "formal_preflight_after_fallback": phases,
              "bundle_room": room, "bundle_fallback_fits": fits, "persistent_bytes": previous["persistent_bytes"],
              "available_bytes": {"stage": stage_fs["available_bytes"], "root": root_fs["available_bytes"]},
              "same_device": stage_fs["device"] == root_fs["device"]}
    if not (all(phases.values()) and fits):
        raise Skip("the layers, and the bundle after them, would leave too little room for the formal preflight: " + json.dumps(result, sort_keys=True))
    return result


def prepare(stage, sha, plan, active, admit=admission, room=bundle_room, basis=None):
    """Before rsync: the running release, the slot, damaged blobs out, and room for what is still missing and for
    the bundle after it."""
    require(active != sha[:12], "Requested release is already active")
    require(isinstance(plan.get("blobs"), list) and type(plan.get("small_bytes")) is int and plan["small_bytes"] > 0, "Invalid layer plan")
    slot = stage / ("channel-" + sha)
    private_directory(slot)
    previous = slot / "previous"
    if previous.exists():
        require(previous.read_text() == active, "Running release changed since preparation")
    else:
        with previous.open("x") as out:
            out.write(active)
    private_directory(slot / "files")
    private_directory(stage / "blobs")
    private_directory(stage / "blobs" / "sha256")
    missing = damaged = count = 0
    for item in plan["blobs"]:
        require(type(item.get("size")) is int and item["size"] > 0, "Invalid layer plan")
        path = blob(stage / "blobs", item["digest"])
        if os.path.lexists(path):
            if intact(path, item["digest"], item["size"]):
                continue
            path.unlink()
            damaged += 1
        missing += item["size"]
        count += 1
    need = missing + plan["small_bytes"]
    manifest = plan.get("release_manifest")
    require(isinstance(manifest, dict) and manifest.get("source", {}).get("sha") == sha, "Layer plan has no release manifest")
    # The bundle fallback sends the image beside the small files (counted once more, as release-one.sh counts them).
    bundle = manifest["image"]["bytes"] + plan["small_bytes"]
    capacity = admit(stage, need, manifest, bundle, room(slot, active, basis, bundle))
    return {"missing_blobs": count, "missing_bytes": missing, "damaged_removed": damaged, "capacity": capacity}


def verify(stage, sha, tree, manifest_sha256, active):
    slot = stage / ("channel-" + sha)
    require(active != sha[:12], "Requested release is already active")
    require((slot / "previous").read_text() == active, "Running release changed during transfer")
    check(slot / "files", stage / "blobs", sha, tree, manifest_sha256, remove_damaged=True)
    require(shutil.disk_usage(slot).free >= DISK_FLOOR, "Disk reserve below 7.5 GiB")


class Hashing(io.RawIOBase):
    def __init__(self, stream):
        self.stream, self.value = stream, hashlib.sha256()

    def readable(self):
        return True

    def readinto(self, buffer):
        data = self.stream.read(len(buffer))
        self.value.update(data)
        buffer[:len(data)] = data
        return len(data)


def archive(files, blobs, sha, tree, manifest_sha256, out):
    """The image as Docker's own save format: oci-layout and index.json for containerd's store (so the image is named
    by the registry manifest), manifest.json for the classic store (named by the config). Blobs stream from the
    cache, hashed again on the way; Docker checks layer digests and diff_ids as it loads."""
    record, descriptor, raw = check(files, blobs, sha, tree, manifest_sha256)
    items = wanted(record, descriptor, raw)
    path = lambda value: "blobs/sha256/" + value[7:]
    metadata = {
        "oci-layout": json.dumps({"imageLayoutVersion": "1.0.0"}).encode(),
        "index.json": json.dumps({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
                                  "manifests": [{"mediaType": descriptor["mediaType"], "digest": record["manifest_digest"], "size": len(raw)}]}).encode(),
        "manifest.json": json.dumps([{"Config": path(descriptor["config"]["digest"]), "RepoTags": None,
                                      "Layers": [path(layer["digest"]) for layer in descriptor["layers"]]}]).encode(),
    }
    with tarfile.open(fileobj=out, mode="w|", format=tarfile.PAX_FORMAT) as tar:
        for name in ("blobs", "blobs/sha256"):
            entry = tarfile.TarInfo(name)
            entry.type, entry.mode = tarfile.DIRTYPE, 0o755
            tar.addfile(entry)
        for item in items:
            with os.fdopen(os.open(blob(blobs, item["digest"]), os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
                entry = tarfile.TarInfo(path(item["digest"]))
                entry.size, entry.mode = os.fstat(stream.fileno()).st_size, 0o444
                require(entry.size == item["size"], "Blob size changed after the check")
                reader = Hashing(stream)
                tar.addfile(entry, io.BufferedReader(reader, 1024 * 1024))
                require("sha256:" + reader.value.hexdigest() == item["digest"], "Blob changed after the check")
        for name, data in metadata.items():
            entry = tarfile.TarInfo(name)
            entry.size, entry.mode = len(data), 0o444
            tar.addfile(entry, io.BytesIO(data))
    return items


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    child = commands.add_parser("fetch")
    child.add_argument("sha")
    child.add_argument("out", type=Path)
    child.add_argument("--cache", type=Path, required=True)
    child = commands.add_parser("protect")
    child.add_argument("sha")
    child = commands.add_parser("prepare")
    child.add_argument("sha")
    child.add_argument("--basis", type=Path)  # AIMINE_BASIS_DIR, passed to release-transfer.py prepare as well
    for name in ("verify", "check", "archive"):
        child = commands.add_parser(name)
        child.add_argument("sha")
        child.add_argument("tree")
        child.add_argument("manifest_sha256")
        if name != "verify":
            child.add_argument("--files", type=Path, required=True)
            child.add_argument("--blobs", type=Path, required=True)
    args = parser.parse_args()
    require(re.fullmatch(r"[a-f0-9]{40}", args.sha), "Expected a full commit SHA")
    if hasattr(args, "tree"):
        require(re.fullmatch(r"[a-f0-9]{40}", args.tree) and re.fullmatch(r"[a-f0-9]{64}", args.manifest_sha256), "Invalid release identities")
    try:
        if args.command == "fetch":
            print(json.dumps(fetch(args.sha, args.out.absolute(), args.cache.absolute())))
        elif args.command == "protect":
            with release_lock():
                history, pruned = protect_and_prune(STAGE, args.sha, active_release())
            print(json.dumps({"history": history, "pruned_blobs": pruned}))
        elif args.command == "prepare":
            with release_lock():
                print(json.dumps(prepare(STAGE, args.sha, json.load(sys.stdin), active_release(), basis=args.basis)))
        elif args.command == "verify":
            with release_lock():
                verify(STAGE, args.sha, args.tree, args.manifest_sha256, active_release())
            print("Verified the small files and every layer of this release in the server cache")
        elif args.command == "check":
            check(args.files, args.blobs, args.sha, args.tree, args.manifest_sha256)
        else:
            archive(args.files, args.blobs, args.sha, args.tree, args.manifest_sha256, sys.stdout.buffer)
    except (Skip, ValueError, KeyError, TypeError, OSError, http.client.HTTPException) as error:
        print(f"Layer route unavailable: {type(error).__name__}: {str(error)[:300]}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
