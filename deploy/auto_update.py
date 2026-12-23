#!/usr/bin/env python3
"""Moves this server to the newest signed release, and back again when it misbehaves (TASK-1050).

aimine-auto-update.timer runs `tick` every five minutes: finish or undo an interrupted attempt, read the two signed
instructions (release, revoke), download, wait out the holding time, install, watch. The only thing it ever changes is
the image of api, web and worker (and the one-off setup): three keys in .env, and those containers. This program,
docker-compose.yml, the Caddyfile and the systemd units never come from a new version; a person puts them in place with
`install`. Going back is one function, roll_back(): it unpacks nothing and never restores or edits the database, so it
can be repeated from any point. The operator's manual is docs/runbooks/auto-update.md.
"""
import argparse
import base64
import contextlib
import datetime as dt
import errno
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

PROTOCOL = 1  # Raised only when a release needs an updater that can do more than the installed one.
PROJECT = "amp"
ROLES = ("api", "web", "worker")
SITE = ("api", "web")  # What readers meet; the worker may be away for a while without their noticing.
KEYS = ("APP_IMAGE", "AMP_RELEASE", "SELECTION_CONFIRMED_VERSION")  # All of .env this program may write.
REPOS = {"amp-app", "amp-release", "amp-rollback", "amp-retained"}  # Same ownership rule as release-retention.py.

REGISTRY, PACKAGE = "ghcr.io", "crhis-cp/ai-mine"
# Docker checks every byte against the signed digest, so a mirror can only be slow or absent. Instructions come from
# the registry itself: a mirror could withhold a revocation.
IMAGE_HOSTS = (("ghcr.nju.edu.cn", 20 * 60), (REGISTRY, 3 * 3600))
TAGS = {"release": "server-release", "revoke": "server-revoke"}
RECORD_TYPE = "application/vnd.aimine.instruction.v1+json"
BUNDLE_TYPE = "application/vnd.dev.sigstore.bundle+json"
INSTRUCTION_BYTES = 64 * 1024
MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json"

# Who may sign. Every value is compared for equality with the certificate; the numeric ids survive a renamed or
# re-registered account.
REPOSITORY = "https://github.com/Crhis-CP/AI-MINE"
REPOSITORY_ID, OWNER_ID = "1401522585", "278651942"
WORKFLOWS = {"release": "verify.yml", "revoke": "release-revoke.yml"}

CORE_PAGES = ("/", "/all", "/policies", "/api/v1/items?limit=1")  # Only what will always exist: a release brings the rest itself.
HEARTBEAT_SECONDS = 180
DATABASE_AWAY = "数据库没有应答"
NO_HEARTBEAT = "后台任务没有心跳"
GIB = 1024**3
DISK_FLOOR = 15 * GIB // 2
MEMORY_FLOOR = GIB
ORPHANS = r"^postgres: amp amp [0-9a-f.:]+\("  # Titles of the database's processes that serve a network client.
TRIES = 3
RESERVE = 64 * 1024 * 1024  # Set aside for going back: a version that fills the disk must not keep its place that way.
LOOK_SECONDS = 300
RETRY_SECONDS = 3600
REVOKE_SECONDS = 24 * 3600
SETUP, VERIFIER, PROBE, FILES = (f"{PROJECT}-update-{name}" for name in ("setup", "verify", "probe", "files"))
SANDBOX = ("--network", "none", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534",
           "--memory", "256m", "--cpus", "1", "--pids-limit", "64")
ENVIRONMENT = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root", "LANG": "C.UTF-8"}

TOOLS = {"auto_update.py": 0o755, "verify-release.ts": 0o644, "sigstore-root.json": 0o644, "release-retention.py": 0o755,
         "recovery_bindings.py": 0o644, "release_changelog.py": 0o644}
UNITS = ("aimine-auto-update.service", "aimine-auto-update.timer", "aimine-release-retention.service", "aimine-release-retention.timer")

COMMIT, SHORT = re.compile(r"[0-9a-f]{40}"), re.compile(r"[0-9a-f]{12}")
HASH, DIGEST = re.compile(r"[0-9a-f]{64}"), re.compile(r"sha256:[0-9a-f]{64}")
PINNED = re.compile(r"(?:[a-z0-9][a-z0-9./_-]{0,200}@)?sha256:[0-9a-f]{64}")
SELECTION = re.compile(r"selection-score(?:-global)?(?:-shared(?:-standard)?)?@[0-9a-f]{10,64}\+weights@[0-9a-f]{10,64}")
MIGRATION = re.compile(r"[a-z0-9_./-]{1,160}\.sql")
IRREVERSIBLE = re.compile(r"[\w./@> -]{1,200}", re.A)  # A migration, or something else that changes tables by itself: "pg-boss 1.2.3 > 1.3.0".
PAGE = re.compile(r"/[A-Za-z0-9/_.?=&%-]{0,200}")
REVIEW = re.compile(re.escape(REPOSITORY) + r"/(?:issues|pull)/\d+#[a-z_-]+\d+")

LISTED = '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Label "com.docker.compose.oneoff"}}'
CONTAINER = ('{"id":{{json .Id}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
             '"oneoff":{{json (index .Config.Labels "com.docker.compose.oneoff")}},"image":{{json .Image}},"running":{{json .State.Running}},'
             '"restarts":{{json .RestartCount}},"release":[{{range .Config.Env}}{{if eq (printf "%.12s" .) "AMP_RELEASE="}}{{json (slice . 12)}}{{end}}{{end}}]}')
INVENTORY = ('import {loadMigrationInventory} from "/app/scripts/migrations/inventory.ts";'
             'console.log(JSON.stringify(loadMigrationInventory("/app").map(({name,sha256})=>({name,sha256}))))')
SCORING = ('import {scoreConfirmationVersion,scoringConfirmed} from "@amp/backend/editorial/analyze";'
           'import {analysisPromptLayout,selectionRuleset} from "@amp/backend/config";'
           'console.log(JSON.stringify({needs:scoreConfirmationVersion(analysisPromptLayout(),selectionRuleset()),'
           'confirmed:scoringConfirmed(true,process.env.SELECTION_CONFIRMED_VERSION)}));process.exit(0)')


class Problem(Exception):
    """Why this program does not go on. The code is for programs, the message is what a person reads."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class Stopped(BaseException):
    """systemctl stop, a reboot or Ctrl-C; raised only where the work can be left or undone."""


def now():
    return time.time()


def clock():
    return time.monotonic()


def stamp(seconds):
    return dt.datetime.fromtimestamp(seconds, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def local(seconds):
    """For people: whoever reads these messages goes by Beijing time."""
    return dt.datetime.fromtimestamp(seconds, dt.timezone(dt.timedelta(hours=8))).strftime("%m-%d %H:%M") + "（北京时间）"


def moment(text):
    return dt.datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc).timestamp()


def unexpected(error):
    """An error nobody wrote a sentence for. A full disk is one that a person can do something about."""
    if isinstance(error, OSError) and error.errno == errno.ENOSPC:
        return "服务器硬盘满了，更新程序写不进去"
    return f"更新程序内部出错（{type(error).__name__}{f'：{error}' if isinstance(error, OSError) else ''}）"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def boot_id():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def read_body(response, limit, seconds):
    """At most `limit` bytes and for at most so long: a timeout on the connection alone never ends an answer that drips."""
    size = response.headers.get("Content-Length") or ""
    most = min(limit, int(size)) if size.isdigit() else limit
    end, body = clock() + seconds, b""
    while len(body) < most and (part := response.read1(most - len(body))):
        body += part
        if clock() > end:
            raise ValueError("too slow")
    if size.isdigit() and len(body) < most:
        raise ValueError("cut short")
    return body


def write_file(path, data, mode=0o600, owner=None):
    """All of it or nothing, also across a power cut."""
    path = Path(path)
    temporary = path.with_name(f".{path.name}.tmp")  # One name: what a power cut leaves behind is gone with the next write.
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, mode), "wb") as stream:
        stream.write(data if isinstance(data, bytes) else data.encode())
        os.fchmod(stream.fileno(), mode)
        if owner:
            os.fchown(stream.fileno(), *owner)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    sync_folder(path.parent)


def sync_folder(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_json(path, value):
    write_file(path, json.dumps(value, ensure_ascii=False, indent=1) + "\n")


def read_json(path, default=None):
    path = Path(path)
    if not path.exists() and not path.is_symlink():
        return default
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
            value = json.loads(stream.read(4 * 1024 * 1024))
    except (OSError, ValueError) as error:
        raise Problem("state", f"{path} 读不懂，没有继续；要有人在服务器上看一眼") from error
    if not isinstance(value, dict):
        raise Problem("state", f"{path} 读不懂，没有继续；要有人在服务器上看一眼")
    return value


# .env is only ever edited line by line: every other line, comment and secret stays byte for byte.
def env_lines(text, key):
    return [line for line in text.splitlines(keepends=True) if re.match(rf"\s*(?:export\s+)?{key}\s*[=:]", line)]


def env_value(text, key):
    found = env_lines(text, key)
    if len(found) > 1:
        raise Problem("env", f"服务器的 .env 里 {key} 写了不止一次，不知道该信哪个")
    if not found:
        return None
    value = re.split("[=:]", found[0], maxsplit=1)[1].strip()
    quoted = re.fullmatch(r"""(["'])(.*?)\1\s*(?:#.*)?""", value)
    return quoted[2] if quoted else re.sub(r"\s+#.*$", "", value)


def env_replace(text, key, lines):
    """This key's lines replaced, where they stand, by the given raw lines; no lines means the key is taken out."""
    mine = env_lines(text, key)
    kept, at = [], None
    for line in text.splitlines(keepends=True):
        if line in mine:
            at = len(kept) if at is None else at
        else:
            kept.append(line)
    at = len(kept) if at is None else at
    ended = [line if line.endswith("\n") or at == len(kept) and line is lines[-1] else line + "\n" for line in lines]
    if ended and at and not kept[at - 1].endswith("\n"):
        kept[at - 1] += "\n"
    return "".join([*kept[:at], *ended, *kept[at:]])


def exact(value, keys, what):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise Problem("record", f"发布单的 {what} 字段不对")


def matches(value, pattern, what):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise Problem("record", f"发布单的 {what} 不对")


def whole(value, least, most, what):
    if type(value) is not int or not least <= value <= most:
        raise Problem("record", f"发布单的 {what} 不对")


def parse_record(raw, kind):
    """The signed bytes as a record whose every field has been looked at; anything extra, missing or odd is refused."""
    def once(pairs):
        if len({key for key, _ in pairs}) != len(pairs):
            raise ValueError("repeated key")
        return dict(pairs)

    try:
        record = json.loads(raw.decode("utf-8"), object_pairs_hook=once)
    except (ValueError, RecursionError) as error:
        raise Problem("record", "发布单不是合格的 JSON") from error
    if isinstance(record, dict) and type(record.get("updater")) is int and record["updater"] > PROTOCOL:
        raise Problem("host", "要先更新服务器上的更新程序，才能装最新签发的版本")  # Its fields may be ones this version does not know.
    common = ["version", "kind", "number", "attempt", "run_id", "created_at", "expires_at", "sha"]
    exact(record, [*common, "earlier"] if kind == "revoke" else [*common, "basis", "image", "host", "tools", "updater", "selection", "migrations",
                                                   "irreversible", "pages", "review"], "顶层")
    if record["version"] != 1 or type(record["version"]) is not int or record["kind"] != kind:
        raise Problem("record", "发布单的版本或种类不对")
    for name in ("number", "attempt", "run_id"):
        whole(record[name], 1, 10**15, name)
    matches(record["sha"], COMMIT, "sha")
    try:
        life = moment(record["expires_at"]) - moment(record["created_at"])
    except (TypeError, ValueError) as error:
        raise Problem("record", "发布单的时间不对") from error
    if not 0 < life <= 8 * 24 * 3600:
        raise Problem("record", "发布单的有效期不对")
    if kind == "revoke":
        if not isinstance(record["earlier"], list) or len(record["earlier"]) > 50:
            raise Problem("record", "作废单的 earlier 不对")
        for item in record["earlier"]:
            exact(item, ["sha", "run_id", "expires_at"], "earlier")
            matches(item["sha"], COMMIT, "earlier.sha")
            whole(item["run_id"], 1, 10**15, "earlier.run_id")
            try:
                moment(item["expires_at"])
            except (TypeError, ValueError) as error:
                raise Problem("record", "作废单的时间不对") from error
        return record
    matches(record["basis"], COMMIT, "basis")
    if record["basis"] == record["sha"]:
        raise Problem("record", "发布单要装的就是它的基线版本")
    exact(record["image"], ["digest", "config", "compressed_bytes", "unpacked_bytes"], "image")
    matches(record["image"]["digest"], DIGEST, "image.digest")
    matches(record["image"]["config"], DIGEST, "image.config")
    for name in ("compressed_bytes", "unpacked_bytes"):
        whole(record["image"][name], 1, 20 * GIB, f"image.{name}")
    exact(record["host"], ["docker-compose.yml", "deploy/Caddyfile"], "host")
    if not isinstance(record["tools"], dict) or not set(TOOLS) <= set(record["tools"]) or len(record["tools"]) > 40:
        raise Problem("record", "发布单的 tools 字段不对")
    for value in [*record["host"].values(), *record["tools"].values()]:
        matches(value, HASH, "文件哈希")
    whole(record["updater"], 1, 1000, "updater")
    if record["selection"] is not None:
        matches(record["selection"], SELECTION, "selection")
    for name, pattern, most in (("migrations", MIGRATION, 200), ("irreversible", IRREVERSIBLE, 200), ("pages", PAGE, 12)):
        if not isinstance(record[name], list) or len(record[name]) > most:
            raise Problem("record", f"发布单的 {name} 不对")
        for value in record[name]:
            matches(value, pattern, name)
    matches(record["review"], REVIEW, "review")
    return record


def expected_claims(record):
    """What Fulcio writes into the certificate of our own workflow, started by hand on main, for this very run."""
    signer = f"{REPOSITORY}/.github/workflows/{WORKFLOWS[record['kind']]}@refs/heads/main"
    claims = {"8": "https://token.actions.githubusercontent.com", "9": signer, "11": "github-hosted", "12": REPOSITORY, "14": "refs/heads/main",
              "15": REPOSITORY_ID, "17": OWNER_ID, "18": signer, "20": "workflow_dispatch",
              "21": f"{REPOSITORY}/actions/runs/{record['run_id']}/attempts/{record['attempt']}"}
    if record["kind"] == "release":
        claims.update({"13": record["sha"], "19": record["sha"]})
    return signer, claims


def check_claims(answer, raw, record):
    """The library matches identities as patterns, so every value is compared here, for equality."""
    if answer.get("sha256") != sha256(raw):
        raise Problem("signature", "验签程序看的不是这份发布单")
    signer, expected = expected_claims(record)
    claims = answer.get("claims") or {}
    wrong = [name for name, value in expected.items() if claims.get(name) != value]
    if answer.get("san") != signer:
        wrong.insert(0, "san")
    if wrong:
        raise Problem("identity", "签名有效，但不是本仓库 main 上的发布工作流签的（" + "、".join(wrong) + "）")


def order(record):
    """GitHub never reuses a run id and later runs get larger ones; a re-run keeps the id and raises the attempt."""
    return [record["run_id"], record["attempt"]]


class Updater:
    interval = 30  # Seconds between two looks while observing; the rehearsal shortens it.
    limit = 45 * 60  # A new version that has not settled by then goes back, counted from the switch.
    patience = 120  # Seconds a version may be ill, after the switch or while it is watched. The site is away meanwhile; starting takes a few.
    away = 600  # Seconds the database may be gone in all while a version is watched. Going back needs no database, and may be what frees it.
    late = 600  # Seconds without a sign from the worker while all else is well: readers miss nothing, and it may be slow to start.

    def __init__(self, root=None, backups=None, host=None, tools=None, maintenance="/var/lib/aimine-maintenance"):
        self.root = Path(root or os.environ.get("AIMINE_ROOT", "/opt/aimine"))
        self.backups = Path(backups or os.environ.get("AIMINE_BACKUP_ROOT", "/opt/aimine-backup"))
        self.host = host or os.environ.get("AIMINE_HOST", "aiminingpolicy.com")
        self.tools = Path(tools or Path(__file__).resolve().parent)
        self.maintenance = Path(maintenance)
        self.tools_home, self.units, self.systemd = Path("/usr/local/lib/aimine-maintenance"), Path("/etc/systemd/system"), Path("/run/systemd/system")
        self.ops = self.root / ".ops"
        self.home = self.ops / "auto-update"
        self.env = self.root / ".env"
        self.stopping = False
        self.shielded = False  # Going back is never interrupted half-way by a polite signal.
        self.scratch = "/run" if os.access("/run", os.W_OK) else None  # In memory: on a full disk a command's answer would come out empty.
        self.view = {}
        self.notes = {}
        self.served = 0.0
        self.told = 0.0
        self.telling = False

    # --- the outside world: commands, files, HTTP, the database -------------------------------------------------

    def log(self, text):
        with contextlib.suppress(OSError):  # The terminal of whoever started this may be gone.
            print(text, flush=True)

    def check_stop(self):
        if self.stopping and not self.shielded:
            raise Stopped()

    @contextlib.contextmanager
    def shield(self):
        """For the short work of tidying up, which has to happen after a stop was asked for too."""
        self.shielded, before = True, self.shielded
        try:
            yield
        finally:
            self.shielded = before

    def sleep(self, seconds):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            self.check_stop()
            self.beat()
            time.sleep(min(left, 1))

    def run(self, *command, timeout=60, given=b"", source=None, into=None, check=True, meanwhile=None, every=LOOK_SECONDS):
        """One command in its own process group; when its time is up, or `meanwhile` objects, everything it started goes with it."""
        self.check_stop()
        with tempfile.TemporaryFile(dir=self.scratch) as out, tempfile.TemporaryFile(dir=self.scratch) as err, tempfile.TemporaryFile(dir=self.scratch) as feed:
            feed.write(given)
            feed.seek(0)
            process = subprocess.Popen(command, stdin=source or feed, stdout=into or out, stderr=err, start_new_session=True, env=ENVIRONMENT, cwd="/")
            end, looked = time.monotonic() + timeout, clock()
            try:
                while True:
                    try:
                        code = process.wait(1)
                        break
                    except subprocess.TimeoutExpired:
                        self.check_stop()
                        if meanwhile and clock() - looked > every:
                            meanwhile()
                            looked = clock()
                        if time.monotonic() > end:
                            raise Problem("timeout", f"{' '.join(command[:3])} 超过 {timeout} 秒没有做完") from None
                        self.beat()
            except BaseException:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                process.wait()
                raise
            out.seek(0)
            err.seek(0)
            text = out.read(16 * 1024 * 1024).decode(errors="replace")
            if code != 0:
                tail = " | ".join(err.read(1024 * 1024).decode(errors="replace").strip().splitlines()[-3:])[-600:]
                if check:
                    self.log(f"{' '.join(command[:4])} … 返回 {code}：{tail}")
                    raise Problem("command", f"{' '.join(command[:3])} 没有成功")
            return subprocess.CompletedProcess(command, code, text, "")

    def docker(self, *args, **options):
        return self.run("docker", *args, **options)

    def compose(self, *args, **options):
        # The output is never logged whole: a rendered Compose file would contain secrets. `config` is only asked for names.
        return self.run("docker", "compose", "--project-name", PROJECT, "--env-file", str(self.env), "-f", str(self.root / "docker-compose.yml"),
                        *args, **options)

    def containers(self, *services, oneoff="False", project=PROJECT):
        """By label, not by name: an interrupted compose leaves a renamed container behind. Only the services asked for are looked
        into, because a container that hangs may keep that waiting too, and readers must not wait with it."""
        for _ in range(3):
            listed = self.docker("ps", "-a", "--no-trunc", "--filter", f"label=com.docker.compose.project={project}", "--format", LISTED).stdout
            ids = [line.split()[0] for line in listed.splitlines() if line.split()[1:] in [[name, oneoff] for name in services]]
            if not ids:
                return []
            seen = self.docker("inspect", "--format", CONTAINER, *ids, check=False)
            if seen.returncode == 0:
                return [json.loads(line) for line in seen.stdout.splitlines()]
        raise Problem("command", "读不到容器列表")

    def image_id(self, reference):
        """Docker 29 may show one image under its config or its manifest digest; only what inspect answers is compared."""
        found = self.docker("image", "inspect", "--format", "{{.Id}}", reference, check=False)
        return found.stdout.strip() if found.returncode == 0 and DIGEST.fullmatch(found.stdout.strip()) else None

    def remove(self, boxes, grace=10):
        ids = [box["id"] for box in boxes]
        if not ids:
            return
        with contextlib.suppress(Problem):  # A container that will not stop is removed all the same.
            self.docker("stop", "-t", str(grace), *ids, timeout=grace + 60, check=False)
        for _ in range(3):
            with contextlib.suppress(Problem):
                self.docker("rm", "-f", *ids, timeout=60, check=False)
            left = self.docker("ps", "-aq", "--no-trunc").stdout.split()
            ids = [item for item in ids if item in left]
            if not ids:
                return
            self.sleep(2)
        raise Problem("command", "有容器删不掉")

    def remove_named(self, name):
        self.docker("rm", "-f", name, timeout=120, check=False)

    def sandbox(self, name, image, *command, options=(), given=b"", timeout=60, check=True):
        """The image's own Node with nothing to reach: no network, no writable disk, no privileges."""
        self.remove_named(name)
        try:
            return self.docker("run", "--rm", "-i", "--pull", "never", "--name", name, *SANDBOX, *options, "--entrypoint", "node", image, *command,
                               given=given, timeout=timeout, check=check)
        except BaseException:
            with self.shield(), contextlib.suppress(Problem):
                self.remove_named(name)
            raise

    def database(self):
        boxes = [box for box in self.containers("db") if box["running"]]
        if len(boxes) != 1:
            raise Problem("database", "数据库容器没有在运行")
        return boxes[0]["id"]

    def psql(self, sql, **values):
        variables = [part for name, value in values.items() for part in ("-v", f"{name}={value}")]
        try:
            return self.docker("exec", "-i", self.database(), "psql", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", *variables, "-U", "amp", "-d", "amp",
                               given=b"SET statement_timeout='20s';\n" + sql.encode(), timeout=40).stdout.strip()
        except Problem as error:
            raise Problem("database", "数据库现在读写不了") from error

    def database_up(self):
        """False only when PostgreSQL itself is away. A new version that uses up its connections is not the database's fault."""
        try:
            return self.docker("exec", self.database(), "pg_isready", "-U", "amp", "-d", "amp", timeout=20, check=False).returncode == 0
        except Problem:
            return False

    def get(self, path, limit=4 * 1024 * 1024):
        """(status, body) from the web container on this machine; status 0 when nothing answered. Never follows a redirect."""
        try:
            boxes = [box for box in self.containers("web") if box["running"]]
            address = self.docker("port", boxes[0]["id"], "3000/tcp").stdout.strip() if len(boxes) == 1 else ""
            if not re.fullmatch(r"127\.0\.0\.1:\d{1,5}", address):
                return 0, b""
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
            request = urllib.request.Request(f"http://{address}{path}", headers={"Host": self.host})
            with opener.open(request, timeout=15) as response:
                return response.status, read_body(response, limit, 15)
        except urllib.error.HTTPError as error:
            return error.code, b""
        except (OSError, ValueError, http.client.HTTPException, Problem):
            return 0, b""

    def fetch(self, tag):
        """The two files behind one tag of the public registry; None when nothing was ever published there. Nobody has to sign
        to put bytes behind a tag, so whatever they are, they end as a Problem and nothing else."""
        def ask(url, headers):
            opener = urllib.request.build_opener(NoRedirect())
            with opener.open(urllib.request.Request(url, headers=headers), timeout=20) as response:
                return read_body(response, INSTRUCTION_BYTES + 1, 60)

        try:
            token = json.loads(ask(f"https://{REGISTRY}/token?service={REGISTRY}&scope=repository:{PACKAGE}:pull", {}))["token"]
            manifest = ask(f"https://{REGISTRY}/v2/{PACKAGE}/manifests/{tag}", {"Authorization": f"Bearer {token}", "Accept": MANIFEST_TYPE})
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            raise Problem("unreachable", "暂时读不到发布指令") from error
        except (OSError, ValueError, KeyError, TypeError, RecursionError, http.client.HTTPException) as error:
            raise Problem("unreachable", "暂时读不到发布指令") from error
        try:
            if len(manifest) > INSTRUCTION_BYTES:
                raise ValueError("too large")
            layers = json.loads(manifest)["layers"]
            if [layer["mediaType"] for layer in layers] != [RECORD_TYPE, BUNDLE_TYPE]:
                raise ValueError("unexpected contents")
            record, bundle = (base64.b64decode(layer["data"], validate=True) for layer in layers)
        except (ValueError, KeyError, TypeError, RecursionError) as error:
            raise Problem("malformed", "发布指令的格式不对，已忽略") from error
        return record, bundle

    def verify(self, image, record, bundle):
        """The verifier's answer, from the given image's own Node and library, run where it can reach nothing."""
        given = json.dumps({name: base64.b64encode(data).decode() for name, data in
                            (("record", record), ("bundle", bundle), ("root", (self.tools / "sigstore-root.json").read_bytes()))})
        script = self.tools / "verify-release.ts"
        result = self.sandbox(VERIFIER, image, "/verify-release.ts", options=("--mount", f"type=bind,source={script},target=/verify-release.ts,readonly"),
                              given=given.encode(), check=False)
        try:
            answer = json.loads(result.stdout.strip().splitlines()[-1])
            if not isinstance(answer, dict) or (answer.get("ok") is True) != (result.returncode == 0):
                raise ValueError("no clear answer")
            return answer
        except (ValueError, IndexError) as error:
            raise Problem("verifier", "验签程序没有跑起来") from error

    # --- what is kept on disk -------------------------------------------------------------------------------------

    def config(self):
        value = {"mode": "shadow", "hold_minutes": 60, "observe_minutes": 15, **read_json(self.home / "config.json", {})}
        if (set(value) != {"mode", "hold_minutes", "observe_minutes"} or value["mode"] not in ("shadow", "on")
                or type(value["hold_minutes"]) is not int or not 0 <= value["hold_minutes"] <= 7 * 24 * 60
                or type(value["observe_minutes"]) is not int or not 5 <= value["observe_minutes"] <= 30):
            raise Problem("state", "自动更新的 config.json 不对，没有继续")
        return value

    def state(self):
        return read_json(self.home / "state.json", {"version": 1})

    def state_for_return(self):
        """The way back must not wait for a person to repair this file. What is learned on it is then not written over the file."""
        try:
            return self.state()
        except Problem as error:
            self.log(str(error))
            return {"version": 1, "unreadable": True}

    def save_state(self, state):
        if not state.get("unreadable"):
            write_json(self.home / "state.json", state)

    def keep_state(self, state):
        """What was just read, for the next run. On a full disk this one still acts on it: a revocation may be what frees the disk."""
        try:
            self.save_state(state)
        except OSError as error:
            self.log(f"硬盘写不进去，这次读到的先只记在内存里：{error.strerror}")

    def attempt(self):
        path = self.home / "attempt.json"
        value = read_json(path)
        with contextlib.suppress(FileNotFoundError):  # `status` looks without the lock.
            if value and not path.stat().st_mode & 0o200:  # The mark roll_back() makes.
                value["phase"] = "rolling_back"
        return value

    def phase(self, attempt, name):
        """Written before the work of that phase starts, so an interrupted attempt always says at least how far it got."""
        attempt["phase"] = name
        write_json(self.home / "attempt.json", attempt)

    def close(self, attempt, outcome, reason=None):
        line = {"at": stamp(now()), "release": attempt["release"], "from": attempt["old"]["release"], "outcome": outcome, "reason": reason,
                "attempt": attempt["id"]}
        history = self.home / "history.jsonl"
        with contextlib.suppress(OSError):
            write_file(history, (history.read_bytes() if history.is_file() else b"") + json.dumps(line, ensure_ascii=False).encode() + b"\n")
        (self.home / "attempt.json").unlink(missing_ok=True)
        sync_folder(self.home)
        self.view["last"] = line
        self.log(json.dumps(line, ensure_ascii=False))

    def journal(self, attempt, phase):
        """The same files production-release.sh writes: release-one.sh wants them looked at before the same commit is tried again.
        Evidence only, so a full disk is no reason to stop."""
        path = self.ops / f"release-{attempt['release']}-{attempt['id']}.json"
        line = {"sha": attempt["sha"], "phase": phase, "image": attempt["tag"], "backup": attempt["backup"],
                "at": dt.datetime.now(dt.timezone.utc).isoformat(), "by": "auto-update"}
        with contextlib.suppress(OSError):
            write_file(path, json.dumps(line))
            with os.fdopen(os.open(f"{path}.jsonl", os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600), "a") as stream:
                stream.write(json.dumps(line) + "\n")
        self.log(f"{attempt['release']}：{phase}")

    @contextlib.contextmanager
    def lock(self, path, wait=0, create=False, code="busy"):
        try:
            descriptor = os.open(path, os.O_RDWR | os.O_NOFOLLOW | (os.O_CREAT if create else 0), 0o600)
        except OSError as error:
            raise Problem("lock", f"打不开锁文件 {path}") from error
        try:
            end = clock() + wait
            while True:
                try:
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if clock() >= end:
                        raise Problem(code, "另一个发布或维护操作正在进行，稍后再试") from None
                    self.sleep(1)
            yield
        finally:
            os.close(descriptor)

    def release_lock(self, wait=0):
        """Shared with production-release.sh and release-retention.py. Whatever was read before holding it is read again."""
        return self.lock(self.ops / "release.lock", wait)

    # --- telling people -------------------------------------------------------------------------------------------

    def say(self, phase, message, **fields):
        self.view.update(phase=phase, message=message, **fields)
        self.log(f"[{phase}] {message}")
        self.publish()

    def beat(self):
        if self.view.get("phase") and clock() - self.told > 30 and not self.telling:
            self.publish()

    def publish(self):
        """For the back office. Never a reason to stop: the row simply grows old when the database is away."""
        self.told, self.telling = clock(), True
        with contextlib.suppress(Problem):
            self.view["mode"] = self.config()["mode"]
        value = {"version": 1, "at": stamp(now()), "updater": PROTOCOL, **self.view}
        with self.shield(), contextlib.suppress(OSError):
            write_json(self.home / "status.json", value)
        with self.shield(), contextlib.suppress(Problem, OSError):
            self.psql("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('auto_update.status', :'value'::jsonb, 'auto-update', now())"
                      " ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now();\n",
                      value=json.dumps(value, ensure_ascii=False))
        self.telling = False

    def note(self, **parts):
        """What a person should know besides the message. Each part stands until it is said anew."""
        self.notes.update(parts)
        self.view["note"] = "；".join(str(part) for part in self.notes.values() if part) or None

    def ill(self, holds):
        """Whether the live version is not well, with the words for it."""
        self.since("ill_since", holds)
        self.note(ill=holds and "线上这一版现在不健康")

    def since(self, name, holds):
        """Since when something has been so, carried from run to run; the site turns it into a reminder. None while it is not."""
        self.view[name] = (self.view.get(name) or stamp(now())) if holds else None

    def look_at_site(self, live, problem=None):
        """Once per run, and again during a long download: the row must not call a site well, or ill, that no longer is."""
        self.ill(not self.wait_healthy(live["release"], 10))
        self.note(unread=problem)

    def paused(self, state):
        """Any of the stops is enough, and each is lifted only where it was set."""
        try:
            raw = self.psql("SELECT value FROM settings WHERE key='auto_update.control';\n")
            try:
                value = json.loads(raw) if raw else {"paused": False}
                state["control"] = {"paused": value["paused"] is not False}
            except (ValueError, KeyError, TypeError):
                state["control"] = {"paused": True}
        except Problem:
            pass  # The last value that could be read still counts.
        pause = self.home / "PAUSE"
        where = [name for name, on in (("后台", state.get("control", {}).get("paused")), ("服务器", pause.exists() or pause.is_symlink())) if on]
        return "、".join(where)

    # --- what runs here -------------------------------------------------------------------------------------------

    def env_text(self):
        return self.env.read_text()

    def live(self):
        """What this server is on: .env, the containers and their own AMP_RELEASE have to agree. Health does not matter here."""
        text = self.env_text()
        release, tag = env_value(text, "AMP_RELEASE") or "", env_value(text, "APP_IMAGE") or "amp-app"
        image = self.image_id(tag)
        boxes = self.containers(*ROLES)
        if not SHORT.fullmatch(release) or not image:
            raise Problem("mixed", "服务器 .env 里的版本认不出来，自动更新没有动手")
        if any(self.image_id(box["image"]) != image or box["release"] != [release] for box in boxes):
            raise Problem("mixed", "正在运行的程序和 .env 写的版本对不上，可能有人在手工操作，自动更新没有动手")
        return {"release": release, "tag": tag, "image": image, "env": {key: env_lines(text, key) for key in KEYS}}

    def runs(self, version, services=ROLES):
        """Exactly one running container per service, from this image, and calling itself this release."""
        boxes = self.containers(*services)
        return sorted(box["service"] for box in boxes) == sorted(services) and all(
            box["running"] and box["release"] == [version["release"]] and self.image_id(box["image"]) == version["image"] for box in boxes)

    def health(self, release=None):
        """Whether the site and its database answer, and as this release if one is named."""
        status, body = self.get("/api/health", 64 * 1024)
        try:
            value = json.loads(body) if status == 200 else {}
        except (ValueError, RecursionError):
            value = {}
        self.health_body = body if status == 200 else json.dumps({"ok": False, "db": "unknown", "release": release}).encode()
        return isinstance(value, dict) and value.get("ok") is True and value.get("db") == "ok" and release in (None, value.get("release"))

    def wait_healthy(self, release, patience=None):
        end = clock() + (self.patience if patience is None else patience)
        while not self.health(release):
            if clock() > end:
                return False
            self.sleep(2)
        return True

    def trouble(self, roles=ROLES):
        """What of the site does not run or is not well right now, in words, or None."""
        try:
            release = env_value(self.env_text(), "AMP_RELEASE")
            running = {box["service"]: box["release"] for box in self.containers(*roles) if box["running"]}
        except (Problem, OSError) as error:
            return str(error)
        wrong = [f"{name} {'还是别的版本' if name in running else '没在运行'}" for name in roles if running.get(name) != [release]]
        return "，".join(wrong) or (None if self.health() else "健康检查没有通过")

    def article(self):
        """A story the list shows right now: articles are taken down by hand, so a remembered address could be gone rightly."""
        status, body = self.get("/all")
        found = re.search(rb'href="(/items/[0-9A-Za-z_-]{8,64})"', body)
        return found[1].decode() if status == 200 and found else None

    def expected_pages(self, record):
        """What each page answered before the switch is what it must answer afterwards; what was already broken is left out."""
        before = {page: self.get(page)[0] for page in dict.fromkeys([*CORE_PAGES, *record["pages"]])}
        expected = {}
        for page, status in before.items():
            if page in record["pages"] and status == 404:
                status = 200  # New in this release.
            if 0 < status < 500:
                expected[page] = status
        return {"pages": expected, "article": self.article() is not None}

    def wrong_page(self, expected):
        """The first that does not answer as before, or None: a version whose pages all hang is not asked for each of them."""
        for page, status in expected["pages"].items():
            if self.get(page)[0] != status:
                return page
        if expected["article"]:
            article = self.article()
            if not article or self.get(article)[0] != 200:
                return "文章页"
        return None

    # --- instructions --------------------------------------------------------------------------------------------

    def read_instructions(self, state, image, kinds=tuple(TAGS)):
        """Take in what is new behind the tags. Only what could be understood counts as read, and nothing there ends the run."""
        problem = None
        for kind in kinds:
            try:
                self.take_in(state, image, kind, self.fetch(TAGS[kind]))
                state.setdefault("read_at", {})[kind] = now()
            except Exception as error:
                self.log(f"{TAGS[kind]}：{error!r}")
                problem = problem or (error if isinstance(error, Problem) else Problem("malformed", "发布指令读不懂，已忽略"))
        return problem

    def take_in(self, state, image, kind, found):
        """Each kind has its own counter, so a revocation never hides a release."""
        known = state.get(kind)
        digest = found and sha256(found[0] + b"\n" + found[1])
        if not found or known and known["digest"] == digest:
            return
        raw, bundle = found
        if digest in state.get("refused", []):
            raise Problem("refused", "最新的一份发布指令没有通过核验，已忽略")
        try:
            record = parse_record(raw, kind)
            answer = self.verify(image, raw, bundle)
            if answer.get("ok") is not True:
                raise Problem("signature", "发布指令的签名不对，已忽略")
            check_claims(answer, raw, record)
        except Problem as error:
            if error.code in ("record", "signature", "identity"):
                state["refused"] = [*state.get("refused", []), digest][-20:]
                self.keep_state(state)
            raise
        if kind == "revoke":  # Before the order is looked at: two runs may cross, and what was taken back stays taken back.
            for item in [*record["earlier"], {name: record[name] for name in ("sha", "run_id", "expires_at")}]:
                if item not in state.setdefault("revocations", []):
                    state["revocations"] = [*state["revocations"], item][-200:]
        if known and order(record) <= known["order"]:
            if order(record) == known["order"] and sha256(raw) != known["sha256"]:
                raise Problem("refused", "同一次运行给出了两份不同的发布指令，都不采用")
            return
        state[kind] = {"digest": digest, "sha256": sha256(raw), "order": order(record), "record": record, "seen_at": now(), "outcome": None,
                       "tries": 0, "not_before": 0, "confirmed": False, "raw": base64.b64encode(raw).decode(), "bundle": base64.b64encode(bundle).decode()}
        self.keep_state(state)
        self.log(f"收到新的{'发布' if kind == 'release' else '作废'}指令：{record['sha'][:12]}")

    def revoked(self, state, sha, run_id, only_fresh=False):
        """A revocation speaks about releases signed before it, never about a later, deliberate re-issue of the same commit."""
        return any(item["sha"] == sha and item["run_id"] > run_id and not (only_fresh and now() > moment(item["expires_at"]))
                   for item in state.get("revocations", []))

    def reason_against(self, state, live):
        """Why the newest release is not to be installed now, or None. The order is what a person should hear first."""
        found, config = state["release"], self.config()
        record = found["record"]
        if live["release"] == record["sha"][:12]:
            return Problem("current", "线上已经是最新签发的版本")
        if self.revoked(state, record["sha"], record["run_id"]):
            return Problem("revoked", "这一版已经作废")
        if found["outcome"] == "failed":
            return Problem("failed", "这一版试过，已经退回；修好后重新签发才会再装")
        if live["release"] != record["basis"][:12]:
            return Problem("basis", f"这份发布单要装在 {record['basis'][:12]} 上，线上是 {live['release']}，要重新签发")
        if now() > moment(record["expires_at"]):
            return Problem("expired", "发布单过期了，要重新签发")
        if moment(record["created_at"]) > now() + 600:
            return Problem("clock", "发布单的时间在未来，请核对服务器时钟")
        if now() - state.get("read_at", {}).get("revoke", 0) > 1800:
            return Problem("unreachable", "读不到有没有作废指令，先不装")
        changed = [name for name, value in record["host"].items() if sha256((self.root / name).read_bytes()) != value]
        if changed:
            return Problem("host", "这一版改了服务器底层配置（" + "、".join(changed) + "），要有人先在服务器上换好")
        if record["irreversible"] and not found["confirmed"]:
            return Problem("irreversible", "这一版会改动数据库里退不回去的部分，要有人在服务器上确认")
        where = self.paused(state)
        if where:
            return Problem("paused", f"自动更新已暂停（{where}）")
        if config["mode"] != "on":
            return Problem("shadow", "只看不装：自动更新还没有启用")
        if self.revocable(state, live):
            return Problem("recalled", "线上这一版刚被作废，先退回它")
        if now() < found["not_before"]:
            return Problem("retry", f"上次没装成，{local(found['not_before'])}之后再试")
        return None

    # --- the image ----------------------------------------------------------------------------------------------

    def room(self, extra=0):
        """Free space must cover the image, a new recovery point (last one plus a quarter) and the 7.5 GiB floor."""
        points = sorted((path for path in self.backups.glob("release-*/database.dump") if path.is_file()), key=lambda path: path.stat().st_mtime)
        if points:
            files = points[-1].with_name("persistent-files.tar.gz")
            size = points[-1].stat().st_size + (files.stat().st_size if files.is_file() else 0)
        else:
            size = int(self.psql("SELECT pg_database_size(current_database());\n"))
        need = DISK_FLOOR + extra + size * 5 // 4
        free = min(space.f_bavail * space.f_frsize for space in (os.statvfs(self.root), os.statvfs(self.backups)))
        if free < need:
            raise Problem("disk", f"硬盘不够：还空 {free / GIB:.1f} GB，这次更新要留出 {need / GIB:.1f} GB")
        memory = int(re.search(r"^MemAvailable:\s+(\d+) kB$", Path("/proc/meminfo").read_text(), re.M)[1]) * 1024
        if memory < MEMORY_FLOOR:
            raise Problem("memory", f"可用内存只剩 {memory / GIB:.1f} GB，先不更新")

    def look_out(self, state, live, found):
        """A download can take hours, and what is signed meanwhile must not wait for it."""
        self.look_at_site(live, self.read_instructions(state, live["image"]))
        if self.revocable(state, live) or self.revoked(state, found["record"]["sha"], found["record"]["run_id"]):
            raise Problem("revoked", "下载途中收到作废指令，先停下载")
        where = self.paused(state)
        if where:
            raise Problem("paused", f"自动更新已暂停（{where}），先停下载")
        if state["release"]["digest"] != found["digest"]:
            raise Problem("superseded", "下载途中来了更新的一版，换成下载那一版")

    def pull(self, state, live, found):
        """The image under our own tag only. The digest reference goes, or the retention timer would not know it as ours."""
        record = found["record"]
        image, tag = record["image"], f"amp-release:{record['sha'][:12]}"
        if self.image_id(tag) in (image["digest"], image["config"]):
            return tag
        self.room(image["compressed_bytes"] + image["unpacked_bytes"])
        for host, seconds in IMAGE_HOSTS:
            reference = f"{host}/{PACKAGE}@{image['digest']}"
            try:
                self.docker("pull", "--quiet", reference, timeout=seconds, meanwhile=lambda: self.look_out(state, live, found))
            except Problem as error:
                if error.code in ("revoked", "superseded", "paused"):
                    raise
                self.log(f"从 {host} 下载没有成功：{error}")
                continue
            if self.image_id(reference) not in (image["digest"], image["config"]):
                raise Problem("image", "下载到的镜像和发布单对不上")
            self.docker("tag", reference, tag)
            self.docker("image", "rm", "--no-prune", reference, check=False)
            return tag
        raise Problem("download", "新版本暂时下载不下来，下次再试")

    def drop_image(self, image):
        """Only tags of our own, and never by force: Docker keeps an image that anything still uses."""
        found = self.docker("image", "inspect", "--format", "{{json .RepoTags}}", image, check=False)
        if found.returncode == 0:
            for tag in json.loads(found.stdout) or []:
                if tag.split(":", 1)[0] in REPOS:
                    self.docker("image", "rm", "--no-prune", tag, check=False, timeout=120)
            if self.image_id(image) and json.loads(self.docker("image", "inspect", "--format", "{{json .RepoTags}}", image).stdout) in ([], None):
                self.docker("image", "rm", "--no-prune", image, check=False, timeout=120)

    # --- installing ---------------------------------------------------------------------------------------------

    def tight(self):
        disk = os.statvfs(self.home)
        return disk.f_bavail * disk.f_frsize < 4 * RESERVE

    def why(self, error):
        """For people. A container that does not start for want of room does not say so."""
        said = str(error) if isinstance(error, Problem) else unexpected(error)
        return f"{said}（服务器硬盘快满了，先腾出空间）" if self.tight() and "硬盘" not in said else said

    def set_aside(self):
        """Room for going back, taken while there is plenty. Half of it is none, and the last of the disk is the database's."""
        reserve = self.home / "reserve"
        if reserve.is_file() and reserve.stat().st_size >= RESERVE:
            return
        if self.tight():
            raise Problem("disk", "硬盘快满了，退回要用的那点空间也留不出来，没有动网站；先腾出空间")
        with open(reserve, "wb") as stream:
            os.posix_fallocate(stream.fileno(), 0, RESERVE)

    def check(self, state, live, image):
        """Everything that can be known before anything is touched. Returns what the later steps need."""
        found = state["release"]
        record = found["record"]
        self.topology()
        self.untouched()
        healthy = self.wait_healthy(live["release"], 10)  # A broken live version is no reason to keep its repair away.
        old = {**live, "healthy": healthy, "health": self.health_body.decode(errors="replace")}

        # The candidate never gets a database connection before the switch: it prints its list, the comparison happens here.
        known = {item["name"]: item["sha256"] for item in json.loads(self.sandbox(PROBE, image, "--input-type=module", "-e", INVENTORY).stdout)}
        applied = json.loads(self.psql("SELECT coalesce(json_agg(json_build_array(name, sha256)), '[]') FROM public.schema_migrations;\n"))
        if any(name not in known or digest not in (None, known[name]) for name, digest in applied):
            raise Problem("migrations", "数据库里有新版本不认识的改动，不能装")
        if not set(known) - {name for name, _ in applied} <= set(record["migrations"]):
            raise Problem("migrations", "要跑的数据库改动比发布单里写的多，不能装")

        before, after = self.scoring(live["image"], None), self.scoring(image, record["selection"])
        if before["confirmed"] and not after["confirmed"]:
            raise Problem("scoring", "新版本的评分标准没有经过确认，装上后会停止评分")
        raw, bundle = base64.b64decode(found["raw"]), base64.b64decode(found["bundle"])
        if self.verify(image, raw, bundle).get("ok") is not True or self.verify(image, raw + b" ", bundle).get("ok") is not False:
            raise Problem("verifier", "新版本自带的验签程序不好用，装上后就再也验不了下一版")
        self.room()
        return old, self.expected_pages(record)

    def topology(self):
        services = set(self.compose("config", "--services").stdout.split())
        if services - {"db", "setup", "caddy"} != set(ROLES):
            raise Problem("topology", "docker-compose.yml 里的服务和更新程序认识的不一样")

    def untouched(self):
        """Rebuilding a container drops whatever was changed inside it by hand."""
        for box in self.containers(*ROLES):
            if any(re.match(r"/app(?:/|$)", line[2:]) for line in self.docker("diff", box["id"], timeout=120).stdout.splitlines()):
                raise Problem("patched", "线上程序被手工改过，重建会丢掉那些改动；要有人先看一眼")

    def scoring(self, image, selection):
        text, options = self.env_text(), ["-e", "MODEL_CALLS_ENABLED=false", "-e", "AMP_CREDENTIALS_DIR=", "-e", "DATABASE_URL=postgres://127.0.0.1:1/score_probe"]
        for key in ("SELECTION_CONFIRMED_VERSION", "ANALYSIS_PROMPT_LAYOUT", "SELECTION_RULESET"):
            value = selection if key == KEYS[2] and selection else env_value(text, key)
            if value is not None:
                options += ["-e", f"{key}={value}"]
        return json.loads(self.sandbox(PROBE, image, "--input-type=module", "-e", SCORING, options=options).stdout.strip().splitlines()[-1])

    def install(self, state):
        """From a release that may be installed to one that runs, or back to exactly what ran before."""
        with self.release_lock():
            live = self.live()
            against = self.reason_against(state, live)
            if against:
                raise against
            record = state["release"]["record"]
            tag = f"amp-release:{record['sha'][:12]}"
            image = self.image_id(tag)
            if not image:
                raise Problem("image", "下载好的镜像读不到，下次再试")
            self.say("installing", f"正在做安装前的检查：{record['sha'][:12]}")
            old, pages = self.check(state, live, image)
            self.settle_changelog(live["release"])
            clock = time.time_ns()
            serial = dt.datetime.fromtimestamp(clock // 10**9, dt.timezone.utc).strftime("%Y%m%dT%H%M%S") + f"{clock % 10**9:09d}"
            attempt = {"version": 1, "id": serial, "sha": record["sha"], "release": record["sha"][:12], "run_id": record["run_id"],
                       "digest": state["release"]["digest"], "image": image, "tag": tag, "selection": record["selection"], "old": old, "pages": pages,
                       "backup": str(self.backups / f"release-{record['sha'][:12]}-{serial}"), "started_at": stamp(now())}
            try:
                self.set_aside()
                self.phase(attempt, "drain")
                self.journal(attempt, "observe_previous")
                self.drain(attempt)
                self.phase(attempt, "backup")
                self.back_up(attempt)
                self.phase(attempt, "recheck")
                self.recheck(state, live, attempt)
            except (Exception, Stopped) as error:
                self.abort(state, attempt, error)
                raise
            self.carry_on(state, attempt, self.switch)

    def carry_on(self, state, attempt, first=None):
        """Switch (unless that is done), observe, finish; whatever goes wrong from here on leads back."""
        try:
            if first:
                first(attempt)
            self.observe(state, attempt)
        except Stopped:
            if attempt["phase"] == "switch":
                self.roll_back(state, attempt, "切换到一半时服务器要停下")
            raise  # While observing, the next run looks again.
        except Exception as error:
            self.roll_back(state, attempt, self.why(error))
            return
        self.finish(state, attempt)

    def drain(self, attempt):
        self.say("installing", "正在让后台任务收尾")
        self.journal(attempt, "drain_worker")
        ids = [box["id"] for box in self.containers("worker") if box["running"]]
        if ids:
            self.docker("stop", "-t", "480", *ids, timeout=560)

    def back_up(self, attempt):
        """A recovery point the retention timer recognises, without program archives: the old image is the program."""
        self.say("installing", "正在备份数据库")
        self.journal(attempt, "database_backup")
        folder, old = Path(attempt["backup"]), attempt["old"]
        folder.mkdir(mode=0o700)
        write_file(folder / "previous-image.txt", old["image"] + "\n")
        write_file(folder / "candidate-image.txt", attempt["image"] + "\n")
        write_file(folder / "previous-api-services.txt", "api\n")
        write_file(folder / "previous-health.json", old["health"])
        write_file(folder / "environment", self.env.read_bytes())
        gate = self.ops / "release-quality-gate.json"
        if gate.is_file() and not gate.is_symlink():
            write_file(folder / "previous-quality-gate.json", gate.read_bytes())
        self.docker("tag", old["image"], f"amp-retained:{old['image'][7:19]}")

        def archive(name, *command, timeout):
            with open(folder / name, "xb") as stream:
                self.docker(*command, into=stream, timeout=timeout)
                os.fsync(stream.fileno())
            if not (folder / name).stat().st_size:
                raise Problem("backup", "备份是空的")

        database = self.database()
        archive("database.dump", "exec", database, "pg_dump", "-U", "amp", "-d", "amp", "-Fc", timeout=3600)
        with open(folder / "database.dump", "rb") as stream:
            listing = self.docker("exec", "-i", database, "pg_restore", "--list", source=stream, timeout=900).stdout
        if not listing.strip():
            raise Problem("backup", "数据库备份读不回来")
        write_file(folder / "database-restore-list.txt", listing)
        self.remove_named(FILES)
        archive("persistent-files.tar.gz", "run", "--rm", "--pull", "never", "--name", FILES, "--network", "none", "--read-only", "--memory", "128m",
                "--cpus", "1", "--mount", f"type=volume,source={self.data_volume()},target=/data,readonly", "--entrypoint", "sh", old["image"], "-c",
                'set --; for item in uploads site/release-notes.json site/release-notes.json.announcements.json; do '
                'if [ -e "/data/$item" ]; then set -- "$@" "$item"; fi; done; '
                'if [ "$#" -eq 0 ]; then exec tar -czf - -T /dev/null; fi; exec tar -czf - -C /data "$@"', timeout=900)
        write_file(folder / "persistent-files-list.txt", self.run("tar", "-tzf", str(folder / "persistent-files.tar.gz"), timeout=300).stdout)
        files = []
        for name in ("database.dump", "persistent-files.tar.gz"):
            with open(folder / name, "rb") as stream:
                digest, info = hashlib.file_digest(stream, "sha256").hexdigest(), os.fstat(stream.fileno())
            files.append({"file": name, "sha256": digest, "bytes": info.st_size, "allocated_bytes": info.st_blocks * 512, "inode": info.st_ino,
                          "links": info.st_nlink})
        write_file(folder / "backup-sha256.txt", "".join(f"{item['sha256']}  {folder / item['file']}\n" for item in files))
        write_json(folder / "recovery-point.json", {
            "version": 1, "at": dt.datetime.now(dt.timezone.utc).isoformat(), "programs": "image", "previous_release": old["release"],
            "previous_image": old["image"], "attempted_release": attempt["sha"], "isolated_restore": "pending", "files": files})

    def data_volume(self):
        found = self.docker("inspect", "--format", '{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}',
                            *[box["id"] for box in self.containers("worker", "api")]).stdout.split()
        if not found or len(set(found)) != 1 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", found[0]):
            raise Problem("backup", "找不到存放上传文件的数据卷")
        return found[0]

    def recheck(self, state, live, attempt):
        """The last look before anything changes: the backup took minutes, and a person may have said stop meanwhile."""
        for _ in range(3):
            self.read_instructions(state, live["image"])
            if now() - state.get("read_at", {}).get("revoke", 0) < 60:
                break
            self.sleep(5)
        if state["release"]["digest"] != attempt["digest"]:
            raise Problem("superseded", "刚好来了更新的一版，这一版不装了")
        against = self.reason_against(state, live)
        if against:
            raise against
        self.room_after_backup()

    def room_after_backup(self):
        free = os.statvfs(self.root)
        if free.f_bavail * free.f_frsize < DISK_FLOOR:
            raise Problem("disk", "备份之后硬盘低于 7.5 GB 的底线，先不装")

    def abort(self, state, attempt, error):
        """Nothing was switched: the old program is still serving, only the worker has to start again."""
        self.shielded = True
        self.log(f"没有切换，放弃这次安装：{error!r}")
        with contextlib.suppress(Problem):  # It may hang; the worker must not wait for that.
            self.remove_named(FILES)
        # Not `start`: Docker carries on with a stop whose command was interrupted, and the worker would go away afterwards.
        self.docker("restart", "-t", "60", *[box["id"] for box in self.containers("worker")], check=False, timeout=150)
        if not self.runs(attempt["old"], ("worker",)):
            self.replace(attempt["old"], ("worker",))
        # The database never changed, so this attempt's own half-made copy of it is of no use to anyone.
        folder = Path(attempt["backup"])
        if folder.parent == self.backups and folder.is_dir() and not folder.is_symlink():
            shutil.rmtree(folder)
        for path in self.ops.glob(f"release-{attempt['release']}-{attempt['id']}.json*"):
            path.unlink()  # Nothing was changed, so nothing keeps the manual channel from installing this commit.
        found = state.get("release")
        if found and found["digest"] == attempt["digest"] and not isinstance(error, Stopped):
            found["tries"] += 1
            found["not_before"] = now() + RETRY_SECONDS
            if found["tries"] >= TRIES:
                found["outcome"] = "failed"
            self.save_state(state)
        self.close(attempt, "aborted", "被叫停" if isinstance(error, Stopped) else self.why(error))
        self.shielded = False

    def write_env(self, lines):
        info, text = self.env.stat(), self.env_text()
        for key in KEYS:
            if key in lines:
                text = env_replace(text, key, lines[key])
        write_file(self.env, text, info.st_mode & 0o777, (info.st_uid, info.st_gid))

    def replace(self, version, services, grace=10):
        """Every container of these services goes, then compose starts them from .env; judged by what runs, not by exit codes."""
        self.remove(self.containers(*services), grace)
        self.compose("up", "-d", "--no-deps", "--no-build", "--pull", "never", "--force-recreate", *services, timeout=300, check=False)
        for _ in range(20):
            if self.runs(version, services):
                return
            self.sleep(2)
        raise Problem("start", "、".join(services) + " 没有按预期启动")

    def one_off(self, script, *options, timeout, **watching):
        self.remove_named(SETUP)
        self.compose("run", "--rm", "--no-deps", "--pull", "never", "--name", SETUP, *options, "setup", "node", script, timeout=timeout, **watching)

    def still_served(self, attempt):
        """The previous version answers readers while the database is being changed. A change that locks them out is broken off.
        One that did not answer well before proves nothing, and this release may be its repair."""
        if not attempt["old"]["healthy"]:
            return
        expected = attempt["pages"]["pages"]
        if all(self.get(page)[0] == expected[page] for page in CORE_PAGES if page in expected):
            self.served = clock()
        elif clock() - self.served > 60:
            raise Problem("locked", "数据库改动把网站锁住了一分钟以上，先停下")

    def switch(self, attempt):
        attempt.update(switched_at=stamp(now()), boot=boot_id())
        self.phase(attempt, "switch")
        self.say("installing", f"正在换成 {attempt['release']}")
        self.journal(attempt, "prepare_switch")
        self.remember(attempt["old"]["image"])
        write_file(self.ops / "release-quality-gate.json", json.dumps({"sha": attempt["sha"], "status": "pending", "at": dt.datetime.now(dt.timezone.utc).isoformat()}))
        lines = {"APP_IMAGE": [f"APP_IMAGE={attempt['tag']}\n"], "AMP_RELEASE": [f"AMP_RELEASE={attempt['release']}\n"]}
        if attempt["selection"]:
            lines[KEYS[2]] = [f"{KEYS[2]}={attempt['selection']}\n"]
        self.write_env(lines)
        self.remove(self.containers("reader", project="amp-preview"))  # As the manual release does: it reads this database.
        self.journal(attempt, "migrate")
        self.served = clock()
        self.one_off("scripts/migrate.ts", timeout=900, meanwhile=lambda: self.still_served(attempt), every=10)
        self.one_off("scripts/apply-release-controls.ts", "-e", "AMP_RELEASE_LOCK_HELD=1", timeout=180)
        self.journal(attempt, "activate")
        self.replace(attempt, SITE)
        if not self.wait_healthy(attempt["release"]):
            raise Problem("unhealthy", "新版本启动后健康检查没有通过")
        wrong = self.wrong_page(attempt["pages"])
        if wrong:
            raise Problem("pages", f"新版本有页面打不开：{wrong}")
        self.replace(attempt, ("worker",))

    def sample(self, attempt):
        """What is wrong right now, or None. DATABASE_AWAY by itself proves nothing against the new version; NO_HEARTBEAT means that
        readers are served well."""
        if not self.database_up():
            return DATABASE_AWAY
        boxes = self.containers(*ROLES)
        if any(box["restarts"] >= 3 for box in boxes):
            raise Problem("restarts", "新版本反复重启")
        if not self.runs(attempt):
            return "有服务没在运行"
        if not self.health(attempt["release"]):
            return "健康检查没有通过"
        wrong = self.wrong_page(attempt["pages"])
        if wrong:
            return f"页面打不开：{wrong}"
        try:
            answer = self.psql("SELECT coalesce(value->>'release','') || ' ' || floor(extract(epoch FROM now() - (value->>'at')::timestamptz)) FROM settings"
                               " WHERE key='heartbeat.worker';\n").split()
        except Problem:
            return "数据库连接用完了"
        if len(answer) != 2 or answer[0] != attempt["release"] or not -60 <= int(answer[1]) <= HEARTBEAT_SECONDS:
            return NO_HEARTBEAT
        return None

    def observe(self, state, attempt):
        """This installed program is the judge, never the new version itself. Time is counted, not looks: one at pages that hang is long."""
        self.phase(attempt, "observe")
        minutes, since = self.config()["observe_minutes"], now()
        good = bad = late = away = looks = 0
        # It answered well a moment ago; what was wrong with the version before is not said of this one.
        self.ill(False)
        self.view["recalled"] = False
        self.note(recalled=None)
        self.say("observing", f"{attempt['release']} 已装上，再盯 {minutes} 分钟")
        while good < minutes * 60:
            began = clock()
            self.sleep(self.interval)
            fault = self.sample(attempt)
            spent, looks = max(self.interval, clock() - began), looks + 1
            if fault is None:
                good, bad, late = good + min(spent, 2 * self.interval), 0, 0
            elif fault == DATABASE_AWAY:
                good, away = 0, away + spent
            elif fault == NO_HEARTBEAT:
                good, bad, late = 0, 0, late + spent
            else:
                good, bad = 0, bad + spent
            if fault:
                self.log(f"观察第 {looks} 次：{fault}")
            if bad >= max(self.patience, 3 * self.interval) or late > self.late:
                raise Problem("unstable", f"新版本连续 {(bad or late) / 60:.0f} 分钟检查不过：{fault}")
            if away > self.away:
                raise Problem("database", f"装上新版本以后，数据库前后有 {away / 60:.0f} 分钟没有应答")
            if fault and now() - since > self.limit:
                raise Problem("unsettled", "新版本一直没有稳定下来")
            if looks % 4 == 0:
                self.read_instructions(state, attempt["old"]["image"], ("revoke",))
                if self.revoked(state, attempt["sha"], attempt["run_id"]) and not self.paused(state):
                    raise Problem("revoked", "这一版刚被作废")

    def finish(self, state, attempt):
        """The records of a version whose last look, a moment ago, was good. Until they are complete it counts as being watched:
        whatever cuts this short, the next run watches it once more, or goes back."""
        self.shielded = True
        folder = Path(attempt["backup"])
        write_file(folder / "health.json", self.health_body)
        write_file(folder / "disk-after.txt", self.run("df", "-B1", "/", check=False).stdout)
        attempt.setdefault("installed_at", stamp(now()))
        write_json(self.home / "installed.json", attempt)
        self.journal(attempt, "deployed_origin_verified")
        if state.get("release", {}).get("digest") == attempt["digest"]:
            state["release"]["outcome"] = "installed"
            self.save_state(state)
        self.settle_changelog(attempt["release"], attempt["sha"])
        self.close(attempt, "installed")
        self.shielded = False
        self.ill(False)
        self.since("behind_since", False)
        self.say("idle", f"已更新到 {attempt['release']}", live=attempt["release"], candidate=None)

    def settle_changelog(self, release, sha=None):
        """Register the readers' note of the running version. One that cannot be registered is put aside, never in the way."""
        if str(self.tools) not in sys.path:
            sys.path.insert(0, str(self.tools))
        from release_changelog import retry_pending, save_pending
        pending = self.ops / "changelog-pending.json"
        try:
            if sha:
                self.put_aside(pending, unless=sha)
                save_pending(self.root, sha, dt.datetime.now(dt.timezone.utc).isoformat())
            if not retry_pending(self.root, release, runner=self.changelog_runner) and not sha:
                self.put_aside(pending)  # For the version that stays, the retention timer keeps trying.
        except (OSError, ValueError, KeyError, RuntimeError, Problem) as error:
            self.log(f"更新日志没有登记上（不影响网站）：{error}")

    def put_aside(self, pending, unless=None):
        if pending.exists() and (unless is None or unless not in pending.read_text()):
            os.replace(pending, self.ops / f"changelog-unregistered-{time.time_ns()}.json")

    def changelog_runner(self, command, **_):
        return self.run(*command, timeout=60, check=False)

    # --- going back --------------------------------------------------------------------------------------------

    def roll_back(self, state, attempt, reason):
        """Back to the previous image. Repeating it from any point is harmless; until it has worked, every tick tries again."""
        record, last = self.home / "attempt.json", self.home / "installed.json"
        if not record.exists():  # A version that has been live for a while: it is not taken away without room for the other.
            self.set_aside()
            last.chmod(0o400)  # The mark below, so that the record is never there without it.
            os.link(last, record)  # This is what brings the next run here.
        record.chmod(0o400)  # And this tells it that a return has begun. None of it needs any room, so a full disk cannot make a run forget it.
        sync_folder(self.home)
        self.shielded = True
        old, ill = attempt["old"], False
        attempt["reason"] = attempt.get("reason") or reason
        with contextlib.suppress(OSError):  # A full disk gets its room back in rebuild(); until then nothing may depend on it.
            self.phase(attempt, "rolling_back")
        self.say("rolling_back", f"正在退回 {old['release']}：{attempt['reason']}")
        try:
            self.journal(attempt, "rollback")
            with contextlib.suppress(OSError, Problem):
                self.keep_logs(attempt)
            self.restore(attempt)
            if old["healthy"] and not self.wait_healthy(old["release"]):
                # Rebuilt three times and still ill with its database up: only a repair helps, and it is not read before this ends.
                ill = attempt.get("rebuilds", 0) >= 3 and self.database_up()
                if not ill:
                    raise Problem("rollback", "旧版本的程序已经换回，但健康检查还没有通过")
            if not self.runs(old):
                raise Problem("rollback", "旧版本没有完整运行起来")
        except Exception as error:
            self.journal(attempt, "recovery_failed")
            self.ill(self.trouble(SITE))
            why = self.why(error)
            self.say("error", f"退回还没有完成：{why}；定时器每 5 分钟会再试一次，请人来看")
            self.shielded = False
            raise Problem("rollback", f"退回还没有完成：{why}") from error
        self.journal(attempt, "recovered_previous_version")
        ill = ill or not old["healthy"] and not self.wait_healthy(old["release"], 10)
        self.ill(ill)
        try:
            self.after_roll_back(state, attempt)
        except OSError as error:
            self.say("error", f"网站已经退回 {old['release']}，但硬盘写不进去，记录没有做完；腾出空间后会自动接着做")
            self.shielded = False
            raise Problem("rollback", "网站已经退回，但硬盘写不进去，记录没有做完；腾出空间后再运行一次") from error
        if ill:
            before = "重建了三次都没好" if old["healthy"] else "换版本之前就是这样"
            self.say("error", f"已退回 {old['release']}，但它现在也不健康，{before}；请马上看，修好后以它为基线签发的新版本会照常安装")
        self.shielded = False

    def restore(self, attempt, grace=60, first=False):
        """Rebuild what is not as the old version had it. Readers' part is left alone once it answers, or was rebuilt three
        times without getting well: every further time would only take it away again."""
        old, tried = attempt["old"], attempt.get("rebuilds", 0)
        site = first or not (self.env_restored(old) and self.runs(old, SITE) and (tried >= 3 or self.health(old["release"])))
        if site and self.runs(old, SITE):  # It runs and did not answer once: no reason to take it away while there is no room to start it again.
            try:
                self.set_aside()
            except Problem:
                if first or self.runs(old, ("worker",)) or not self.env_restored(old):
                    raise
                site = False  # The other version's worker goes all the same: it may be what fills the disk.
        if site or not self.runs(old, ("worker",)):
            image = None
            with contextlib.suppress(Problem):
                image = self.image_id(old["image"])
            if not image and {box["service"] for box in self.containers(*SITE) if box["running"]} == set(SITE):  # It is not taken away for one that cannot start.
                raise Problem("image", f"读不到 {old['release']} 的镜像，先不动还在跑的网站；镜像回来以后会接着退")
            attempt["rebuilds"] = tried + 1
            with contextlib.suppress(OSError):
                self.phase(attempt, attempt["phase"])
            self.rebuild(old, grace, site)
            attempt["rebuilt"] = attempt.get("rebuilt", False) or site

    def rebuild(self, old, grace=60, site=True):
        """The worker goes first, while the site may still answer, then all the rest: it may hold the migration lock or every
        database connection. Only then is the reserve given back, when nothing of what may have filled the disk runs any more."""
        left = False
        with contextlib.suppress(Problem):  # One that hangs is met again right below.
            self.remove_named(SETUP)
        for service, oneoff, patience in (("setup", "True", 10), ("worker", "False", grace)):
            try:
                self.remove(self.containers(service, oneoff=oneoff), patience)
            except Problem as error:  # Readers need neither of them. The worker is tried again below, and by every later run.
                left = True
                self.log(f"有后台容器停不掉，先把网站换回去：{error}")
        if site:
            if left and self.tight() and self.health():  # It could take all the room there is, and readers would lose a site that answers.
                raise Problem("disk", "有后台容器停不掉，硬盘又快满了，先不动正在应答的网站；腾出空间就接着退")
            self.remove(self.containers(*SITE))
            reserve = self.home / "reserve"
            if reserve.exists():  # `docker exec` cannot do without a little room. Anything else may take it, so the start gets a half of its own.
                os.truncate(reserve, min(RESERVE // 2, reserve.stat().st_size))
            try:
                self.end_orphans()
            except Problem as error:
                self.log(f"数据库现在连不上，先换回旧程序：{error}")
            reserve.unlink(missing_ok=True)
            self.write_env(old["env"])
            if self.image_id(old["tag"]) != old["image"]:
                self.docker("tag", old["image"], old["tag"])
            self.replace(old, SITE)
            if old["healthy"]:
                self.wait_healthy(old["release"])  # The worker starts either way; the caller judges.
        self.replace(old, ("worker",))

    def env_restored(self, old):
        text = self.env_text()
        return all(env_lines(text, key) == old["env"][key] for key in KEYS)

    def end_orphans(self):
        """A statement outlives the client that was removed, and keeps its locks and its connection: a slow query, a killed
        migration. No service runs at this point, so every network client is such an orphan; a person's psql comes through
        the socket. By signal, because there may be no connection left to ask with."""
        database = self.database()
        for _ in range(15):
            if self.docker("exec", database, "pkill", "-TERM", "-f", ORPHANS, check=False).returncode == 1:  # None found.
                return
            self.sleep(2)
        self.log("数据库里还有断不开的旧连接")

    def keep_logs(self, attempt):
        folder = self.home / "logs"
        folder.mkdir(mode=0o700, exist_ok=True)
        for box in self.containers(*ROLES):
            if box["release"] == [attempt["release"]]:
                with open(folder / f"{attempt['id']}-{box['service']}.log", "wb") as stream:
                    self.docker("logs", "--timestamps", "--tail", "2000", box["id"], into=stream, check=False, timeout=60)
        for stale in sorted(folder.glob("*.log"))[:-12]:
            stale.unlink()

    def after_roll_back(self, state, attempt):
        """Leave the records as if only the old version had ever run, apart from the evidence. None of this can undo the return."""
        folder, reason = Path(attempt["backup"]), attempt["reason"]
        found = state.get("release")
        if found and found["digest"] == attempt["digest"]:
            found["outcome"] = "failed"
            self.save_state(state)
        steps = [
            lambda: self.restore_gate(folder / "previous-quality-gate.json"),
            lambda: self.forget(attempt["image"]),
            # It may describe the version that is live again, which has its own way back.
            lambda: (read_json(self.home / "installed.json", {})).get("id") == attempt["id"] and (self.home / "installed.json").unlink(),
            # The image can be fetched again. Its reference goes with it, or the retention timer would stop at a missing image.
            lambda: write_json(folder / "attempt-outcome.json", {"outcome": "rolled_back", "at": stamp(now()), "release": attempt["release"],
                                                                 "candidate_image": attempt["image"], "reason": reason}),
            lambda: (folder / "candidate-image.txt").unlink(missing_ok=True),
            lambda: self.named_elsewhere(attempt["image"]) or self.drop_image(attempt["image"]),
            lambda: self.drop_note(attempt["sha"]),
        ]
        for step in steps:
            try:
                step()
            except (OSError, Problem, ValueError) as error:
                self.log(f"退回后的收尾有一步没做成（不影响网站）：{error}")
        self.close(attempt, "rolled_back", reason)
        self.since("behind_since", True)
        what = f"已从 {attempt['release']} 退回" if attempt.get("installed_at") else f"{attempt['release']} 没有装成，已退回"
        self.view["recalled"] = bool(self.view.get("recalled")) and not attempt.get("installed_at")
        self.say("idle", f"{what} {attempt['old']['release']}：{reason}", live=attempt["old"]["release"], candidate=None)

    def named_elsewhere(self, image):
        """Another recovery point needs it, from a manual release on top of this version for one; the retention timer stops at a missing image."""
        names = {path.read_text().strip() for path in self.backups.glob("release-*/*-image.txt")}
        return image in names or any(self.image_id(name) == image for name in names)

    def restore_gate(self, previous):
        gate = self.ops / "release-quality-gate.json"
        if previous.is_file():
            write_file(gate, previous.read_bytes())
        else:
            gate.unlink(missing_ok=True)

    def drop_note(self, sha):
        pending = self.ops / "changelog-pending.json"
        if (read_json(pending, {})).get("sha") == sha:
            pending.unlink()

    def remember(self, image):
        """The retention timer keeps the last two versions seen running; the predecessor must be among them before it is replaced."""
        self.edit_history(lambda history: list(dict.fromkeys([image, *history]))[:2])

    def forget(self, image):
        self.edit_history(lambda history: [item for item in history if item != image])

    def edit_history(self, change):
        path = self.maintenance / "state.json"
        value = read_json(path, {})
        history = change(value.get("history", []))
        if history != value.get("history", []):
            self.maintenance.mkdir(mode=0o700, parents=True, exist_ok=True)
            write_json(path, {**value, "history": history, "cleaned_at": 0})

    # --- one run ----------------------------------------------------------------------------------------------

    def settle(self, state, attempt, watch=True):
        """An attempt that did not end: undo it, or, if it was only being watched, watch once more. Needs release.lock."""
        release = env_value(self.env_text(), "AMP_RELEASE")
        if release not in (attempt["release"], attempt["old"]["release"]):
            self.close(attempt, "handover", "服务器已经换成别的版本，不再收拾")
            return
        phase = attempt["phase"]
        self.log(f"上次停在 {phase}，先收拾好")
        if phase == "proof":
            self.prove(state, attempt)
        elif phase in ("drain", "backup", "recheck"):
            self.abort(state, attempt, Problem("interrupted", "上次安装在切换前被打断"))
        elif phase == "observe" and watch and attempt["boot"] == boot_id() and not attempt.get("observed_again"):
            attempt["observed_again"] = True
            self.carry_on(state, attempt)
        else:
            why = {"observe": "观察期内服务器重启过，或者连续两次没有观察完", "switch": "切换到一半时被打断"}
            self.roll_back(state, attempt, why.get(phase, "继续上次没有完成的退回"))

    def revocable(self, state, live):
        """The version this program installed less than a day ago, if a signed revocation names it and its predecessor is still here."""
        installed = read_json(self.home / "installed.json")
        if (installed and installed["release"] == live["release"] and now() - moment(installed["installed_at"]) <= REVOKE_SECONDS
                and self.revoked(state, installed["sha"], installed["run_id"], only_fresh=True) and self.image_id(installed["old"]["image"])):
            return installed
        return None

    def revoke_live(self, state, live):
        """Takes such a version back. One that has to stay, because a person paused or there is no way back, is spoken of in every run."""
        installed, where, full = self.revocable(state, live), self.paused(state), None
        if installed and not where:
            with self.release_lock(600):
                if self.live()["release"] != installed["release"]:
                    return False
                where = self.paused(state)  # The lock can take minutes, and a person may have said stop meanwhile.
                if not where:
                    try:
                        self.roll_back(state, installed, "这一版被远程作废")
                        return True
                    except Problem as error:
                        if error.code != "disk":
                            raise
                        full = str(error)
        known = read_json(self.home / "installed.json", {})
        run_id = known["run_id"] if known.get("release") == live["release"] else 0
        later = [item for item in state.get("revocations", []) if item["run_id"] > run_id]
        self.view["recalled"], said = any(item["sha"][:12] == live["release"] for item in later), None
        if self.view["recalled"]:
            why = full or (f"自动更新暂停着（{where}），没有动它；要退回就运行 rollback，或者解除暂停" if installed else
                   "自动退不了（只退自动更新最近装上、不满一天、旧镜像还在的那一版），请尽快签发修好的一版")
            said = f"线上这一版已经被作废，但{why}"
        elif run_id and any(item["sha"][:12] == known["old"]["release"] and now() <= moment(item["expires_at"]) for item in later):
            said = f"刚作废的 {known['old']['release']} 是线上这一版的前一版，网站没有动；线上这一版也有同样的问题，就把它也作废"
        self.note(recalled=said)
        return False

    def tick(self):
        if self.attempt():
            state = self.state_for_return()
            with self.release_lock(600):
                attempt = self.attempt()
                if attempt:
                    self.settle(state, attempt)
            return
        with contextlib.suppress(Problem, OSError):  # Every return gives it away, and the version that stayed may have to go as well.
            self.set_aside()
        state = self.state()
        self.view["last"] = self.last_line()  # For show only.
        self.paused(state)  # Kept, so that the last known answer still counts when the database cannot be asked.
        live = self.live()
        self.view.update(live=live["release"], candidate=None)
        problem = self.read_instructions(state, live["image"])
        self.keep_state(state)
        self.look_at_site(live, problem)
        read_at = min(state.get("read_at", {}).get(kind, 0) for kind in TAGS)
        self.view["read_at"] = stamp(read_at)
        if self.revoke_live(state, live):
            return
        self.save_state(state)  # From here on a disk that cannot be written on is something to be told.
        # A registry that is away for a moment is no news. For longer, or when the newest instruction cannot be used, it is.
        unread = problem if problem and (problem.code != "unreachable" or now() - read_at > 3600) else None
        found = state.get("release")
        if not found:
            self.since("behind_since", unread)
            self.say(*(("blocked", str(unread)) if unread else ("idle", "还没有收到过发布指令")), reason=unread and unread.code)
            return
        record = found["record"]
        ready = found["seen_at"] + self.config()["hold_minutes"] * 60
        outdated = [name for name, value in record["tools"].items() if not (self.tools / name).is_file() or sha256((self.tools / name).read_bytes()) != value]
        self.view.update(tools="outdated" if outdated else "ok",
                         candidate={"release": record["sha"][:12], "sha": record["sha"], "install_after": stamp(ready), "review": record["review"],
                                    "irreversible": record["irreversible"]})
        against = self.reason_against(state, live)
        if against:
            if against.code == "current":
                self.view["candidate"] = None
            settled = against.code in ("current", "revoked")  # Nothing better is known of. That is no answer when the newest cannot be read.
            against = unread if settled and unread else against
            self.since("behind_since", not settled and against.code != "shadow" or unread)
            self.say({"current": "idle", "paused": "paused"}.get(against.code, "blocked"), str(against), reason=against.code)
            return
        self.view["reason"] = None
        if self.image_id(f"amp-release:{record['sha'][:12]}") not in (record["image"]["digest"], record["image"]["config"]):
            self.say("downloading", f"正在下载 {record['sha'][:12]}")
            try:
                self.pull(state, live, found)
            except Problem:
                if self.revoke_live(state, live):
                    return
                raise
        if now() < ready:
            self.say("waiting", f"{record['sha'][:12]} 已下载，{local(ready)}之后安装；在那之前可以暂停或作废")
            return
        self.install(state)

    @contextlib.contextmanager
    def alone(self, wait=0):
        self.home.mkdir(mode=0o700, exist_ok=True)
        with self.lock(self.home / "lock", wait, create=True, code="alone"):
            with contextlib.suppress(Problem):
                before = read_json(self.home / "status.json", {})
                self.view.update({name: before.get(name) for name in ("ill_since", "behind_since", "recalled")})
            yield

    def once(self):
        """One run of the timer. Whatever goes wrong ends as a line people can see."""
        try:
            with self.alone():
                self.tick()
            return 0
        except Problem as error:
            if error.code == "alone":  # A person's command is at work here, and it speaks for itself.
                self.log(str(error))
                return 0
            if error.code != "rollback":  # Said already, where it happened.
                self.since("behind_since", True)
                self.say("paused" if error.code == "paused" else "blocked", f"{error}{self.and_the_site()}", reason=error.code)
            return 1
        except Stopped:
            self.log("收到停止信号，已经停在安全的地方")
            return 0
        except Exception as error:
            self.since("behind_since", True)
            self.say("error", f"{unexpected(error)}，没有继续{self.and_the_site()}", reason="internal")
            raise

    def look_closely(self):
        """What is wrong with any of the services, for a message. `ill_since` is about what readers meet."""
        trouble = self.trouble()
        self.since("ill_since", trouble and self.trouble(SITE))
        self.note(ill=None)  # The message says it better.
        return trouble

    def and_the_site(self):
        """What a person has to hear along with any trouble of this program's own."""
        trouble = self.look_closely()
        return f"。网站现在也不正常：{trouble}" if trouble else ""

    # --- commands for a person on the server ------------------------------------------------------------------

    def quiet(self):
        """Let a running tick stop at its next safe point; it goes back first if it is in the middle of the switch."""
        self.run("systemctl", "stop", "aimine-auto-update.service", timeout=960, check=False)

    def status(self):
        value = read_json(self.home / "status.json", {})
        config, pause = self.config(), self.home / "PAUSE"
        timer = self.run("systemctl", "is-active", "aimine-auto-update.timer", check=False).stdout.strip()
        self.log(f"状态（{local(moment(value['at'])) if value.get('at') else '还没有运行过'}）：{'；'.join(filter(None, [value.get('message'), value.get('note')]))}")
        self.log(f"定时器：{'开着' if timer == 'active' else '关着，不会自己做任何事'}")
        self.log(f"模式：{'自动安装' if config['mode'] == 'on' else '只看不装'}，等待 {config['hold_minutes']} 分钟，观察 {config['observe_minutes']} 分钟")
        self.log(f"服务器上的暂停：{(pause.read_text().strip() or '有，没有写原因') if pause.is_file() else '没有'}")
        self.log(f"没做完的安装：{(self.attempt() or {}).get('phase', '没有')}")
        self.log(f"网站：{self.trouble() or '正常'}")
        self.log(f"线上版本：{self.live()['release']}")

    def pause(self, reason="人工暂停"):
        try:
            write_file(self.home / "PAUSE", f"{local(now())} {reason}\n")
        except OSError:
            (self.home / "PAUSE").touch()  # A full disk has no room for the words, but it is the file that counts.
        self.log("已暂停：下载会停下，还没切换的不会再切换，收到作废指令也不动网站。已经切换的那一次照常观察完，不正常就退回。恢复用 resume。")

    def resume(self):
        (self.home / "PAUSE").unlink(missing_ok=True)
        self.run("systemctl", "enable", "--now", "aimine-auto-update.timer")
        self.log("服务器上的暂停已解除，定时器开着。后台设的暂停要在后台解除。")

    def mode(self, to):
        """Only a program that has shown on this server that it can go back may install by itself."""
        with self.alone(30):
            if to == "on" and self.state().get("proved") != sha256((self.tools_home / "auto_update.py").read_bytes()):
                raise Problem("mode", "现在装着的更新程序还没有在这台服务器上演练过退回，先运行 install")
            write_json(self.home / "config.json", {**self.config(), "mode": to})
        self.log("从现在起自动安装签发的新版本。" if to == "on" else "从现在起只看不装。")

    def rollback(self, release=None):
        """A person takes back the version this program installed last. No time limit, unlike the signed revocation."""
        coming = self.coming(release)
        self.quiet()
        with self.alone(30), self.release_lock(30):
            attempt, live = self.attempt(), env_value(self.env_text(), "AMP_RELEASE")
            if attempt and attempt["phase"] == "proof":
                self.prove(self.state_for_return(), attempt)
                return
            if attempt and release not in (None, attempt["release"]):
                raise Problem("rollback", f"{attempt['release']} 的安装还没有收拾完，这次没有动；先运行 rollback {attempt['release']}")
            if not attempt:
                last = self.last_line() or {}
                gone = coming or last.get("from") == live and last["release"]
                why = (last["reason"] or "原因没有记下") if (last.get("from"), last.get("release")) == (live, gone) else "还没有开始换"
                if gone and gone != live and release in (None, gone):
                    # The version this person saw coming is gone already, maybe because quiet() just stopped it. It must not come
                    # again by itself; and one more step back is another decision.
                    self.refuse(gone)
                    self.log(f"线上是 {live}，没有动：{gone} 没有留下来（{why}），也不会再自己装，要装就重新签发。连 {live} 也要退掉的话，运行 rollback {live}")
                    return
                if release not in (None, live):
                    raise Problem("rollback", f"线上是 {live}，不是 {release}，没有动")
                attempt = read_json(self.home / "installed.json", {})
                if attempt.get("release") != live:
                    raise Problem("rollback", "线上这一版不是自动更新装的，这个命令退不了；请走人工发布")
            elif live not in (attempt["release"], attempt["old"]["release"]):
                raise Problem("rollback", "服务器已经换成别的版本，这个命令退不了；请走人工发布")
            if not self.image_id(attempt["old"]["image"]):
                raise Problem("rollback", "上一版的镜像已经不在服务器上，这个命令退不了；请走人工发布")
            self.roll_back(self.state_for_return(), attempt, "有人在服务器上要求退回")

    def coming(self, named):
        """The version that somebody who reads the status sees being put in at this moment, or waiting for it if they name it."""
        with contextlib.suppress(Problem):
            shown = read_json(self.home / "status.json", {})
            candidate = (shown.get("candidate") or {}).get("release")
            return candidate if shown.get("phase") == "installing" or candidate == named else None

    def refuse(self, release):
        """This release is not tried again; only a new signature brings the same commit back."""
        state = self.state_for_return()
        if state.get("release") and state["release"]["record"]["sha"][:12] == release:
            state["release"]["outcome"] = "failed"
            self.save_state(state)

    def last_line(self):
        with contextlib.suppress(OSError, ValueError, IndexError):
            return json.loads((self.home / "history.jsonl").read_bytes().splitlines()[-1])
        return None

    def confirm(self, release):
        """Lets one version with irreversible database changes through. If it fails, the old program may not run on what is left."""
        with self.alone(30):
            state = self.state()
            found = state.get("release")
            if not found or found["record"]["sha"][:12] != release:
                raise Problem("confirm", "等着安装的不是这一版")
            found["confirmed"] = True
            self.save_state(state)
        self.log(f"已确认 {release} 的数据库改动：{'、'.join(found['record']['irreversible']) or '没有退不回去的'}")

    def handover(self):
        """The person takes over: nothing automatic touches the server until `resume`. What was under way is brought to an end
        first, because a site left between two versions is nothing to hand to anybody."""
        self.run("systemctl", "disable", "--now", "aimine-auto-update.timer", check=False)
        self.pause("人工接手")
        self.quiet()
        with self.alone(30), self.release_lock(30):
            try:
                attempt = self.attempt()
            except Problem:  # Unreadable: kept for whoever looks into it, out of the way of the next run.
                attempt = None
                os.replace(self.home / "attempt.json", self.home / f"attempt-unreadable-{time.time_ns()}.json")
                self.log("上一次安装的记录读不懂，已经挪到一边，没法替你收拾。下面写着网站现在的样子")
            try:
                if (attempt and attempt["phase"] == "observe" and env_value(self.env_text(), "AMP_RELEASE") == attempt["release"]
                        and not self.trouble(SITE)):
                    # It only was being watched and is well, so it stays, and `rollback` and a revocation have to find the way back from it.
                    write_json(self.home / "installed.json", {**attempt, "installed_at": stamp(now())})
                    self.close(attempt, "handover", "人工接手")
                elif attempt:
                    self.settle(self.state_for_return(), attempt, watch=False)
            except (Problem, OSError) as error:
                said = (f"接手前没能把上一次安装收拾完：{self.why(error)}。定时器已经关掉，不会自己再试：排除原因后再运行一次 handover，"
                        f"或者照手册“手工理顺”做。接手时网站：{self.trouble() or '正常'}")
                self.say("error", said, reason="handover")  # What failed may just have promised that the timer tries again.
                raise Problem("handover", said) from error
        live, trouble = env_value(self.env_text(), "AMP_RELEASE"), self.look_closely()
        # The last word for as long as this lasts; without it the site would go on showing the installation that was cut short.
        self.say("paused", f"有人在服务器上接手，自动更新已停下，重启服务器也不会自己开始。线上：{live}。接手时网站：{trouble or '正常'}。交还时在服务器上运行 resume",
                 reason="handover", live=live, last=self.last_line(), candidate=None)

    def set_up(self, mode="on", tools=None):
        """Put the updater and the retention timer in place, prove here that going back works, switch the timer on.

        Run it again to renew the tools. The programs come out of the live version's own image; a live version older than
        this program has none, and then a person names the image to take them from, by its digest.
        The proof rebuilds the version that is live already with rebuild(), the very function roll_back() uses; the site
        is away while its two containers start again.
        """
        if os.geteuid() != 0 or not self.systemd.is_dir():
            raise Problem("install", "要用 root 在有 systemd 的服务器上运行")
        source = self.home / "source"
        if Path(__file__).resolve() != (source / "deploy/auto_update.py").resolve():
            self.unpack(tools)
            self.hand_on(mode)
            return
        origin = read_json(source / "origin.json")
        if "--pull" not in self.docker("compose", "run", "--help").stdout:
            raise Problem("install", "服务器上的 Docker Compose 太旧，不支持 run --pull")
        for name in ("docker-compose.yml", "deploy/Caddyfile"):
            if (source / "live" / Path(name).name).read_bytes() != (self.root / name).read_bytes():
                raise Problem("install", f"服务器上的 {name} 和线上这一版自带的不一样，要先用人工通道换好")
        self.topology()
        self.quiet()
        with self.alone(30):
            with self.release_lock(30):
                state, attempt, program = self.state(), self.attempt(), sha256(Path(__file__).read_bytes())
                if attempt:
                    if attempt["phase"] != "proof":
                        raise Problem("install", "上一次自动更新还没有收拾好，先让它做完")
                    self.prove(state, attempt)  # The last installation was cut short.
                live = self.live()
                self.untouched()
                if not self.wait_healthy(live["release"], 30):
                    raise Problem("install", "线上现在不健康，先修好再装")
                self.log(f"线上是 {live['release']}，核对无误，开始安装更新程序")
                write_json(self.home / "config.json", {**self.config(), "mode": "shadow"})
                cleaning = self.run("systemctl", "is-enabled", "aimine-release-retention.timer", check=False).stdout.strip()
                self.place(source / "deploy")
                state["tools"] = origin
                self.save_state(state)
                if state.get("proved") != program:
                    self.log("演练退回：用退回时的同一套动作，把线上这一版原样重建一次。先等后台任务收尾（最多 8 分钟，这时网站照常），再重启网站")
                    attempt = {"version": 1, "id": stamp(now()), "release": live["release"], "old": {**live, "healthy": True}, "program": program}
                    self.phase(attempt, "proof")
                    self.run("systemctl", "enable", "--now", "aimine-auto-update.timer")  # If this is cut short, the timer finishes it.
                    self.prove(state, attempt, first=True)
                    self.log("演练退回通过")
            self.log("先只看不装地跑一次：")
            state["refused"] = []  # What an older tool could not read deserves another look.
            self.save_state(state)
            self.tick()
            if cleaning in ("disabled", "masked"):
                self.log("定期清理旧版本的定时器被人关着，没有替你打开；要开就运行 systemctl enable --now aimine-release-retention.timer")
            else:
                self.run("systemctl", "enable", "--now", "aimine-release-retention.timer")
            where = self.paused(state)
            self.run("systemctl", "enable", "--now", "aimine-auto-update.timer")
            write_json(self.home / "config.json", {**self.config(), "mode": mode})
        self.log(f"装好了。{'从现在起自动安装签发的新版本' if mode == 'on' else '目前只看不装'}。"
                 + (f"注意：现在是暂停着的（{where}），解除之前不会安装。" if where else "") + "停用：运行 handover")

    def unpack(self, tools=None):
        """The programs, and beside them the two host files as the live version has them. All from images: /opt/aimine is only
        as new as the last manual release, and what lies inside a running container could have been changed from inside."""
        if tools and not PINNED.fullmatch(tools):
            raise Problem("install", "--from 要写成 镜像@sha256:…，按摘要取才不会取错")
        folder = self.home / "source"
        with self.alone(30):
            live = self.live()["image"]
            if tools and not self.image_id(tools):
                self.log("正在下载工具所在的镜像")
                self.docker("pull", "--quiet", tools, timeout=3600)
            image = self.image_id(tools or live)
            if not image:
                raise Problem("install", "工具所在的镜像读不到，再运行一次")
            created = self.docker("image", "inspect", "--format", "{{.Created}}", image).stdout.strip()[:19]
            if not tools and created < (self.state().get("tools") or {}).get("created", ""):
                raise Problem("install", "线上这一版自带的更新程序比现在装着的旧，没有换；真要换回旧的，用 --from 指明镜像")
            shutil.rmtree(folder, ignore_errors=True)
            (folder / "live").mkdir(mode=0o700, parents=True)
            self.copy_out(live, folder / "live", "docker-compose.yml", "deploy/Caddyfile")
            self.copy_out(image, folder, "deploy")
            write_json(folder / "origin.json", {"image": image, "created": created})
            if tools and "@" in tools:  # Under a tag of our own the retention timer knows it as ours, and clears it away when nothing needs it.
                self.docker("tag", image, f"amp-release:tools-{image[7:19]}")
                self.docker("image", "rm", "--no-prune", tools, check=False)
        if not (folder / "deploy/auto_update.py").is_file():
            raise Problem("install", f"{'这个镜像' if tools else '线上这一版'}里还没有自动更新程序：先用人工通道换上含它的版本，或者用 --from 指定含它的镜像")

    def copy_out(self, image, folder, *names):
        self.remove_named(FILES)
        try:
            self.docker("create", "--pull", "never", "--name", FILES, "--network", "none", image)
            for name in names:
                self.docker("cp", f"{FILES}:/app/{name}", str(folder))
        finally:
            with self.shield():
                self.remove_named(FILES)

    def hand_on(self, mode):
        """From here on the program out of the image does the work, whichever copy was started."""
        program = str(self.home / "source/deploy/auto_update.py")
        os.execv(sys.executable, [sys.executable, "-B", program, "install", "--mode", mode])

    def prove(self, state, attempt, first=False):
        """Rebuild what is live, as going back would. Whatever cuts this short, the next run of the timer takes it up again."""
        self.shielded, old = True, attempt["old"]
        try:
            self.restore(attempt, 480 if first else 60, first)
            self.phase(attempt, "proof")
            if not self.wait_healthy(old["release"]):
                raise Problem("rollback", "原样重建之后健康检查没有通过")
        except Exception as error:
            self.ill(self.trouble(SITE))
            why = self.why(error)
            self.say("error", f"安装时的演练没有做完：{why}；定时器每 5 分钟会再试一次，请马上看一下网站")
            self.shielded = False
            raise Problem("rollback", f"安装时的演练没有做完：{why}。自动更新没有启用，请马上看一下网站") from error
        if attempt.get("rebuilt"):
            state["proved"] = attempt["program"]
            self.save_state(state)
        (self.home / "attempt.json").unlink()
        sync_folder(self.home)
        self.shielded = False

    def place(self, source):
        self.tools_home.mkdir(mode=0o755, parents=True, exist_ok=True)
        self.tools_home.chmod(0o755)
        for name, permissions in TOOLS.items():
            write_file(self.tools_home / name, (source / name).read_bytes(), permissions)
        for name in UNITS:
            write_file(self.units / name, (source / name).read_bytes(), 0o644)
        self.tools = self.tools_home
        self.run("systemctl", "daemon-reload")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def main(argv=None):
    parser = argparse.ArgumentParser(description="AI矿策自动更新（手册：docs/runbooks/auto-update.md）")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("tick", help="定时器调用：看一次有没有新版本，该装就装")
    commands.add_parser("status", help="现在的状态")
    commands.add_parser("pause", help="暂停").add_argument("reason", nargs="?", default="人工暂停")
    commands.add_parser("resume", help="解除服务器上的暂停，把定时器打开")
    commands.add_parser("mode", help="自动安装，还是只看不装").add_argument("to", choices=["on", "shadow"])
    commands.add_parser("rollback", help="退回自动更新装上的这一版").add_argument("release", nargs="?", help="刚退回过一次、还要再退一版时，写明要退掉的是哪一版")
    commands.add_parser("confirm", help="允许安装含退不回去的数据库改动的一版").add_argument("release", help="版本号前 12 位")
    commands.add_parser("handover", help="人工接手：先把没做完的安装收拾好，再停下自动更新")
    placing = commands.add_parser("install", help="安装或更换这套程序")
    placing.add_argument("--mode", choices=["on", "shadow"], default="on")
    placing.add_argument("--from", dest="tools", metavar="镜像@sha256:…", help="线上那一版还没有这套程序时，从这个镜像里取")
    given = vars(parser.parse_args(argv))
    command = given.pop("command")
    os.umask(0o077)
    updater = Updater()
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, lambda *_: setattr(updater, "stopping", True))
    if command == "tick":
        return updater.once()
    try:
        getattr(updater, {"install": "set_up"}.get(command, command))(**given)
        return 0
    except (Problem, OSError) as error:
        updater.log(str(error) if isinstance(error, Problem) else unexpected(error))
    except Stopped:
        updater.log("收到停止信号，已经停下")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
