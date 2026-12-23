#!/usr/bin/env python3
"""Download the four files of an exact successful full verification of main; validate GitHub's archive digest first.

Which run (TASK-0773): a push to main and a release run by hand (verify.yml with publish=true, TASK-0771) both verify
fully and upload the four files, and two runs of one commit may hold different images. The bundle must be the image
the layer route chose, the server reserved room for, and the registry will tag release-<commit>:
- with --run and --attempt (release-one.sh passes the layer route's choice), exactly that run and attempt, or nothing;
- otherwise the layer route's rule: the newest run that pushed an image (an unexpired registry-release artifact), with
  its own four files, or nothing;
- when no run pushed one, the newest push of main. A run by hand that pushed nothing is never used.

A run that pushed an image counts however it ended (TASK-1051): the jobs after the push rehearse, sign and watch the
automatic release, and the manual one is needed most when they fail. They may also be run again alone, which raises the
run's attempt and leaves the files of the earlier one where they are.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

from release_artifact import FILES, file_info, require, verify_bundle

REPO = "Crhis-CP/AI-MINE"


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", "repos/" + REPO + "/" + path]))


def listed(api, path, key, pages=10):
    """Every entry of a paged GitHub list, 100 a page, at most `pages` pages: one more page is read to tell exactly
    pages * 100 entries from more, which are refused, not cut short. Kept here, not imported from oci_cache.py, so the
    bundle route does not depend on the layer route's code."""
    found = []
    for page in range(1, pages + 2):
        batch = api(f"{path}&per_page=100&page={page}" if "?" in path else f"{path}?per_page=100&page={page}")[key]
        require(page <= pages or not batch, f"More than {pages * 100} {key} listed for {path.split('?')[0]}")
        found += batch
        if len(batch) < 100:
            return found
    return found


def unpack(path, dest, checksum):
    require("sha256:" + file_info(path)["sha256"] == checksum, "GitHub artifact digest mismatch")
    names = [*FILES.values(), "release-manifest.json"]
    with zipfile.ZipFile(path) as package:
        require(sorted(package.namelist()) == sorted(names), "Expected exactly the four release files")
        for name in names:
            with package.open(name) as source, (dest / name).open("xb") as target:
                shutil.copyfileobj(source, target, 1024 * 1024)


def newest_first(runs):
    return sorted(runs, key=lambda r: (r.get("run_started_at") or r.get("created_at") or "", r["id"]), reverse=True)


def attempts(runs):
    """Each run once per attempt, the last one first, as if it were a run of its own. GitHub tells only how the last one ended."""
    return [{**run, "run_attempt": number, "conclusion": run["conclusion"] if number == run["run_attempt"] else None}
            for run in runs for number in range(run["run_attempt"], 0, -1)]


def artifact(sha, run, prefix):
    """The run's unexpired artifact of this attempt with that prefix: one, none (None), or an error when ambiguous."""
    name = f"{prefix}-{sha}-attempt-{run['run_attempt']}"
    found = [item for item in listed(api, f"actions/runs/{run['id']}/artifacts", "artifacts") if item["name"] == name and not item["expired"]]
    require(len(found) <= 1, f"Artifact {name} ambiguous")
    return found[0] if found else None


def choose(sha, candidates, run_id=None, attempt=None):
    """The run and its four-file artifact (see the module docstring), and whether it pushed an image."""
    if run_id is not None:
        bound = [r for r in candidates if str(r["id"]) == str(run_id) and str(r["run_attempt"]) == str(attempt)]
        published = bool(bound) and artifact(sha, bound[0], "registry-release") is not None
        require(published or bound and bound[0]["conclusion"] == "success", f"Run {run_id} attempt {attempt} is not a successful full main verification of this SHA")
        item = artifact(sha, bound[0], "verified-release")
        require(item is not None, f"The four files of run {run_id} attempt {attempt} are missing or expired")
        return bound[0], item, published
    for run in newest_first(candidates):
        if artifact(sha, run, "registry-release") is not None:
            item = artifact(sha, run, "verified-release")
            require(item is not None, f"The four files of run {run['id']}, which pushed this commit's image, are missing or expired")
            return run, item, True
    for run in newest_first([r for r in candidates if r["event"] == "push" and r["conclusion"] == "success"]):
        item = artifact(sha, run, "verified-release")
        if item is not None:
            return run, item, False
    raise ValueError("No unexpired four files for this SHA: run verify.yml on main with publish=true first (TASK-0771)")


def place(files, directory, sha, tree, checksum):
    """Keep the directory when it already holds these exact files; otherwise replace it with the files just verified:
    a retry with the same run reuses it, a retry that chose another run (another manifest) or a damaged one replaces it."""
    for leftover in directory.parent.glob(f"{directory.name}.replaced-*"):  # an earlier replacement cut short
        shutil.rmtree(leftover)
    if directory.exists():
        try:
            verify_bundle(directory, sha, tree, checksum)
            return "reused"
        except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
            stale = directory.with_name(f"{directory.name}.replaced-{os.getpid()}")
            directory.rename(stale)
            files.rename(directory)
            shutil.rmtree(stale)
            return "replaced"
    files.rename(directory)
    return "new"


def fetch(sha, directory, run_id=None, attempt=None):
    require(re.fullmatch(r"[a-f0-9]{40}", sha), "Expected a full commit SHA")
    require((run_id is None) == (attempt is None), "--run and --attempt go together")
    tree = api("git/commits/" + sha)["tree"]["sha"]
    runs = listed(api, "actions/workflows/verify.yml/runs?branch=main&head_sha=" + sha, "workflow_runs")
    candidates = [r for r in runs if r["head_sha"] == sha and r["head_branch"] == "main" and r["event"] in ("push", "workflow_dispatch")
                  and r["head_repository"]["full_name"] == REPO]
    require(candidates, "No full main verification for this SHA")
    run, item, published = choose(sha, attempts(candidates), run_id, attempt)
    directory.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory.parent) as temporary:
        tmp = Path(temporary)
        archive = tmp / "download.zip"
        with archive.open("xb") as f:
            subprocess.run(["gh", "api", f"repos/{REPO}/actions/artifacts/{item['id']}/zip"], stdout=f, check=True)
        files = tmp / "files"
        files.mkdir()
        unpack(archive, files, item["digest"])
        checksum = file_info(files / "release-manifest.json")["sha256"]
        manifest = verify_bundle(files, sha, tree, checksum)
        require(manifest["workflow"] == {"repository": REPO, "run_id": str(run["id"]), "run_attempt": str(run["run_attempt"])},
                "Manifest workflow does not match GitHub")
        directory_state = place(files, directory, sha, tree, checksum)
    return {"sha": sha, "tree": tree, "manifest_sha256": checksum, "source_sha256": manifest["source"]["sha256"], "run": run["html_url"],
            "run_id": str(run["id"]), "run_attempt": str(run["run_attempt"]), "event": run["event"], "published": published,
            "bound": run_id is not None, "directory": directory_state}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sha")
    parser.add_argument("directory", type=Path)
    parser.add_argument("--run", help="the run the layer route chose (TASK-0773)")
    parser.add_argument("--attempt")
    args = parser.parse_args()
    print(json.dumps(fetch(args.sha, args.directory, args.run, args.attempt)))
