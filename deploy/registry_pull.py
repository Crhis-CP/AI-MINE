#!/usr/bin/env python3
"""Shadow pull of the verified release image from ghcr.io (TASK-0762): time it and check it; nothing more.

The four-file bundle still deploys. This only measures what a pull by digest would cost on the release host,
next to the bundle transfer of the same release, so the switch (TASK-0763) is decided on real numbers.

  fetch (operator): read registry.json from the same run and attempt as the verified bundle, check it against the
                    bundle's manifest, and write a small plan. Any problem becomes a "skipped" plan, never an error.
  pull (host):      under release.lock, docker pull by digest with a time limit, check the pulled image against the
                    plan, keep it as the one shadow image (so the next pull measures the increment), print one JSON line.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import zipfile

from release_artifact import SOCKET, file_info, require
import release_capacity
from release_capacity import DISK_FLOOR

REPO = "Crhis-CP/AI-MINE"
REPOSITORY = "ghcr.io/crhis-cp/ai-mine"
SHADOW_TAG = "amp-registry-shadow:latest"
SMALL_FILES = ("source.tar.gz", "verify-receipt.json", "release-manifest.json")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
PULL_SECONDS = 900
LOCK_SECONDS = 60
LOCK = Path("/opt/aimine/.ops/release.lock")
ROOT = Path("/opt/aimine")
STAGE = Path("/opt/aimine-release-stage")
BACKUP_ROOT = Path("/opt/aimine-backup")
PHASES = ("before_import", "before_backup")


class Skip(Exception):
    """An expected reason not to shadow-pull this release."""


def gh(path, output=None):
    command = ["gh", "api", "repos/" + REPO + "/" + path]
    if output is None:
        return json.loads(subprocess.check_output(command, timeout=120))
    with output.open("xb") as stream:
        subprocess.run(command, stdout=stream, check=True, timeout=600)
    return None


def check_record(record, manifest, manifest_sha256, sha):
    """registry.json must describe exactly the image of the verified bundle, published by the same run."""
    image = manifest["image"]
    digest = record.get("manifest_digest", "")
    require(record.get("version") == 1 and record.get("sha") == sha, "Registry record is for another commit")
    require(record.get("tree") == manifest["source"]["tree"], "Registry record tree mismatch")
    require(record.get("release_manifest_sha256") == manifest_sha256, "Registry record names another release manifest")
    require(record.get("workflow") == manifest.get("workflow"), "Registry record comes from another run")
    require(record.get("repository") == REPOSITORY and DIGEST.fullmatch(digest), "Registry record repository or digest invalid")
    require(record.get("reference") == f"{REPOSITORY}@{digest}", "Registry record reference is not by digest")
    require(record.get("config_id") == image["config_id"], "Registry record config is not the verified config")
    require(record.get("os") == image["os"] and record.get("architecture") == image["architecture"], "Registry record platform mismatch")
    layers = record.get("layers")
    require(isinstance(layers, list) and [layer.get("diff_id") for layer in layers] == image["rootfs_layers"],
            "Registry record layers are not the verified layers")
    transfer = record.get("transfer", {})
    require(all(type(transfer.get(key)) is int and transfer[key] >= 0 for key in ("total_bytes", "new_bytes")), "Registry record sizes invalid")


def fetch(sha, bundle, api=gh):
    """The shadow plan for a verified bundle directory (fetch-release.py output)."""
    manifest_file = bundle / "release-manifest.json"
    manifest_sha256 = file_info(manifest_file)["sha256"]
    manifest = json.loads(manifest_file.read_text())
    workflow = manifest.get("workflow", {})
    require(workflow.get("repository") == REPO and str(workflow.get("run_id", "")).isdigit(), "Bundle has no workflow run")
    name = f"registry-release-{sha}-attempt-{workflow['run_attempt']}"
    entries = api(f"actions/runs/{workflow['run_id']}/artifacts?per_page=100")["artifacts"]
    matches = [item for item in entries if item["name"] == name and not item["expired"]]
    if not matches:
        raise Skip("no registry record for this run (published before TASK-0760, or publish-image did not finish)")
    require(len(matches) == 1, "Registry record artifact ambiguous")
    with tempfile.TemporaryDirectory() as temporary:
        archive = Path(temporary) / "registry.zip"
        api(f"actions/artifacts/{matches[0]['id']}/zip", archive)
        require("sha256:" + file_info(archive)["sha256"] == matches[0]["digest"], "GitHub artifact digest mismatch")
        with zipfile.ZipFile(archive) as package:
            require(sorted(package.namelist()) == sorted([*SMALL_FILES, "registry.json"]), "Expected the registry record and three small files")
            for small in SMALL_FILES:
                require(package.read(small) == (bundle / small).read_bytes(), f"Registry artifact {small} differs from the verified bundle")
            record = json.loads(package.read("registry.json"))
    check_record(record, manifest, manifest_sha256, sha)
    return {"result": "planned", "sha": sha, "reference": record["reference"], "manifest_digest": record["manifest_digest"],
            "config_id": record["config_id"], "rootfs_layers": manifest["image"]["rootfs_layers"], "os": record["os"],
            "architecture": record["architecture"], "total_bytes": record["transfer"]["total_bytes"],
            "new_bytes": record["transfer"]["new_bytes"], "previous": record["transfer"].get("previous"),
            "unpacked_bytes": manifest["image"]["layer_tar_bytes"], "bundle_bytes": manifest["image"]["bytes"],
            "manifest_sha256": manifest_sha256}


def check_plan(plan):
    require(plan.get("result") == "planned" and DIGEST.fullmatch(plan.get("manifest_digest", "")), "Invalid shadow plan")
    require(plan.get("reference") == f"{REPOSITORY}@{plan['manifest_digest']}", "Shadow plan does not pull by digest")
    require(DIGEST.fullmatch(plan.get("config_id", "")) and plan.get("rootfs_layers"), "Shadow plan has no image identity")
    require(all(type(plan.get(key)) is int and plan[key] >= 0 for key in ("total_bytes", "new_bytes", "unpacked_bytes")), "Shadow plan sizes invalid")
    require(re.fullmatch(r"[a-f0-9]{64}", plan.get("manifest_sha256", "")), "Shadow plan has no release manifest hash")


class Docker:
    def __init__(self, run=subprocess.run):
        self.run = run

    def __call__(self, *args, timeout=120):
        return self.run(["docker", "--host", SOCKET, *args], capture_output=True, text=True, timeout=timeout)

    def inspect(self, reference):
        result = self("image", "inspect", "--format", "{{json .}}", reference)
        return json.loads(result.stdout) if result.returncode == 0 else None


def last_line(result):
    lines = (result.stderr or result.stdout or "").strip().splitlines()
    return re.sub(r"\s+", " ", lines[-1])[:200] if lines else f"exit {result.returncode}"


def ours(digests):
    return [value for value in digests or [] if value.startswith(REPOSITORY + "@")]


# The same measurement production-release.sh makes before each formal preflight (persistent_bytes there);
# test_registry_pull checks the two stay identical.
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


def measured_persistent(docker):
    result = docker("exec", "amp-worker-1", "node", "--input-type=module", "-e", PERSISTENT_SCRIPT)
    value = result.stdout.strip()
    require(result.returncode == 0 and value.isdigit(), "persistent file size unavailable")
    return int(value)


def staged_image_tar_bytes(stage=None, basis=None):
    """Upper bound for the temporary basis release-transfer.py prepare budgets: the largest staged image, and the
    operator's explicit active bundle (AIMINE_BASIS_DIR, possibly outside the staging tree) when one is given."""
    stage = stage or STAGE
    manifests = [path for mask in ("channel-*/files/release-manifest.json", "*/release-manifest.json") for path in stage.glob(mask)]
    if basis is not None:
        require(basis.is_dir() and not basis.is_symlink() and (basis / "release-manifest.json").is_file(), "explicit basis bundle unreadable")
        manifests.append(basis / "release-manifest.json")
    sizes = [json.loads(path.read_text())["image"]["tar_bytes"] for path in manifests]
    require(all(type(size) is int and size > 0 for size in sizes), "staged manifest sizes invalid")
    return max(sizes, default=0)


def capacity(plan, manifest_file, docker_root, persistent, observe=release_capacity.filesystem,
             memory=release_capacity.memory_available, backup=release_capacity.latest_backup, staged=staged_image_tar_bytes):
    """The shadow image stays on disk, so everything the release does after it must still pass without that space.

    The shadow runs before the bundle is transferred, and the formal preflight assumes the bundle is already on disk.
    So two reservations come off the observed space, on whichever device holds them: the shadow's compressed and
    unpacked size on Docker's device, and the not-yet-transferred bundle twice (copy plus resumable partial) on the
    staging device. Then, against what is left:
      - release-transfer.py prepare: floor + twice the four files + the temporary basis (largest staged image);
      - the formal preflight, both phases, through the same release_capacity.evaluate, with the persistent files
        measured the way production-release.sh measures them;
      - Docker on its own device: the import plus floor.
    No shared-snapshot discount. Anything unknown skips."""
    try:
        require(file_info(manifest_file)["sha256"] == plan["manifest_sha256"], "release manifest is not the planned one")
        manifest = json.loads(manifest_file.read_text())
        shadow = plan["total_bytes"] + plan["unpacked_bytes"]
        files = manifest["image"]["bytes"] + manifest["source"]["bytes"] + manifest["receipt"]["bytes"] + manifest_file.stat().st_size
        docker_fs, stage_fs = observe(docker_root), observe(STAGE)
        reserve = {}
        for device, size in ((docker_fs["device"], shadow), (stage_fs["device"], 2 * files)):
            reserve[device] = reserve.get(device, 0) + size
        less = lambda fs: {**fs, "available_bytes": fs["available_bytes"] - reserve.get(fs["device"], 0)}
        # prepare runs before the bundle arrives: only the shadow is gone by then.
        prepare_available = stage_fs["available_bytes"] - (shadow if stage_fs["device"] == docker_fs["device"] else 0)
        prepare_ok = prepare_available >= DISK_FLOOR + 2 * files + staged()
        observed = {"root": less(observe(ROOT)), "backup": less(observe(BACKUP_ROOT)), "memory_available_bytes": memory()}
        previous = dict(backup(BACKUP_ROOT))
        previous["persistent_bytes"] = max(persistent(), previous.get("persistent_bytes", 0))
        results = {phase: release_capacity.evaluate(manifest, previous, observed, phase) for phase in PHASES}
        retained = manifest["image"]["layer_blob_bytes"] + manifest["image"]["layer_tar_bytes"]
        separate = docker_fs["device"] not in {observed["root"]["device"], observed["backup"]["device"]}
        docker_ok = not separate or less(docker_fs)["available_bytes"] >= DISK_FLOOR + retained
    except Skip:
        raise
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise Skip(f"capacity unknown: {type(error).__name__}: {str(error)[:160]}") from None
    passed = prepare_ok and all(result["passed"] for result in results.values()) and docker_ok
    summary = {"shadow_bytes": shadow, "bundle_reserve_bytes": 2 * files, "persistent_bytes": previous["persistent_bytes"],
               "prepare": prepare_ok, "phases": {phase: result["passed"] for phase, result in results.items()},
               "docker_separate_device_ok": docker_ok if separate else None, "passed": passed}
    if not passed:
        raise Skip("formal release would lose its capacity margin: " + json.dumps(summary, sort_keys=True))
    return summary


def classify(held, plan):
    """What the measured pull is a sample of: only cold and incremental (named baseline) decide TASK-0763."""
    baseline = (plan.get("previous") or {}).get("manifest_digest")
    if not held:
        return "cold"
    if plan["reference"] in held:
        return "same"
    if baseline and f"{REPOSITORY}@{baseline}" in held:
        return "incremental"
    return "other-baseline"


def pull(plan, docker, check_capacity, free=lambda: shutil.disk_usage(ROOT).free, clock=time.monotonic):
    check_plan(plan)
    reference = plan["reference"]
    previous = docker.inspect(SHADOW_TAG)
    held = sorted(ours(previous.get("RepoDigests") if previous else []))
    existed = docker.inspect(reference) is not None
    sample = {"sample": classify(held, plan), "held_before": [name.rsplit("@", 1)[1] for name in held]}
    try:
        sample["capacity"] = check_capacity(plan)
    except Skip as reason:
        # Not enough margin, or unknown: also give back what the old shadow holds, so it cannot be what
        # makes the formal preflight fail. Only our exact registry names, as below.
        # The local tag is ours too: Docker frees an image only when every name on it is gone. A formal release's
        # own tags (classic store, same ID) stay, so its image is never removed here.
        names = [SHADOW_TAG, *held] if previous else []
        removed = [name for name in names if docker("image", "rm", name).returncode == 0]
        left = docker.inspect(previous["Id"]) if previous else None
        state = "none held" if not previous else "image freed" if left is None else "names removed, image still used by other tags"
        raise Skip(f"{reason}; old shadow: {state} ({len(removed)} of {len(names)} names removed)") from None
    before = free()
    started = clock()
    try:
        result = docker("pull", "--quiet", reference, timeout=PULL_SECONDS)
    except subprocess.TimeoutExpired:
        return {**sample, "result": "timeout", "seconds": round(clock() - started, 1), "free_before": before, "free_after": free()}
    seconds = round(clock() - started, 1)
    if result.returncode != 0:
        return {**sample, "result": "failed", "reason": last_line(result), "seconds": seconds, "free_before": before, "free_after": free()}
    image = docker.inspect(reference) or {}
    problems = [name for name, ok in [
        ("id", image.get("Id") in {plan["manifest_digest"], plan["config_id"]}),
        ("layers", image.get("RootFS", {}).get("Layers") == plan["rootfs_layers"]),
        ("platform", image.get("Os") == plan["os"] and image.get("Architecture") == plan["architecture"]),
    ] if not ok]
    if problems:
        # Remove only the name this pull added, never one that was there before; the old shadow stays usable.
        if not existed:
            docker("image", "rm", reference)
        return {**sample, "result": "mismatch", "reason": ",".join(problems), "seconds": seconds, "free_before": before, "free_after": free()}
    outcome = {**sample, "result": "ok", "seconds": seconds}
    tagged = docker("image", "tag", reference, SHADOW_TAG)
    if tagged.returncode != 0:
        # Without the tag the next run cannot find this image as its baseline: not a usable sample. Take back only
        # the name this pull created; the old shadow and its names stay exactly as they were.
        if not existed:
            docker("image", "rm", reference)
        return {**outcome, "result": "tag-failed", "reason": last_line(tagged), "free_before": before, "free_after": free()}
    else:
        # The previous shadow is no longer needed as a base once the new one is pulled, checked and tagged.
        # Remove only our exact registry names, never by image ID and never with -f: in Docker's classic store
        # the ID can be a formal release's, whose own tags must stay.
        for name in held:
            if name != reference:
                removed = docker("image", "rm", name)
                if removed.returncode != 0:
                    outcome["keep"] = "old shadow kept: " + last_line(removed)
    return {**outcome, "free_before": before, "free_after": free()}


def locked(path, seconds, action, sleep=time.sleep):
    with os.fdopen(os.open(path, os.O_RDWR | os.O_NOFOLLOW), "r+") as lock:
        for _ in range(seconds):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                sleep(1)
        else:
            raise Skip("release lock busy")
        return action()


def report(plan, outcome):
    """One JSON line; the estimate and bundle size sit next to the measurement."""
    keys = ("sha", "reference", "total_bytes", "new_bytes", "previous", "bundle_bytes")
    return json.dumps({**outcome, **{key: plan[key] for key in keys if key in plan}}, sort_keys=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    fetching = commands.add_parser("fetch")
    fetching.add_argument("sha")
    fetching.add_argument("bundle", type=Path)
    fetching.add_argument("output", type=Path)
    pulling = commands.add_parser("pull")
    pulling.add_argument("plan", type=Path)
    pulling.add_argument("manifest", type=Path, help="this release's release-manifest.json, for the capacity check")
    pulling.add_argument("--basis", type=Path, help="the operator's explicit active bundle, as given to release-transfer.py")
    args = parser.parse_args()
    if args.command == "fetch":
        try:
            require(re.fullmatch(r"[a-f0-9]{40}", args.sha), "Expected a full commit SHA")
            plan = fetch(args.sha, args.bundle.resolve())
        except Exception as error:  # the shadow never stops a release
            plan = {"result": "skipped", "reason": f"{type(error).__name__}: {str(error)[:200]}", "sha": args.sha}
        with args.output.open("w") as stream:
            json.dump(plan, stream)
        print(json.dumps({key: plan[key] for key in ("result", "reason", "reference") if key in plan}))
        return
    plan = {}
    try:
        plan = json.loads(args.plan.read_text())
        if plan.get("result") == "skipped":
            outcome = {"result": "skipped", "reason": plan.get("reason", "")}
        else:
            docker = Docker()

            def check(planned):
                root = docker("info", "--format", "{{.DockerRootDir}}")
                if root.returncode != 0 or not root.stdout.strip().startswith("/"):
                    raise Skip("Docker data directory unknown")
                return capacity(planned, args.manifest, Path(root.stdout.strip()), lambda: measured_persistent(docker),
                                staged=lambda: staged_image_tar_bytes(basis=args.basis))

            outcome = locked(LOCK, LOCK_SECONDS, lambda: pull(plan, docker, check))
    except Skip as reason:
        outcome = {"result": "skipped", "reason": str(reason)}
    except Exception as error:
        outcome = {"result": "failed", "reason": f"{type(error).__name__}: {str(error)[:200]}"}
    print(report(plan, outcome))


if __name__ == "__main__":
    main()
