#!/usr/bin/env python3
"""The publishing half of the automatic update: decide, sign, hand over, watch (TASK-1051).

verify.yml runs these when main is released by hand with the input `basis`:
  record   what the server is to be told, worked out from git and the registry alone; refuses what a person must settle
  offer    the same again on a clean machine, signed as this workflow run, checked the way the server checks it, and put
           behind the registry tag server-release
  watch    follow the public site until the new version is there to stay; anything else fails the run, and GitHub tells
           whoever started it
release-revoke.yml runs `revoke`, which takes one version back. None of them runs application code or installs anything.
"""
import argparse
import base64
import contextlib
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.request

import auto_update
from auto_update import BUNDLE_TYPE, COMMIT, MANIFEST_TYPE, OWNER_ID, PACKAGE, RECORD_TYPE, REGISTRY, REPOSITORY, TAGS, TOOLS, sha256, stamp

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SITE = "https://aiminingpolicy.com"
API = "https://api.github.com/repos/Crhis-CP/AI-MINE"
BOARD = 348  # The issue where a release's review is written down.
# Pages beyond the updater's own few that must answer after the switch as they did before it. None depends on data. A
# page taken away on purpose leaves this list in the same change.
PAGES = ("/metals", "/hot", "/topics", "/changelog", "/agent", "/feedback", "/privacy", "/en")
RELEASE_DAYS, REVOKE_HOURS = 7, 24

# What the previous program cannot live with. The server never installs such a release without a person there. The review looks
# at every other database change as well; this list only keeps the well-known ones from depending on that.
NAME = r'(?:"[^"]+"|[^\s",;]+)'
IRREVERSIBLE = re.compile(
    r"\bDROP\s+(?!NOT\s+NULL\b|(?:CONSTRAINT|TRIGGER|POLICY|RULE|INDEX)\s+(?!(?:CASCADE|RESTRICT)\b)[\"\w])|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bTHEN\s+DELETE\b|\bRENAME\b"
    rf"|\bDETACH\s+PARTITION\b|\bALTER\s+(?:COLUMN\s+|ATTRIBUTE\s+)?{NAME}\s+(?:SET\s+DATA\s+)?TYPE\b|\bSET\s+NOT\s+NULL\b|\bSET\s+SCHEMA\b", re.I)
# A column every new row must fill, which the previous program does not. COLUMN itself may be left out; a word in quotes is no DEFAULT.
DEFAULT = r"(?<!')\bDEFAULT\b(?!')"
MUST_BE_FILLED = re.compile(
    rf"\bADD\s+(?:COLUMN\s+)?(?!(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE|VALUE|GENERATED)\b)(?:(?!\bADD\b|{DEFAULT}|\bGENERATED\b)[^;])*?"
    rf"(?:\bNOT\s+NULL\b|\bPRIMARY\s+KEY\b)(?!(?:(?!\bADD\b)[^;,])*{DEFAULT})", re.I)
QUOTED = re.compile(r"'(?:[^']|'')*'" + r'|"(?:[^"]|"")*"')
# What PostgreSQL's lexer takes whole: a comment starts only outside strings, quoted names and dollar-quoted bodies.
PIECE = re.compile(r"""--[^\n]*|/\*|(?<![\w$])e'(?:[^'\\]|\\.|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|(?<![\w$])\$(?:[a-z_]\w*)?\$""", re.I | re.S)


class Refused(Exception):
    """The release does not go on; the message says what a person has to do."""


def require(condition, message):
    if not condition:
        raise Refused(message)


def git(*args):
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, check=True).stdout


def ask(url, token=None, method="GET", body=None, headers=None, limit=4 * 1024 * 1024):
    """(status, headers, body). A refusal by the other side is an answer, not an exception."""
    request = urllib.request.Request(url, data=body, method=method, headers={
        "User-Agent": "release-offer", **({"Authorization": token} if token else {}), **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, response.headers, response.read(limit)
    except urllib.error.HTTPError as error:
        return error.code, error.headers, error.read(limit)


def live_release(tries=5, pause=10):
    """What the public site says it runs, or None. Requests from abroad fail now and then at the CDN, so one is no answer."""
    for number in range(tries):
        try:
            status, _, body = ask(SITE + "/api/health", headers={"Accept": "application/json"})
            value = json.loads(body) if status == 200 else None
            if isinstance(value, dict) and value.get("ok") is True and re.fullmatch(r"[0-9a-f]{12}", str(value.get("release"))):
                return value
        except (OSError, ValueError, http.client.HTTPException):
            pass
        if number + 1 < tries:
            time.sleep(pause)
    return None


# --- what the record says ------------------------------------------------------------------------------------------

def statements(text):
    """The SQL without its comments. What strings and bodies hold stays: a DO block or a function hides its statements in one."""
    out, at = [], 0
    while found := PIECE.search(text, at):
        piece, before, at = found[0], at, found.end()
        out.append(text[before:found.start()])
        if piece == "/*":
            depth = 1  # PostgreSQL's comments nest.
            while depth and (mark := re.compile(r"/\*|\*/").search(text, at)):
                depth, at = depth + (1 if mark[0] == "/*" else -1), mark.end()
            at = len(text) if depth else at
        elif piece.startswith("$"):
            end = text.find(piece, at)
            end = len(text) if end < 0 else end
            out.append(f" {statements(text[at:end])} ")
            at = end + len(piece)
        elif not piece.startswith("--"):
            out.append(piece)
        out.append(" ")
    return "".join(out) + text[at:]


def cannot_be_undone(sql):
    """What EXECUTE runs stands in quotes, and so does a name or a value that only reads like a DEFAULT: looked at with and without."""
    text = statements(sql)
    return bool(IRREVERSIBLE.search(text) or MUST_BE_FILLED.search(text) or MUST_BE_FILLED.search(QUOTED.sub("x", text)))


def migration_name(path):
    """As scripts/migrations/inventory.ts names it: central files by their place in the folder, a module's by its path."""
    if path.startswith("database/migrations/") and path.endswith(".sql"):
        return path.removeprefix("database/migrations/")
    return path if re.fullmatch(r"modules/[^/]+/migrations/.+\.sql", path) else None


def queue_library(commit):
    """pg-boss brings its own tables up to its own version when the new worker starts, and an older one then refuses them. npm may
    keep more than one copy; which of them the worker takes is not worked out here."""
    packages = json.loads(git("show", f"{commit}:package-lock.json"))["packages"]
    return " and ".join(entry["version"] for name, entry in sorted(packages.items()) if name.endswith("node_modules/pg-boss"))


def database_changes(basis, sha):
    """(new migrations, whatever cannot be undone). History is never rewritten."""
    new, irreversible = [], []
    for line in git("diff", "--no-renames", "--name-status", basis, sha, "--", "database/migrations", "modules").splitlines():
        status, path = line.split("\t", 1)
        name = migration_name(path)
        if not name:
            continue
        require(status == "A", f"已经发布过的数据库改动 {name} 被改过或删掉了，不能发布")
        new.append(name)
        if cannot_be_undone(git("show", f"{sha}:{path}")):
            irreversible.append(name)
    before, after = queue_library(basis), queue_library(sha)
    return sorted(new), sorted(irreversible) + ([f"pg-boss {before} > {after}"] if before != after else [])


def lines_said(text):
    """A comment's own lines. What stands indented, in a code block or in an HTML comment only shows what to write."""
    fence, said = None, []
    for line in re.sub(r"<!--.*?(?:-->|\Z)", "", text, flags=re.S).splitlines():
        mark = re.match(r" {0,3}(`{3,}|~{3,})", line)
        if fence:
            fence = None if mark and mark[1].startswith(fence) and not line.strip(" `~") else fence
        elif mark:  # With a second one on the same line it is code within a line, and opens nothing.
            fence = None if mark[1][0] == "`" and "`" in line[mark.end():] else mark[1]
        elif not line[:1].isspace():
            said.append(" ".join(re.sub(r"[`*]", "", line).split()))
    return said


def check_review(url, basis, sha, names, token):
    """The review is a comment by the owner's account on the board that passes exactly this range in a line of its own and
    names every database change in it: whoever writes a name down has opened the file."""
    found = re.fullmatch(re.escape(REPOSITORY) + rf"/issues/{BOARD}#issuecomment-(\d+)", url or "")
    require(found, f"review 要填 #{BOARD} 里整体审查结论那条留言的链接")
    status, _, body = ask(f"{API}/issues/comments/{found[1]}", token and f"Bearer {token}", headers={"Accept": "application/vnd.github+json"})
    require(status == 200, f"读不到审查留言（HTTP {status}）")
    comment = json.loads(body)
    require(str((comment.get("user") or {}).get("id")) == OWNER_ID, "审查留言不是仓库所有者账号写的")
    require(str(comment.get("issue_url", "")).endswith(f"/issues/{BOARD}"), f"审查留言不在 #{BOARD}")
    text = comment.get("body") or ""
    passed = f"整体审查通过 {basis[:12]}..{sha[:12]}"
    require(passed in lines_said(text), f"审查留言里没有读到单独一行“{passed}”：要顶格写在留言开头，前面不要有列表或代码框")
    unnamed = [name for name in names if Path(name).name not in text]
    require(not unnamed, "审查留言要逐个点名这一版的数据库改动，还缺：" + "、".join(unnamed))


def file_hash(path):
    return hashlib.sha256((ROOT / path).read_bytes()).hexdigest()


def run_identity(kind, sha, seconds):
    created = time.time()
    return {"version": 1, "kind": kind, "number": int(os.environ["GITHUB_RUN_NUMBER"]), "attempt": int(os.environ["GITHUB_RUN_ATTEMPT"]),
            "run_id": int(os.environ["GITHUB_RUN_ID"]), "created_at": stamp(created), "expires_at": stamp(created + seconds), "sha": sha}


def build_record(basis, sha, review, selection, registry, token):
    require(COMMIT.fullmatch(basis or ""), "basis 要填线上版本的完整提交号（40 位）")
    require(git("rev-parse", "HEAD").strip() == sha and not git("status", "--porcelain", "--untracked-files=no").strip(), "签出的不是要发布的那个提交")
    require(basis != sha, "要发布的就是线上这一版，没有东西可更新")
    require(subprocess.run(["git", "-C", str(ROOT), "merge-base", "--is-ancestor", basis, sha], capture_output=True).returncode == 0,
            "线上版本不在这次发布的历史里，自动更新只能往前走")
    live = live_release()
    if live:
        require(live["release"] == basis[:12], f"线上现在是 {live['release']}，不是 {basis[:12]}")
    else:
        print("::warning::读不到公网上的线上版本；服务器装之前会自己再核对一次")
    new, irreversible = database_changes(basis, sha)
    check_review(review, basis, sha, new + [name for name in irreversible if name not in new], token)
    published, measured = (json.loads((registry / name).read_text()) for name in ("registry.json", "release-manifest.json"))
    require(published["sha"] == sha == measured["source"]["sha"] and published["repository"] == f"{REGISTRY}/{PACKAGE}", "镜像登记不是这个提交的")
    record = {
        **run_identity("release", sha, RELEASE_DAYS * 86400), "basis": basis,
        "image": {"digest": published["manifest_digest"], "config": published["config_id"],
                  "compressed_bytes": sum(layer["size"] for layer in published["layers"]), "unpacked_bytes": measured["image"]["layer_tar_bytes"]},
        "host": {name: file_hash(name) for name in ("docker-compose.yml", "deploy/Caddyfile")},
        "tools": {name: file_hash(f"deploy/{name}") for name in TOOLS}, "updater": auto_update.PROTOCOL, "selection": selection or None,
        "migrations": new, "irreversible": irreversible, "pages": list(PAGES), "review": review}
    auto_update.parse_record(json.dumps(record).encode(), "release")
    if irreversible:
        print("::warning::含退不回去的数据库改动，服务器会等人确认：" + "、".join(irreversible))
    return record


# --- signing and handing over --------------------------------------------------------------------------------------

def sign(record):
    raw = json.dumps(record, ensure_ascii=False, separators=(",", ":")).encode()
    done = subprocess.run(["node", str(HERE / "sign-release.ts")], input=raw, capture_output=True, timeout=300)
    require(done.returncode == 0, "签名没有成功：" + done.stderr.decode(errors="replace")[-800:])
    return raw, done.stdout.strip()


def check_signature(raw, bundle, record):
    """With the program, the trust root and the comparison the server uses: what it would refuse is never handed over."""
    given = json.dumps({name: base64.b64encode(value).decode() for name, value in
                        (("record", raw), ("bundle", bundle), ("root", (HERE / "sigstore-root.json").read_bytes()))})
    done = subprocess.run(["node", str(HERE / "verify-release.ts")], input=given, capture_output=True, text=True, timeout=120)
    answer = json.loads(done.stdout.strip().splitlines()[-1])
    require(answer.get("ok") is True, f"自验没有通过（{answer.get('reason')}）。若签名服务换了证书机构，见 docs/runbooks/auto-update.md“签名的信任根”")
    auto_update.check_claims(answer, raw, auto_update.parse_record(raw, record["kind"]))


def descriptor(kind, data, embed=True):
    return {"mediaType": kind, "digest": "sha256:" + sha256(data), "size": len(data), **({"data": base64.b64encode(data).decode()} if embed else {})}


def manifest_for(raw, bundle):
    """Both files travel inside the manifest (OCI's `data` field), so the server needs one request and follows no redirect."""
    empty = b"{}"
    value = {"schemaVersion": 2, "mediaType": MANIFEST_TYPE, "artifactType": RECORD_TYPE, "config": descriptor("application/vnd.oci.empty.v1+json", empty),
             "layers": [descriptor(RECORD_TYPE, raw), descriptor(BUNDLE_TYPE, bundle)]}
    data = json.dumps(value).encode()
    require(len(data) <= 60 * 1024, "发布单太大，服务器不收")
    return data, [empty, raw, bundle]


def push(tag, raw, bundle, user, secret):
    """Whether the registry said that it took them. False: the last answer got lost, and only reading back can tell."""
    base = f"https://{REGISTRY}/v2/{PACKAGE}"
    basic = "Basic " + base64.b64encode(f"{user}:{secret}".encode()).decode()
    status, _, body = ask(f"https://{REGISTRY}/token?service={REGISTRY}&scope=repository:{PACKAGE}:pull,push", basic)
    require(status == 200, f"镜像仓库不给写权限（HTTP {status}）")
    token = "Bearer " + json.loads(body)["token"]
    data, blobs = manifest_for(raw, bundle)
    for blob in blobs:
        digest = "sha256:" + sha256(blob)
        if ask(f"{base}/blobs/{digest}", token, "HEAD")[0] == 200:
            continue
        status, headers, _ = ask(f"{base}/blobs/uploads/", token, "POST", b"")
        require(status == 202 and headers.get("Location"), f"镜像仓库不接收内容（HTTP {status}）")
        place = urllib.request.urljoin(f"https://{REGISTRY}/", headers["Location"])
        status, _, _ = ask(f"{place}{'&' if '?' in place else '?'}digest={digest}", token, "PUT", blob, {"Content-Type": "application/octet-stream"})
        require(status == 201, f"内容没有传上去（HTTP {status}）")
    try:
        status, _, _ = ask(f"{base}/manifests/{tag}", token, "PUT", data, {"Content-Type": MANIFEST_TYPE})
    except (OSError, http.client.HTTPException) as error:
        print(f"::warning::放上去的时候连接断了，读回来看有没有放上：{error}")
        return False
    if status >= 500:  # From a gateway on the way, when the registry itself may have taken it.
        print(f"::warning::镜像仓库回了 HTTP {status}，读回来看有没有放上")
        return False
    require(status == 201, f"发布单没有放上去（HTTP {status}）")
    return True


def current(kind, reader):
    """The instruction behind the tag, or None. What the server would not accept never stands in the way of a good one."""
    try:
        found = reader.fetch(TAGS[kind])
        if not found:
            return None
        record = auto_update.parse_record(found[0], kind)
        check_signature(*found, record)
        return record
    except (Refused, auto_update.Problem) as error:
        if getattr(error, "code", None) == "unreachable":
            raise
        print(f"::warning::{TAGS[kind]} 上现有的内容服务器不会认，直接换掉：{error}")
        return None


def build_revocation(sha):
    """Carries on what the tag says now: a tag holds only the last one, and the server may not have read that yet. An entry
    counts for nothing once every release signed before it has run out."""
    require(COMMIT.fullmatch(sha), "要填被作废版本的完整提交号（40 位）")
    require(subprocess.run(["git", "-C", str(ROOT), "merge-base", "--is-ancestor", sha, "HEAD"], capture_output=True).returncode == 0, "main 上没有这个提交")
    known = current("revoke", auto_update.Updater(root="/nonexistent"))
    earlier = [*known["earlier"], {name: known[name] for name in ("sha", "run_id", "expires_at")}] if known else []
    return {**run_identity("revoke", sha, REVOKE_HOURS * 3600),
            "earlier": [item for item in earlier if auto_update.moment(item["expires_at"]) > time.time() - 8 * 86400][-50:]}


def hand_over(record, user, secret):
    """Signed, checked, put behind its tag. True when it was read back as well; not being able to undoes nothing."""
    kind, reader = record["kind"], auto_update.Updater(root="/nonexistent")
    known = current(kind, reader)
    require(not known or auto_update.order(known) < auto_update.order(record), f"已经有更新的一份（运行 {known and known['run_id']}），这一份不再发出"
            + ("。要作废的这一版若还没有作废，重新触发一次，不要重跑这次运行" if kind == "revoke" else ""))
    if kind == "release" and (taken := current("revoke", reader)):
        later = [item["run_id"] for item in [taken, *taken["earlier"]] if item["sha"] == record["sha"] and item["run_id"] > record["run_id"]]
        require(not later, f"这一版在签发之前已经作废（运行 {later and later[0]}）。真要再发，重新触发一次，不要重跑这次运行")
    raw, bundle = sign(record)
    check_signature(raw, bundle, record)
    taken = push(TAGS[kind], raw, bundle, user, secret)
    for _ in range(6):
        with contextlib.suppress(auto_update.Problem):
            if reader.fetch(TAGS[kind]) == (raw, bundle):
                return True
        time.sleep(10)
    require(taken, "没有等到镜像仓库确认，之后也没能读到它，多半没有放上去：对这次运行选“重跑失败的作业”")
    return False


# --- afterwards ----------------------------------------------------------------------------------------------------

UNDER_WAY = ("installing", "observing", "rolling_back", "error")
PATIENT = ("retry", "busy", "download", "superseded", "interrupted")  # The server tries again by itself.
STUCK = {"paused": "自动更新被暂停了", "shadow": "服务器上的自动更新还没有启用", "host": "要先在服务器上换底层配置或更新程序",
         "irreversible": "有退不回去的数据库改动，要有人在服务器上运行 confirm；确认之后可以对这次运行选“重跑失败的作业”接着盯",
         "basis": "线上已经不是发布单的基线版本", "revoked": "这一版被作废了", "failed": "这一版试过，已经退回", "patched": "线上程序被手工改过",
         "mixed": "服务器上的版本对不上", "topology": "服务和更新程序认识的不一样", "scoring": "评分标准没有确认", "migrations": "数据库里的改动对不上", "expired": "发布单过期",
         "refused": "服务器不认这份发布单的签名", "verifier": "服务器上的验签程序没有跑起来", "disk": "服务器硬盘不够", "memory": "服务器内存不够",
         "unreachable": "服务器连不上镜像仓库，连上后会自己继续", "image": "下载到的镜像和发布单对不上", "error": "上一次安装或退回没有收拾完，请马上看",
         "stale": "服务器上的更新程序超过半小时没有动静，看 systemctl status aimine-auto-update.timer",
         "handover": "有人在服务器上接手，自动更新停着；交还（resume）之后才会装"}


def silent(update, now):
    """Whether the server's updater last spoke more than half an hour ago. While it is at work it speaks twice a minute."""
    with contextlib.suppress(KeyError, TypeError, ValueError):
        return now - dt.datetime.fromisoformat(update["at"]).timestamp() > 30 * 60
    return False


def follow(basis, sha, hours, look=live_release, clock=time.monotonic, sleep=time.sleep, say=print, now=time.time):
    """Returns when the new version is there to stay; raises Refused with what is known otherwise. The server may go back for as
    long as it watches the new version: 45 minutes and the way back. The site says when that is over; if it does not, an hour is enough."""
    old, new, end = basis[:12], sha[:12], clock() + hours * 3600
    answered, arrived, since, blocked, shown = clock(), False, None, None, None
    while True:
        moment, value = clock(), look()
        if value:
            since = since if moment - answered < 5 * 60 else None  # It may have been away in between.
            answered, release, update = moment, value["release"], value.get("update") or {}
            phase, reason, ours = update.get("phase"), update.get("reason"), update.get("candidate") in (None, new)
            line = f"线上 {release}" + (f"，更新程序：{phase} {reason or ''}".rstrip() if update else "")
            if line != shown:
                say(line)
                shown = line
            if release == new:
                arrived, since = True, moment if since is None else since
                stayed = moment - since
                if phase not in UNDER_WAY and stayed >= (20 if update else 60) * 60:
                    return
                require(stayed < 75 * 60, f"新版本 {new} 已经在线一个多小时，服务器还没有说盯完。看后台“设置”页里自动更新的状态")
            else:
                require(not arrived, f"新版本 {new} 上线后又退回了 {release}。原因看后台“设置”页或服务器日志；网站仍在正常服务")
                require(release == old, f"线上变成了 {release}，既不是旧版也不是这次的新版：后来又签发过一版，或者有人在手工发布")
                require(moment < end, f"等了 {hours:g} 小时，线上还是 {old}。看后台“设置”页里自动更新的状态，或服务器上 systemctl status aimine-auto-update.timer")
            # What it says about another version is not about this one; what it waits for by itself is no trouble.
            stuck = (phase == "error" or not arrived and phase in ("blocked", "paused")) and ours and reason not in PATIENT and (reason or phase)
            stuck = "stale" if not arrived and (phase == "stale" or phase in UNDER_WAY and silent(update, now())) else stuck
            blocked = (blocked if blocked and blocked[0] == stuck else (stuck, moment)) if stuck else None
            require(not blocked or moment - blocked[1] < 15 * 60, f"服务器停在这里 15 分钟了：{STUCK.get(stuck, f'原因代号 {stuck}，看后台“设置”页或服务器日志')}")
        require(moment - answered < 20 * 60, "公网健康接口连续 20 分钟没有正常回答，请马上看网站")
        sleep(60)


def summary(text):
    print(text)
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(path, "a") as stream:
            stream.write(re.sub(r"^::\w+::", "", text) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("record", "offer"):
        command = commands.add_parser(name)
        command.add_argument("--registry", type=Path, required=True, help="the files this run's publish-image job left")
        if name == "record":
            command.add_argument("--output", type=Path, required=True)
    commands.add_parser("watch").add_argument("--hours", type=float, default=4, help="how long the old version may still be there")
    commands.add_parser("revoke")
    args = parser.parse_args()
    env = os.environ
    sha, basis = env.get("RELEASE_SHA", ""), env.get("BASIS", "")
    try:
        if args.command in ("record", "offer"):
            record = build_record(basis, sha, env.get("REVIEW", ""), env.get("SELECTION", ""), args.registry, env.get("GITHUB_TOKEN"))
            if args.command == "record":
                args.output.write_text(json.dumps(record, ensure_ascii=False, indent=1) + "\n")
            else:
                read_back = hand_over(record, env["GITHUB_ACTOR"], env["GITHUB_TOKEN"])
                summary(f"已签发 `{sha[:12]}`（装在 `{basis[:12]}` 上）。服务器 5 分钟内看到，等待期满后自动安装。")
                if not read_back:  # Offered all the same, so the next job has to watch.
                    summary("::warning::发布单放上去了，但没能读回来核对；服务器会自己核验，下一个作业照常盯着")
        elif args.command == "watch":
            follow(basis, sha, args.hours)
            summary(f"`{sha[:12]}` 已在公网稳定运行，服务器也盯完了。")
        else:
            require(hand_over(build_revocation(sha), env["GITHUB_ACTOR"], env["GITHUB_TOKEN"]), "作废单放上去了，但没能读回来核对。再运行一次；等不及就用“暂停”")
            summary(f"已作废 `{sha[:12]}`。等着装的会丢掉；24 小时内自动装上的，服务器通常 5 分钟内退回上一版。\n\n"
                    "自动更新正暂停着的话，服务器不会动网站：要退，在服务器上运行 `rollback`，或者解除暂停。")
    except (Refused, auto_update.Problem) as error:
        summary(f"::error::{error}")
        return 1
    except (OSError, http.client.HTTPException, subprocess.SubprocessError) as error:
        summary(f"::error::连接、文件或命令出错，没有做完：{error}。对这次运行选“重跑失败的作业”")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
