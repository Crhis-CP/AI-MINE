"""Remove only known program-bundle files for releases outside the live rollback window, then cached layers that no
protected release names."""
import argparse
import fcntl
import json
import os
import re
import stat
import sys
import time
from pathlib import Path

FILES = {"release-manifest.json", "verify-receipt.json", "image.tar.gz", "source.tar.gz"}
KNOWN = FILES | {"registry.json"}  # a layer-route release has the record instead of the image (TASK-0764)
LOCAL_TOP = {"files", "registry", "proof.json", "transfer.stats", "layers.json", "layers.log", "layers.stats", "prepare.json", "protect.json", "channel-release.json"}
SERVER_TOP = {"files", "previous", "basis", "channel-release.json"}


# The live release and one rollback (Owner 2026-12-06, TASK-0792; was two rollbacks), as in release-retention.py.
KEEP_RELEASES = 2


def protected_history(ops, sha):
    """Read the live version and its rollback identity from successful release evidence (TASK-0792: one rollback)."""
    history = {}
    prefix = sha[:12]
    first = True
    seen = set()
    while len(set(history.values())) < KEEP_RELEASES and prefix not in seen:
        seen.add(prefix)
        good = []
        for journal in ops.glob(f"release-{prefix}-*.json"):
            row = json.loads(journal.read_text())
            if row.get("phase") == "deployed_origin_verified" and re.fullmatch(prefix + "[a-f0-9]{28}", row.get("sha", "")):
                good.append(row)
        if len(good) != 1 or (first and not good[0]["sha"].startswith(sha)):  # sha: the full SHA, or the live 12-character prefix
            break
        first = False
        backup = Path(good[0]["backup"])
        try:
            image = (backup / "candidate-image.txt").read_text().strip()
            old = (backup / "previous-image.txt").read_text().strip()
            prior = json.loads((backup / "previous-health.json").read_text())
        except FileNotFoundError:
            break
        if not all(re.fullmatch("sha256:[a-f0-9]{64}", x) for x in (image, old)) or prior.get("ok") is not True or prior.get("db") != "ok":
            break
        if prefix in history and history[prefix] != image:
            return {}
        history[prefix] = image
        prefix = prior.get("release", "")
        if not re.fullmatch("[a-f0-9]{12}", prefix) or prefix in seen:
            break
        history[prefix] = old
    return history


def release_files(folder, sha):
    """Names in one bundle or layer-route folder of this release, or None when anything there is unexpected."""
    if not folder.is_dir() or folder.is_symlink():
        return None
    entries = list(folder.iterdir())
    names = {p.name for p in entries}
    if names - KNOWN or "release-manifest.json" not in names or any(p.is_symlink() or not p.is_file() for p in entries):
        return None
    if json.loads((folder / "release-manifest.json").read_text())["source"]["sha"] != sha:
        return None
    return names


def remove_bundle(directory, sha, local):
    if not re.fullmatch("[a-f0-9]{40}", sha) or not directory.is_dir() or directory.is_symlink():
        return
    entries = list(directory.iterdir())
    top = {p.name for p in entries}
    if "channel-release.json" not in top or top - (LOCAL_TOP if local else SERVER_TOP) or any(p.is_symlink() for p in entries):
        return
    folders = {name: release_files(directory / name, sha) for name in top & {"files", "registry"}}
    if not folders or None in folders.values():
        return
    regular = top - {"files", "registry", "basis"}
    if not all((directory / n).is_file() for n in regular):
        return
    if "basis" in top and (not (directory / "basis").is_dir() or any((directory / "basis").iterdir())):
        return
    for name, names in folders.items():
        for file in names:
            (directory / name / file).unlink()
        (directory / name).rmdir()
    for name in regular:
        (directory / name).unlink()
    if "basis" in top:
        (directory / "basis").rmdir()
    directory.rmdir()


IN_FLIGHT_SECONDS = 24 * 3600


def complete(history):
    """Layers are pruned only while the live release and its rollback are both proved; otherwise nothing is."""
    return isinstance(history, dict) and len(set(history.values())) >= KEEP_RELEASES


def prune(root, local, history, sha):
    """The entry every caller uses: after a successful release, and at the start of every release attempt
    (oci_cache.py protect, then release-one.sh for the operator), so abandoned candidates are let go even while
    releases keep failing, whichever route they take."""
    return prune_layers(root, local, set(history) | {sha[:12]}) if complete(history) else 0


def prune_layers(root, local, keep, now=None, grace=IN_FLIGHT_SECONDS):
    """Remove cached blobs that no protected release names (TASK-0764). Protected: the live and rollback releases
    and this candidate (keep: their 12-character prefixes), and any release folder touched within `grace`, which may be
    another candidate still in transfer or awaiting recovery. An abandoned candidate older than that no longer pins its
    layers; its folder stays as it is. Any doubt about a protected record keeps everything."""
    blobs = root / "blobs" / "sha256"
    if (root / "blobs").is_symlink() or blobs.is_symlink() or not blobs.is_dir():
        return 0
    now = time.time() if now is None else now
    pins = set()
    try:
        for record in root.glob("*/registry/registry.json" if local else "channel-*/files/registry.json"):
            folder = record.parent.parent
            sha = folder.name.removeprefix("channel-")
            touched = max(p.lstat().st_mtime for p in [folder, *folder.rglob("*")])
            if sha[:12] not in keep and touched < now - grace:
                continue
            if record.is_symlink() or not record.is_file():
                return 0
            value = json.loads(record.read_text())
            pins |= {value["manifest_digest"], value["config_id"], *(layer["digest"] for layer in value["layers"])}
    except (OSError, ValueError, KeyError, TypeError):
        return 0
    removed = 0
    for path in blobs.iterdir():
        if re.fullmatch("[a-f0-9]{64}", path.name) and "sha256:" + path.name not in pins:
            path.unlink()
            removed += 1
    # Half-written blobs: an interrupted rsync's partial files on the server, an interrupted download's temporary
    # files on the operator machine. The caller holds the lock every transfer or download holds, so none is in flight;
    # a recent one is kept so the next attempt resumes it.
    partial = blobs / ".rsync-partial" if not local else blobs
    if partial.is_dir() and not partial.is_symlink():
        for path in partial.iterdir():
            info = path.lstat()
            if (not local or path.name.startswith(".download-")) and stat.S_ISREG(info.st_mode) and info.st_mtime < now - grace:
                path.unlink()
                removed += 1
    return removed


def clean(root, sha, history, local):
    prefix = "" if local else "channel-"
    current = root / (prefix + sha)
    if current.is_symlink() or not current.is_dir() or sha[:12] not in history:
        return
    marker = {"sha": sha, "image": history[sha[:12]]}
    record = current / "channel-release.json"
    if not record.exists():
        with record.open("x") as out:
            json.dump(marker, out)
    if record.is_symlink() or json.loads(record.read_text()) != marker:
        raise ValueError("Inconsistent channel completion record")
    if not complete(history):
        return
    for folder in root.glob(prefix + "*"):
        old = folder.name.removeprefix(prefix)
        if not re.fullmatch("[a-f0-9]{40}", old) or old[:12] in history or folder.is_symlink() or not folder.is_dir():
            continue
        record = folder / "channel-release.json"
        if not record.is_file() or record.is_symlink():
            continue
        receipt = json.loads(record.read_text())
        if receipt.get("sha") == old and re.fullmatch("sha256:[a-f0-9]{64}", receipt.get("image", "")) and receipt["image"] not in history.values():
            remove_bundle(folder, old, local)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("sha")
    parser.add_argument("--ops", type=Path)
    args = parser.parse_args()
    if not re.fullmatch("[a-f0-9]{40}", args.sha):
        parser.error("A full release SHA is required")
    history = protected_history(args.ops, args.sha) if args.ops else json.load(sys.stdin)
    clean(args.root, args.sha, history, not args.ops)
    if args.ops:
        prune(args.root, False, history, args.sha)  # the caller holds release.lock, which every import and transfer holds too
    elif (args.root / "blobs" / ".lock").is_file():
        with os.fdopen(os.open(args.root / "blobs" / ".lock", os.O_RDWR | os.O_NOFOLLOW), "r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)  # oci_cache.py fetch downloads under the same lock
            prune(args.root, True, history, args.sha)
    if args.ops:
        print(json.dumps(history))
