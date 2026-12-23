"""The updater against a small stand-in for Docker, PostgreSQL and the site (TASK-1050). No network, Docker or root.

World is everything that outlives the updater: when a test kills the updater at any command, the next one meets the same
containers, images and files a real server would have. deploy/rehearse_update.py does the same with the real things.
"""
import base64
import configparser
import contextlib
import hashlib
import http.server
import io
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import tarfile
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

import auto_update
from auto_update import Problem, Updater, env_lines, env_replace, env_value

HERE = Path(__file__).resolve().parent
OLD, NEW, NEXT = "a" * 40, "b" * 40, "c" * 40
START = auto_update.moment("2026-12-23T00:00:00Z")
ENV = ("# hand-written\nexport POSTGRES_PASSWORD='s3cret=x'\nAPP_IMAGE=amp-release:" + OLD[:12] + "\nAMP_RELEASE=" + OLD[:12]
       + "\nSITE_URL=https://example.test # the site\nLAST=without-newline")


def digest_of(name):
    return "sha256:" + hashlib.sha256(name.encode()).hexdigest()


def gzip_tar():
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        archive.addfile(tarfile.TarInfo("uploads/a.pdf"), io.BytesIO(b""))
    return stream.getvalue()


class Killed(BaseException):
    """kill -9 or a power cut: nothing of the updater runs any more."""


class World:
    def __init__(self, folder):
        self.root, self.backups = folder / "aimine", folder / "backup"
        (self.root / ".ops").mkdir(parents=True)
        (self.root / "deploy").mkdir()
        self.backups.mkdir()
        self.maintenance = folder / "maintenance"
        (self.root / ".ops/release.lock").touch()
        (self.root / "docker-compose.yml").write_text("services: {}\n")
        (self.root / "deploy/Caddyfile").write_text("site\n")
        (self.root / ".env").write_text(ENV)
        self.time = START
        self.boot = "boot-1"
        self.images = {}
        self.containers = {}
        self.serial = 0
        self.database_up = True  # A version flawed with "database" takes it down for as long as it runs.
        self.stuck = set()  # Services whose container neither stops nor goes away.
        self.hanging = set()  # The same, and every command that names it hangs as well.
        self.first_beat = 0  # Seconds a worker needs before it gives its first sign.
        self.migrations = {"content/1.sql": "1" * 64}
        self.known = {OLD[:12]: dict(self.migrations), NEW[:12]: {**self.migrations, "content/2.sql": "2" * 64},
                      NEXT[:12]: {**self.migrations, "content/2.sql": "2" * 64}}
        self.settings = {}
        self.orphans = False  # Statements of a removed container that still run and use up the connections.
        self.broken = {}  # release -> what is wrong with it: start, web (that one does not start), health, pages, heartbeat, restarts, migrate, connections
        self.registry = {}
        self.signed = {}
        self.commands = []
        self.kill = None  # (command number, "before" | "after")
        self.stop_at = None  # a command during which `systemctl stop` arrives
        self.on_command = None
        self.article = True
        self.units = {}  # systemd: name -> "enabled" | "disabled"; what is missing was never installed
        self.while_pulling = None  # What happens during a long download.
        self.while_migrating = None
        self.full = None  # Bytes the reserve held when the disk ran full, less what was written since: only what is given back can be written on.
        self.eater = None  # The version that filled it takes the rest of what is given back at once, for as long as it runs.
        self.fills = None  # (version, service): it fills it as soon as that one runs.
        self.programs = {}  # image -> a folder with what it carries
        self.add_image(OLD)
        self.up(["db", "api", "web", "worker"])
        write = auto_update.write_json
        home = self.root / ".ops/auto-update"
        home.mkdir()
        write(home / "config.json", {"mode": "on", "hold_minutes": 60, "observe_minutes": 15})

    def add_image(self, sha):
        image = digest_of("image " + sha)
        self.images[image] = {"tags": [f"amp-release:{sha[:12]}"], "release": sha[:12]}
        return image

    def reserve(self):
        path = self.root / ".ops/auto-update/reserve"
        return path.stat().st_size if path.exists() else 0

    def fill(self, by=None):
        self.full, self.eater = self.reserve(), by

    def spare(self):
        return self.full - self.reserve()

    def take(self, size):
        blocks = -(-size // 4096) * 4096
        if self.full is not None:
            if self.spare() < blocks:
                raise OSError(28, "No space left on device")
            self.full -= self.spare() if self.eater in [release for _, release in self.running()] else blocks

    def find(self, reference):
        return next((key for key, item in self.images.items() if reference == key or reference in item["tags"]), None)

    def up(self, services):
        text = (self.root / ".env").read_text()
        image = self.find(env_value(text, "APP_IMAGE"))
        for service in services:
            self.serial += 1
            self.containers[f"{self.serial:064x}"] = {
                "service": service, "project": "amp", "oneoff": "False", "image": image, "running": True, "release": env_value(text, "AMP_RELEASE"),
                "name": f"amp-{service}-1", "since": self.time, "dying": False}

    def of(self, service, project="amp"):
        return [box for box in self.containers.values() if box["service"] == service and box["project"] == project and box["oneoff"] == "False"]

    def flaw(self, release, kind):
        return kind in self.broken.get(release, ())

    def web(self):
        boxes = [box for box in self.of("web") if box["running"]]
        apis = [box for box in self.of("api") if box["running"]]
        return boxes[0]["release"] if len(boxes) == 1 and len(apis) == 1 and boxes[0]["release"] == apis[0]["release"] else None

    def answers(self):
        """PostgreSQL does."""
        return self.database_up and not any(self.flaw(release, "database") for _, release in self.running())

    def running(self):
        return sorted((box["service"], box["release"]) for role in ("api", "web", "worker") for box in self.of(role) if box["running"])

    # --- the command line the updater sees

    def command(self, words, given, into):
        """(exit code, stdout)"""
        if words[0] == "systemctl":
            timers = [word for word in words[2:] if word.endswith(".timer")]
            if words[1] in ("enable", "disable"):
                self.units.update({name: words[1] + "d" for name in timers})
            if words[1] == "is-enabled":
                return (0 if self.units.get(timers[0]) == "enabled" else 1), self.units.get(timers[0], "not-found")
            if words[1] == "is-active":
                return (0, "active") if self.units.get(timers[0]) == "enabled" else (3, "inactive")
            return 0, ""
        if words[0] == "tar":
            return 0, "uploads/a.pdf\n"
        if words[0] == "df":
            return 0, "disk\n"
        assert words[0] == "docker", words
        words = words[1:]
        if words[0] in ("rm", "stop", "inspect") and any({key, box["name"]} & set(words) for key, box in self.containers.items() if box["service"] in self.hanging):
            self.time += 60
            raise Problem("timeout", f"docker {words[0]} hangs")
        if words[0] == "compose" and words[1] == "--project-name":
            return self.compose(words[7:])
        if words[:3] == ["compose", "run", "--help"]:
            return 0, "--pull"
        name = "_".join(words[:2]) if words[0] == "image" else words[0]
        return getattr(self, "do_" + name)(words[2:] if words[0] == "image" else words[1:], given, into)

    def do_ps(self, words, *_):
        project = next((word.rsplit("=", 1)[1] for word in words if word.startswith("label=")), None)
        listed = {key: box for key, box in self.containers.items() if project in (None, box["project"])}
        return 0, "\n".join(f"{key} {box['service']} {box['oneoff']}" if "--format" in words else key for key, box in listed.items())

    def do_inspect(self, words, *_):
        lines = []
        for key in words[2:]:
            box = self.containers.get(key)
            if not box:
                return 1, ""
            if "Mounts" in words[1]:
                lines.append("amp_data")
                continue
            restarts = 3 if self.flaw(box["release"], "restarts") else 0
            lines.append(json.dumps({"id": key, "service": box["service"], "oneoff": box["oneoff"], "image": box["image"], "running": box["running"],
                                     "restarts": restarts, "release": [box["release"]]}))
        return 0, "\n".join(lines)

    def do_image_inspect(self, words, *_):
        key = self.find(words[2])
        if not key:
            return 1, ""
        if words[1] == "{{.Created}}":
            return 0, self.images[key].get("created", "2026-12-20T00:00:00.123456789Z")
        return 0, key if words[1] == "{{.Id}}" else json.dumps(self.images[key]["tags"])

    def do_image_rm(self, words, *_):
        reference = words[1]
        key = self.find(reference)
        if not key or any(box["image"] == key for box in self.containers.values()) and self.images[key]["tags"] in ([reference], []):
            return 1, ""
        self.images[key]["tags"] = [tag for tag in self.images[key]["tags"] if tag != reference]
        if not self.images[key]["tags"]:
            del self.images[key]
        return 0, ""

    def do_tag(self, words, *_):
        key = self.find(words[0])
        for item in self.images.values():
            item["tags"] = [tag for tag in item["tags"] if tag != words[1]]
        self.images[key]["tags"].append(words[1])
        return 0, ""

    def do_pull(self, words, *_):
        host, digest = words[1].split("/", 1)[0], words[1].split("@")[1]
        if host in self.broken.get("hosts", ()):
            return 1, ""
        sha = next(sha for sha in (OLD, NEW, NEXT) if digest_of("image " + sha) == digest)
        self.images.setdefault(digest, {"tags": [], "release": sha[:12]})["tags"].append(words[1])
        return 0, ""

    def do_stop(self, words, *_):
        for key in words[2:]:
            self.containers[key]["running"] = self.containers[key]["service"] in self.stuck
        return 0, ""

    def do_restart(self, words, *_):
        for key in words[2:]:
            self.containers[key].update(running=True, since=self.time)
        return 0 if words[2:] else 1, ""

    def do_rm(self, words, *_):
        for word in words[1:]:
            for key in [key for key, box in self.containers.items() if word in (key, box["name"]) and box["service"] not in self.stuck]:
                self.orphans = self.orphans or self.flaw(self.containers[key]["release"], "connections")
                del self.containers[key]
        return 0, ""

    def do_diff(self, words, *_):
        return 0, "C /tmp\n" + ("C /app\nC /app/x.ts\n" if self.broken.get("patched") else "")

    def do_logs(self, *_):
        return 0, "a line\n"

    def do_create(self, words, *_):
        assert words[words.index("--pull") + 1] == "never" and words[words.index("--network") + 1] == "none", words
        self.containers["e" * 64] = {"service": None, "project": None, "oneoff": None, "image": self.find(words[-1]), "running": False, "release": None,
                                     "name": words[words.index("--name") + 1]}
        return 0, ""

    def do_cp(self, words, *_):
        name, path = words[0].split(":")
        image = next(box["image"] for box in self.containers.values() if box["name"] == name)
        source = self.programs[image] / Path(path).relative_to("/app")
        (shutil.copytree if source.is_dir() else shutil.copyfile)(source, Path(words[1]) / source.name)
        return 0, ""

    def do_exec(self, words, given, into):
        if "register-release-notes.ts" in " ".join(words):
            return 0, "{}"
        words = [word for word in words if word != "-i"]
        if not self.answers() or self.containers[words[0]]["service"] != "db":
            return 2, ""
        if words[1] == "pg_isready":
            return 0, ""
        if words[1] == "pg_dump":
            into.write(b"PGDMP" + json.dumps(self.migrations).encode())
            return 0, ""
        if words[1] == "pg_restore":
            return 0, "; Archive\n"
        if words[1] == "pkill":
            assert not [box for box in self.running() if box[0] not in self.stuck | self.hanging], "a working service would lose its connections"
            found, self.orphans = self.orphans, False
            return 0 if found else 1, ""
        if self.orphans or any(self.flaw(box["release"], "connections") for role in ("api", "web", "worker") for box in self.of(role) if box["running"]):
            return 2, ""
        return 0, self.sql(given.decode(), dict(word.split("=", 1) for word in words if "=" in word))

    def sql(self, text, values):
        if "auto_update.status" in text:
            self.settings["auto_update.status"] = json.loads(values["value"])
            return ""
        if "auto_update.control" in text:
            return self.settings.get("auto_update.control", "")
        if "schema_migrations" in text:
            return json.dumps(list(self.migrations.items()))
        if "pg_database_size" in text:
            return "1000"
        if "heartbeat.worker" in text:
            boxes = [box for box in self.of("worker") if box["running"]]
            if boxes and self.time - boxes[0]["since"] < self.first_beat:
                return f"{OLD[:12]} 400"
            return f"{boxes[0]['release']} {900 if self.flaw(boxes[0]['release'], 'heartbeat') else 5}" if boxes else ""
        raise AssertionError(text)

    def do_run(self, words, given, into):
        image, code = words[words.index("--entrypoint") + 2], words[-1]
        assert "--rm" in words and words[words.index("--pull") + 1] == "never" and words[words.index("--network") + 1] == "none", words
        release = self.images[self.find(image)]["release"]
        if "loadMigrationInventory" in code:
            return 0, json.dumps([{"name": name, "sha256": digest} for name, digest in self.known[release].items()])
        if "scoringConfirmed" in code:
            return 0, json.dumps({"needs": "x", "confirmed": not self.flaw(release, "scoring")})
        into.write(gzip_tar())
        return 0, ""

    def compose(self, words):
        if words[0] == "config":
            return 0, "db\nsetup\napi\nweb\nworker\n" + "".join(name + "\n" for name in self.broken.get("services", ()))
        flags = " ".join(words)
        assert "--no-deps" in flags and "--pull never" in flags, flags
        release = env_value((self.root / ".env").read_text(), "AMP_RELEASE")
        if words[0] == "run":
            assert "--rm" in flags and "--name amp-update-setup" in flags, flags
            assert not any(box["name"] == "amp-update-setup" for box in self.containers.values())
            if "migrate.ts" in flags:
                self.migrations.update(self.known[release])
                return (1 if self.flaw(release, "migrate") else 0), ""
            return 0, "{}"
        assert "--no-build" in flags and "--force-recreate" in flags, flags
        services = [word for word in words[1:] if word in ("api", "web", "worker")]
        for service in services:
            assert not self.of(service), f"{service} left over: compose would keep or rename it"
        try:
            self.take(65536 * len(services))  # Docker writes for every container it starts: seen on a disk that was really full.
        except OSError:
            return 1, ""
        self.up([service for service in services if not self.flaw(release, "start") and not (service == "web" and self.flaw(release, "web"))])
        if self.fills in [(release, service) for service in services]:
            self.fill(by=release)
        return 0, ""


class FakeUpdater(Updater):
    interval = 30

    def __init__(self, world):
        super().__init__(root=world.root, backups=world.backups, host="example.test", tools=HERE, maintenance=world.maintenance)
        self.world = world
        self.lines = []

    def log(self, text):
        self.lines.append(text)

    def sleep(self, seconds):
        self.check_stop()
        self.world.time += seconds

    def hand_on(self, mode):
        """The real one starts the unpacked program in its place; here that is the same code under its new path."""
        with mock.patch.object(auto_update, "__file__", str(self.home / "source/deploy/auto_update.py")):
            self.set_up(mode)

    def run(self, *command, timeout=60, given=b"", source=None, into=None, check=True, meanwhile=None, every=0):
        self.check_stop()
        world = self.world
        number = len(world.commands)
        world.commands.append(" ".join(command))
        if world.kill == (number, "before"):
            raise Killed()
        if world.on_command:
            world.on_command(world.commands[-1])
        world.time += 0.2
        if meanwhile and "scripts/migrate.ts" in command and world.while_migrating:
            world.while_migrating(meanwhile)
        elif meanwhile and world.while_pulling:
            world.while_pulling()
            meanwhile()
        code, out = world.command(list(command), given, into)
        if world.kill == (number, "after"):
            raise Killed()
        if world.stop_at == number:
            self.stopping = True
            self.check_stop()
        if code and check:
            raise Problem("command", f"{' '.join(command[:4])} {code}")
        return subprocess.CompletedProcess(command, code, out, "")

    def get(self, path, limit=0):
        world, release = self.world, self.world.web()
        if path == "/api/health":  # The API answers this one, whether or not anything serves the pages.
            release = next((box["release"] for box in world.of("api") if box["running"]), None)
        if not release or world.flaw(release, "start"):
            return 0, b""
        if path == "/api/health":
            ok = world.answers() and not world.orphans and not world.flaw(release, "health")
            return (200 if ok else 503), json.dumps({"ok": ok, "db": "ok" if ok else "down", "release": release}).encode()
        if world.flaw(release, "pages") and path == "/policies":
            return 302, b""
        if world.flaw(release, "hangs"):
            world.time += 15
            return 0, b""
        if world.flaw(release, "article") and path.startswith("/items/"):
            return 500, b""
        if path == "/new":
            return (404 if release == OLD[:12] else 200), b""
        return 200, b'<a href="/items/abcdefgh1234">x</a>' if world.article and path == "/all" else b""

    def fetch(self, tag):
        found = self.world.registry.get(tag)
        if isinstance(found, Exception):
            raise found
        return found

    def verify(self, image, record, bundle):
        assert self.world.find(image), "the verifier's image is gone"
        claims = self.world.signed.get(record)
        return {"ok": True, "sha256": hashlib.sha256(record).hexdigest(), **claims} if claims else {"ok": False, "reason": "SIGNATURE_ERROR"}


def claims_for(record):
    signer = f"{auto_update.REPOSITORY}/.github/workflows/{auto_update.WORKFLOWS[record['kind']]}@refs/heads/main"
    return {"san": signer, "claims": {
        "8": "https://token.actions.githubusercontent.com", "9": signer, "10": record["sha"], "11": "github-hosted", "12": auto_update.REPOSITORY,
        "13": record["sha"], "14": "refs/heads/main", "15": "1401522585", "17": "278651942", "18": signer, "19": record["sha"],
        "20": "workflow_dispatch", "21": f"{auto_update.REPOSITORY}/actions/runs/{record['run_id']}/attempts/{record['attempt']}", "22": "public"}}


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Case(unittest.TestCase):
    world = None

    def setUp(self):
        if self.world:
            self.world.full = None  # A second one within a test: what is patched for the first is still in place.
        self.folder = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.folder)
        self.world = World(self.folder)
        for patch in (mock.patch.object(auto_update, "now", lambda: self.world.time), mock.patch.object(auto_update, "clock", lambda: self.world.time),
                      mock.patch.object(auto_update, "boot_id", lambda: self.world.boot), mock.patch.object(os, "fsync", lambda _: None),
                      mock.patch.object(auto_update, "RESERVE", 4 * 1024 * 1024), mock.patch.object(auto_update, "write_file", self.write_file),
                      mock.patch.object(os, "statvfs", self.statvfs), mock.patch.object(os, "posix_fallocate", self.fallocate)):
            patch.start()
            self.addCleanup(patch.stop)

    def write_file(self, path, data, *args, real=auto_update.write_file):
        self.world.take(len(data if isinstance(data, bytes) else data.encode()))
        real(path, data, *args)

    def fallocate(self, descriptor, offset, size, real=os.posix_fallocate):
        self.world.take(size - os.fstat(descriptor).st_size)
        real(descriptor, offset, size)

    def statvfs(self, path, real=os.statvfs):
        if self.world.full is None:
            return real(path)
        return types.SimpleNamespace(f_bavail=self.world.spare() // 4096, f_frsize=4096)

    def release(self, sha=NEW, basis=OLD, run_id=100, **changes):
        return {"version": 1, "kind": "release", "number": 7, "attempt": 1, "run_id": run_id, "created_at": auto_update.stamp(self.world.time),
                "expires_at": auto_update.stamp(self.world.time + 7 * 86400), "sha": sha, "basis": basis,
                "image": {"digest": digest_of("image " + sha), "config": digest_of("config " + sha), "compressed_bytes": 10, "unpacked_bytes": 20},
                "host": {name: file_hash(self.world.root / name) for name in ("docker-compose.yml", "deploy/Caddyfile")},
                "tools": {name: file_hash(HERE / name) for name in auto_update.TOOLS}, "updater": 1, "selection": None,
                "migrations": ["content/2.sql"], "irreversible": [], "pages": ["/new"],
                "review": auto_update.REPOSITORY + "/issues/348#issuecomment-1", **changes}

    def revoke(self, sha=NEW, run_id=200, hours=24, **changes):
        return {"version": 1, "kind": "revoke", "number": 3, "attempt": 1, "run_id": run_id, "created_at": auto_update.stamp(self.world.time),
                "expires_at": auto_update.stamp(self.world.time + hours * 3600), "sha": sha, "earlier": [], **changes}

    def publish(self, record, signed=True):
        raw = json.dumps(record).encode()
        self.world.registry[auto_update.TAGS[record["kind"]]] = (raw, b"{}")
        if signed:
            self.world.signed[raw] = claims_for(record)
        return raw

    def tick(self, minutes=5):
        """One run of the timer's service in a fresh process."""
        self.world.time += minutes * 60
        updater = FakeUpdater(self.world)
        with contextlib.redirect_stdout(io.StringIO()):
            updater.once()
        return updater

    def ticks(self, count):
        return [self.tick() for _ in range(count)][-1]

    @property
    def status(self):
        return json.loads((self.world.root / ".ops/auto-update/status.json").read_text())

    def assert_on(self, sha, message=None):
        """All three services, .env and nothing else; no attempt left behind."""
        world = self.world
        self.assertEqual(world.running(), [(role, sha[:12]) for role in ("api", "web", "worker")], message)
        self.assertEqual(sum(len(world.of(role)) for role in ("api", "web", "worker")), 3, message)
        self.assertEqual(env_value((world.root / ".env").read_text(), "AMP_RELEASE"), sha[:12], message)
        self.assertFalse((world.root / ".ops/auto-update/attempt.json").exists(), message)
        self.assertFalse([box for box in world.containers.values() if box["name"].startswith("amp-update")], message)
        if sha == OLD:
            self.assertEqual((world.root / ".env").read_text(), ENV, message)

    def install_new(self):
        self.publish(self.release())
        self.tick()
        self.tick(61)
        self.assert_on(NEW)


class EnvTests(unittest.TestCase):
    def test_a_change_and_its_return_leave_every_byte(self):
        for text in (ENV, ENV + "\n", ENV.replace("AMP_RELEASE=aaaaaaaaaaaa\n", "") + "\nAMP_RELEASE=aaaaaaaaaaaa", "", "A=1\n", "export AMP_RELEASE = 'x' # y\nB=2\n"):
            before = {key: env_lines(text, key) for key in auto_update.KEYS}
            changed = text
            for key in auto_update.KEYS:
                changed = env_replace(changed, key, [f"{key}=new\n"])
            self.assertEqual([env_value(changed, key) for key in auto_update.KEYS], ["new"] * 3)
            others = [line for line in text.splitlines() if not any(line + "\n" in lines or line in lines for lines in before.values())]
            self.assertEqual([line for line in changed.splitlines() if line in others], others)
            back = changed
            for key in auto_update.KEYS:
                back = env_replace(back, key, before[key])
            self.assertEqual(back.removesuffix("\n"), text.removesuffix("\n"))  # A missing last newline may be added.
            self.assertTrue(back == text or not text.endswith("\n"))

    def test_values(self):
        self.assertEqual(env_value("X=1\nAMP_RELEASE=\"abc\" # note\n", "AMP_RELEASE"), "abc")
        self.assertEqual(env_value("AMP_RELEASE = abc # note\n", "AMP_RELEASE"), "abc")
        self.assertIsNone(env_value("# AMP_RELEASE=abc\nXAMP_RELEASE=abc\nAMP_RELEASES=abc\n", "AMP_RELEASE"))
        with self.assertRaises(Problem):
            env_value("AMP_RELEASE=a\nexport AMP_RELEASE=b\n", "AMP_RELEASE")


class RecordTests(Case):
    def refused(self, raw, kind="release", code="record"):
        with self.assertRaises(Problem) as caught:
            auto_update.parse_record(raw if isinstance(raw, bytes) else json.dumps(raw).encode(), kind)
        self.assertEqual(caught.exception.code, code)

    def test_every_field_is_looked_at(self):
        good = self.release()
        self.assertEqual(auto_update.parse_record(json.dumps(good).encode(), "release"), good)
        self.assertEqual(auto_update.parse_record(json.dumps(self.revoke()).encode(), "revoke")["sha"], NEW)
        bad = {"version": 2, "kind": "revoke", "number": 0, "attempt": True, "run_id": "100", "created_at": "2026-12-23", "expires_at": "2027-12-23T00:00:00Z",
               "sha": NEW[:12], "basis": NEW, "image": {**good["image"], "digest": "latest"}, "host": {"docker-compose.yml": "0" * 64}, "tools": {},
               "updater": 1.0, "selection": "yes", "migrations": ["../x.sql; rm"], "irreversible": ["content/2.sql\nx"], "pages": ["//evil", "http://x"],
               "review": "https://github.com/someone/else/issues/1#issuecomment-1"}
        self.assertEqual(set(bad), set(good))
        for name, value in bad.items():
            with self.subTest(name):
                self.refused({**good, name: value})
                self.refused({key: item for key, item in good.items() if key != name})
        self.refused({**good, "extra": 1})
        self.refused({**good, "expires_at": good["created_at"]})
        self.refused(b"[]")
        self.refused(b"\xff")
        self.refused(json.dumps(good).replace('"sha"', '"sha": "x", "sha"', 1).encode())
        self.refused(self.revoke(), "release")
        self.refused(good, "revoke")

    def test_a_record_for_a_newer_updater_says_so(self):
        self.refused({**self.release(), "updater": 2, "something": "new"}, code="host")

    def test_every_claim_must_be_ours(self):
        for record in (self.release(), self.revoke()):
            raw = json.dumps(record).encode()
            good = {"sha256": hashlib.sha256(raw).hexdigest(), **claims_for(record)}
            auto_update.check_claims(good, raw, record)
            needed = {"8", "9", "11", "12", "14", "15", "17", "18", "20", "21"} | ({"13", "19"} if record["kind"] == "release" else set())
            for name in needed:
                with self.subTest(name), self.assertRaises(Problem) as caught:
                    auto_update.check_claims({**good, "claims": {**good["claims"], name: good["claims"][name] + "x"}}, raw, record)
                self.assertEqual(caught.exception.code, "identity")
            other = claims_for({**record, "kind": "revoke" if record["kind"] == "release" else "release"})
            for answer in ({**good, "san": good["san"].replace("refs/heads/main", "refs/heads/main2")}, {**good, **other}, {**good, "claims": None}):
                with self.assertRaises(Problem):
                    auto_update.check_claims(answer, raw, record)
            with self.assertRaises(Problem) as caught:
                auto_update.check_claims(good, raw + b" ", record)
            self.assertEqual(caught.exception.code, "signature")


class FetchTests(unittest.TestCase):
    def fetch(self, *answers):
        opener, asked = mock.Mock(), []
        waiting = list(answers)

        def answer(request, timeout):
            asked.append(request)
            item = waiting.pop(0)
            if isinstance(item, Exception):
                raise item
            stream = io.BytesIO(item)
            stream.headers = {}
            return stream
        opener.open = answer
        with mock.patch.object(auto_update.urllib.request, "build_opener", return_value=opener):
            return Updater(root="/nowhere").fetch("server-release"), asked

    def manifest(self, *layers):
        return json.dumps({"schemaVersion": 2, "layers": [{"mediaType": kind, "data": base64.b64encode(data).decode()} for kind, data in layers]}).encode()

    def test_reads_both_files_from_the_registry_itself(self):
        found, asked = self.fetch(b'{"token":"t"}', self.manifest((auto_update.RECORD_TYPE, b"record"), (auto_update.BUNDLE_TYPE, b"bundle")))
        self.assertEqual(found, (b"record", b"bundle"))
        self.assertEqual([request.host for request in asked], ["ghcr.io", "ghcr.io"])
        self.assertTrue(asked[1].full_url.endswith("/v2/crhis-cp/ai-mine/manifests/server-release"))

    def test_absent_unreachable_and_odd_answers_are_told_apart(self):
        error = auto_update.urllib.error.HTTPError("u", 404, "no", {}, None)
        self.assertIsNone(self.fetch(b'{"token":"t"}', error)[0])
        for code, answers in (("unreachable", [OSError("down")]), ("unreachable", [b'{"token":"t"}', auto_update.urllib.error.HTTPError("u", 302, "x", {}, None)]),
                              ("unreachable", [auto_update.http.client.BadStatusLine("x")]), ("unreachable", [b"[" * 60000]),
                              ("malformed", [b'{"token":"t"}', b"x" * 70000]), ("malformed", [b'{"token":"t"}', b"[" * 60000]),
                              ("malformed", [b'{"token":"t"}', b'{"layers":[]}']), ("malformed", [b'{"token":"t"}', b'{"layers":[7,null]}']),
                              ("malformed", [b'{"token":"t"}', self.manifest((auto_update.BUNDLE_TYPE, b"b"), (auto_update.RECORD_TYPE, b"r"))])):
            with self.assertRaises(Problem) as caught:
                self.fetch(*answers)
            self.assertEqual(caught.exception.code, code)


class ReadBodyTests(unittest.TestCase):
    """A real answer over a real socket: urllib's own timeout starts anew with every byte."""

    def test_an_answer_is_whole_in_time_or_an_error(self):
        class Site(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Length", {"/cut": "20"}.get(self.path, "10"))
                self.end_headers()
                with contextlib.suppress(OSError):
                    for _ in range(10):
                        self.wfile.write(b"x")
                        self.wfile.flush()
                        time.sleep(0.1 if self.path == "/drip" else 0)

            def log_message(self, *_):
                pass
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            opener = auto_update.urllib.request.build_opener(auto_update.urllib.request.ProxyHandler({}))

            def read(path, limit=100):
                with opener.open(f"http://127.0.0.1:{server.server_port}{path}", timeout=5) as response:
                    return auto_update.read_body(response, limit, 0.3)
            self.assertEqual((read("/"), read("/", 4)), (b"x" * 10, b"xxxx"))
            for path, words in (("/cut", "cut short"), ("/drip", "too slow")):
                with self.assertRaisesRegex(ValueError, words):
                    read(path)
            server.shutdown()


class TickTests(Case):
    def test_a_good_release_waits_then_goes_in(self):
        self.publish(self.release())
        first = self.tick()
        self.assertEqual(self.status["phase"], "waiting")
        self.assertIn("amp-release:" + NEW[:12], self.world.images[digest_of("image " + NEW)]["tags"])
        self.assertEqual(self.world.images[digest_of("image " + NEW)]["tags"], ["amp-release:" + NEW[:12]], "no digest reference may stay")
        self.assert_on(OLD)
        self.tick(50)
        self.assert_on(OLD)
        self.tick(10)
        self.assert_on(NEW)
        self.assertEqual(self.status["phase"], "idle")
        self.assertEqual(self.world.settings["auto_update.status"]["live"], NEW[:12])
        self.assertEqual(self.world.migrations, self.world.known[NEW[:12]])
        self.assertTrue(first.lines)
        env = (self.world.root / ".env").read_text()
        self.assertEqual(env, ENV.replace(OLD[:12], NEW[:12]))
        journals = list((self.world.root / ".ops").glob(f"release-{NEW[:12]}-*.json"))
        self.assertEqual([json.loads(path.read_text())["phase"] for path in journals], ["deployed_origin_verified"])
        self.assertEqual(json.loads((self.world.root / ".ops/release-quality-gate.json").read_text())["status"], "pending")
        self.assertEqual(json.loads((self.world.root / ".ops/changelog-pending.json").read_text())["sha"] if (self.world.root / ".ops/changelog-pending.json").exists() else NEW, NEW)
        self.assertEqual(json.loads((self.world.maintenance / "state.json").read_text())["history"], [digest_of("image " + OLD)])
        before = len(self.world.commands)
        self.tick()
        self.assertEqual(self.status["reason"], "current")
        self.assertFalse([line for line in self.world.commands[before:] if re.search(r"compose .*(up|run)|docker (stop|rm|pull|restart)", line)])

    def test_nothing_to_do_changes_nothing(self):
        self.tick()
        self.assertEqual((self.status["phase"], self.status["live"], self.status["mode"]), ("idle", OLD[:12], "on"))
        self.world.registry["server-release"] = Problem("unreachable", "down")
        self.tick()
        self.assertEqual((self.status["phase"], self.status["note"], self.status["behind_since"]), ("idle", "down", None))
        since = self.tick(61).view["behind_since"]
        self.assertEqual((self.status["phase"], self.status["reason"]), ("blocked", "unreachable"))
        self.assertEqual((self.tick(600).view["behind_since"], bool(since)), (since, True), "carried from run to run, so the site can tell how long")
        del self.world.registry["server-release"]
        self.tick()
        self.assertEqual((self.status["phase"], self.status["note"], self.status["behind_since"]), ("idle", None, None))
        self.assert_on(OLD)

    def stays(self, code, minutes=70, **changes):
        self.publish(self.release(**changes))
        self.tick()
        self.tick(minutes)
        self.assertEqual(self.status.get("reason"), code, self.status)
        self.assert_on(OLD)
        self.assertFalse([line for line in self.world.commands if re.search(r"docker (stop|restart|pull)|compose .* (up|run)", line)], "live services were touched")

    def test_refusals(self):
        cases = {"basis": {"basis": NEXT}, "irreversible": {"irreversible": ["content/2.sql"]}, "host": {"host": {"docker-compose.yml": "0" * 64, "deploy/Caddyfile": "0" * 64}},
                 "clock": {"created_at": auto_update.stamp(START + 9 * 3600), "expires_at": auto_update.stamp(START + 99 * 3600)},
                 "expired": {"created_at": auto_update.stamp(START - 86400), "expires_at": auto_update.stamp(START + 60)}}
        for code, changes in cases.items():
            with self.subTest(code):
                self.setUp()
                self.stays(code, **changes)

    def test_a_record_signed_by_someone_else_is_ignored_and_not_tried_again(self):
        for change in ({"san": "https://github.com/evil/x/.github/workflows/verify.yml@refs/heads/main"}, None):
            self.setUp()
            raw = self.publish(self.release(), signed=bool(change))
            if change:
                self.world.signed[raw] = {**self.world.signed[raw], **change}
            self.ticks(2)
            self.assertEqual(self.status["phase"], "blocked")
            self.assertEqual(len(json.loads((self.world.root / ".ops/auto-update/state.json").read_text())["refused"]), 1)
            self.assertNotIn(digest_of("image " + NEW), self.world.images)
            self.tick(70)
            self.assert_on(OLD)

    def test_an_older_instruction_never_replaces_a_newer_one(self):
        self.publish(self.release(run_id=100))
        self.tick()
        self.publish(self.release(sha=NEXT, run_id=99))
        self.tick()
        self.assertEqual(self.status["candidate"]["release"], NEW[:12])
        self.publish(self.release(sha=NEXT, run_id=100))
        self.tick()
        self.assertEqual(self.status["candidate"]["release"], NEW[:12])
        self.publish(self.release(sha=NEXT, run_id=100, attempt=2))
        self.tick()
        self.assertEqual(self.status["candidate"]["release"], NEXT[:12])

    def test_pauses(self):
        pause = self.world.root / ".ops/auto-update/PAUSE"
        for name in ("server", "console", "garbled", "unreadable"):
            with self.subTest(name):
                self.setUp()
                pause = self.world.root / ".ops/auto-update/PAUSE"
                if name == "server":
                    pause.write_text("x")
                elif name == "unreadable":
                    self.world.settings["auto_update.control"] = json.dumps({"paused": True})
                    self.tick()
                    self.world.database_up = False
                else:
                    self.world.settings["auto_update.control"] = json.dumps({"paused": True}) if name == "console" else "[]"
                self.publish(self.release())
                self.tick()
                self.tick(70)
                self.assertEqual(self.status["phase"], "paused")
                self.assertNotIn(digest_of("image " + NEW), self.world.images, "paused means no download either")
                self.assert_on(OLD)

    def test_a_pause_during_the_backup_still_counts(self):
        self.publish(self.release())
        self.tick()

        def on_command(line):
            if "pg_dump" in line:
                self.world.settings["auto_update.control"] = json.dumps({"paused": True})
        self.world.on_command = on_command
        self.tick(61)
        self.assert_on(OLD)
        self.assertEqual(list(self.world.backups.iterdir()), [], "a copy made for a switch that never came is not kept")
        self.assertEqual(list((self.world.root / ".ops").glob("release-*.json*")), [], "release-one.sh would refuse this commit")
        self.assertEqual(self.world.migrations, self.world.known[OLD[:12]])

    def test_nothing_goes_in_while_revocations_cannot_be_read(self):
        self.publish(self.release())
        self.tick()
        self.world.registry["server-revoke"] = Problem("unreachable", "down")
        self.tick(61)
        self.assertEqual(self.status["reason"], "unreachable")
        self.assertIn("down", self.status["note"])
        self.assert_on(OLD)
        del self.world.registry["server-revoke"]
        self.tick()
        self.assert_on(NEW)

    def test_a_live_version_that_is_ill_is_said_so(self):
        self.world.broken[OLD[:12]] = ["health"]
        self.tick()
        self.assertIn("不健康", self.status["note"])

    def test_shadow_only_looks(self):
        auto_update.write_json(self.world.root / ".ops/auto-update/config.json", {"mode": "shadow", "hold_minutes": 60, "observe_minutes": 15})
        self.stays("shadow")

    def test_a_long_download_goes_on_looking_at_the_site(self):
        """Seen in the third review: one bad look before it stood for hours, and a site that went away during it was not told."""
        for before, after in ([], ["health"]), (["health"], []):
            with self.subTest(before=before):
                self.setUp()
                self.world.broken[OLD[:12]] = before
                self.publish(self.release())
                self.world.while_pulling = lambda after=after: self.world.broken.update({OLD[:12]: after})
                self.tick()
                self.assertEqual((self.status["phase"], bool(self.status["ill_since"]), self.status["note"]),
                                 ("waiting", bool(after), "线上这一版现在不健康" if after else None))

    def test_trouble_of_its_own_does_not_hide_the_sites(self):
        self.world.of("web")[0]["running"] = False
        with mock.patch.object(FakeUpdater, "tick", side_effect=ValueError), self.assertRaises(ValueError):
            self.tick()
        self.assertEqual((self.status["reason"], bool(self.status["ill_since"])), ("internal", True))
        self.assertIn("网站现在也不正常：web 没在运行", self.status["message"])

    def test_mixed_or_unknown_servers_are_left_alone(self):
        self.publish(self.release())
        self.tick()
        next(box for box in self.world.of("web"))["release"] = "f" * 12
        self.assertEqual(self.tick(61).view["reason"], "mixed")
        self.assertFalse([line for line in self.world.commands if "docker stop" in line])

    def test_a_manual_release_in_progress_goes_first(self):
        self.publish(self.release())
        self.tick()
        with FakeUpdater(self.world).release_lock():
            self.assertEqual(self.tick(61).view["reason"], "busy")
        self.assert_on(OLD)
        self.tick()
        self.assert_on(NEW)

    def test_checks_before_anything_is_touched(self):
        cases = {"patched": lambda world: world.broken.update(patched=True), "topology": lambda world: world.broken.update(services=["extra"]),
                 "scoring": lambda world: world.broken.update({NEW[:12]: ["scoring"]}), "disk": lambda world: None,
                 "migrations": lambda world: world.migrations.update({"content/hotfix.sql": "9" * 64})}
        for code, prepare in cases.items():
            with self.subTest(code):
                self.setUp()
                self.publish(self.release())
                self.tick()
                prepare(self.world)
                with mock.patch.object(auto_update, "DISK_FLOOR", 1 << 60) if code == "disk" else contextlib.nullcontext():
                    self.assertEqual(self.tick(61).view["reason"], code)
                self.assertFalse([line for line in self.world.commands if "docker stop" in line])
                self.assert_on(OLD)

    def test_more_migrations_than_the_record_names_are_refused(self):
        self.publish(self.release(migrations=[]))
        self.tick()
        self.assertEqual(self.tick(61).view["reason"], "migrations")
        self.assert_on(OLD)

    def test_the_mirror_may_be_down_but_the_image_must_be_the_one(self):
        self.world.broken["hosts"] = ["ghcr.nju.edu.cn"]
        self.publish(self.release())
        self.tick()
        self.assertEqual(self.status["phase"], "waiting")
        self.world.broken["hosts"].append("ghcr.io")
        self.publish(self.release(sha=NEXT, run_id=101))
        self.assertEqual(self.tick().view["reason"], "download")

    def test_a_broken_live_version_can_be_repaired(self):
        self.world.broken[OLD[:12]] = ["health"]
        self.install_new()

    def test_three_failures_before_the_switch_end_the_attempts(self):
        self.publish(self.release())
        self.tick()
        real = self.world.do_exec
        self.world.do_exec = lambda words, given, into: (1, "") if "pg_dump" in words else real(words, given, into)
        for number in range(3):
            self.assertEqual(self.tick(61).view["reason"], "command", number)
            self.tick()
            self.assertEqual(self.status["reason"], "retry" if number < 2 else "failed")
            self.assert_on(OLD)
        self.assertEqual(list(self.world.backups.iterdir()), [])


class RollBackTests(Case):
    def went_back(self, flaw, release=None):
        self.world.broken[NEW[:12]] = flaw
        self.publish(release or self.release())
        self.tick()
        self.tick(61)
        self.assert_on(OLD, flaw)
        self.assertEqual(self.status["last"]["outcome"], "rolled_back", flaw)

    def test_every_way_to_be_broken(self):
        for flaw in ("start", "health", "pages", "article", "heartbeat", "restarts", "migrate", "connections"):
            with self.subTest(flaw):
                self.setUp()
                gate = self.world.root / ".ops/release-quality-gate.json"
                gate.write_text('{"sha":"old","status":"accepted"}')
                self.went_back([flaw])
                self.assertEqual(json.loads(gate.read_text())["status"], "accepted")
                self.assertNotIn(digest_of("image " + NEW), self.world.images)
                point = next(self.world.backups.iterdir())
                self.assertFalse((point / "candidate-image.txt").exists())
                self.assertEqual(json.loads((point / "attempt-outcome.json").read_text())["outcome"], "rolled_back")
                self.assertTrue((point / "database.dump").stat().st_size, "a failed attempt's backup is the Owner's to delete")
                self.assertTrue(list((self.world.root / ".ops/auto-update/logs").glob("*.log")) or flaw in ("start", "migrate"))
                self.ticks(3)
                self.tick(70)
                self.assertEqual(self.status["reason"], "failed")
                self.assert_on(OLD)
                self.publish(self.release(sha=NEXT, run_id=101))
                self.tick()
                self.tick(61)
                self.assert_on(NEXT)

    def test_a_renamed_leftover_is_taken_away_first(self):
        self.publish(self.release())
        self.tick()

        def on_command(line):
            if " up -d" in line and "api web" in line and not self.world.of("api"):
                return
            if "scripts/migrate.ts" in line:
                self.world.containers["f" * 64] = {**self.world.of("api")[0], "name": "1234_amp-api-1", "running": False}
        self.world.on_command = on_command
        self.tick(61)
        self.assert_on(NEW)

    def test_statements_the_new_version_left_running_are_ended_first(self):
        """Seen in the rehearsal: its containers were gone, but PostgreSQL went on with their queries and had no connection left."""
        self.went_back(["connections"])
        self.assertFalse(self.world.orphans)
        start = max(index for index, line in enumerate(self.world.commands) if "scripts/apply-release-controls.ts" in line)
        after = self.world.commands[start:]
        ended = next(i for i, line in enumerate(after) if "pkill" in line)
        self.assertLess(next(i for i, line in enumerate(after) if line.startswith("docker rm -f") and "amp-update" not in line), ended)
        self.assertGreater(max(i for i, line in enumerate(after) if " up -d" in line), ended)
        self.assertRegex("postgres: amp amp 172.18.0.3(47434) SELECT", auto_update.ORPHANS)
        for title in ("postgres: amp amp [local] idle", "postgres: checkpointer ", "pkill -TERM -f ^postgres: amp amp 1("):
            self.assertNotRegex(title, auto_update.ORPHANS)

    def test_it_goes_back_without_a_database_and_ends_when_that_returns(self):
        self.publish(self.release())
        self.tick()

        def on_command(line):
            if "scripts/apply-release-controls.ts" in line:
                self.world.database_up = False
        self.world.on_command = on_command
        last = self.tick(61)
        self.assertIn("退回还没有完成", last.view["message"])
        self.assertEqual(self.world.running(), [(role, OLD[:12]) for role in ("api", "web", "worker")])
        self.assertEqual((self.world.root / ".env").read_text(), ENV)
        self.assertEqual(self.status["phase"], "error")
        rebuilt = len([line for line in self.world.commands if " up -d" in line])
        self.ticks(4)
        self.assertLessEqual(len([line for line in self.world.commands if " up -d" in line]) - rebuilt, 4, "not rebuilt over and over")
        self.world.database_up = True
        self.tick()
        self.assert_on(OLD)
        self.assertEqual(self.status["last"]["outcome"], "rolled_back")

    def test_a_database_outage_while_watching_is_not_the_new_versions_fault(self):
        self.publish(self.release())
        self.tick()
        away = []

        def on_command(line):
            if "pg_isready" in line:
                away.append(1)
                self.world.database_up = not 10 < len(away) < 30
        self.world.on_command = on_command
        self.tick(61)
        self.assert_on(NEW)

    def while_watching(self, change, look=5):
        """`change` happens once, at this look of the watch over the new version."""
        looks = []

        def on_command(line):
            if "pg_isready" in line:
                looks.append(self.world.time)
                if len(looks) == look:
                    change()
        self.world.on_command = on_command
        self.publish(self.release())
        self.tick()
        self.tick(61)
        return looks[look - 1]

    def test_a_return_that_began_is_never_forgotten(self):
        """Seen in the last three reviews: a full disk had no room for the word, so the record still said "observe". Half a site was watched
        again or handed over, or a person's order was lost and the new version stayed."""
        def ill(*hanging):
            def change():
                self.world.broken[NEW[:12]] = ["health"]
                self.world.fill()
                self.world.stuck.add("web")
                self.world.hanging.update(hanging)
            self.setUp()
            self.while_watching(change)
            self.assertIsNone(self.world.web())

        def ordered():
            InterruptTests.stop_while_watching(self)
            self.world.fill(by=NEW[:12])
            self.world.stuck.add("worker")
            with self.assertRaisesRegex(Problem, "先不动正在应答的网站"):
                FakeUpdater(self.world).rollback()
            self.assertEqual(self.world.web(), NEW[:12])
        for begin, *hanging in ((ill,), (ill, "worker"), (ordered,)):
            for follow in ("tick", "handover"):
                with self.subTest(begin=begin.__name__, follow=follow, hanging=hanging):
                    begin(*hanging)
                    self.world.stuck.clear()
                    self.world.full, said = None, set()
                    self.world.on_command = lambda _: said.add(self.world.settings["auto_update.status"]["message"])
                    with self.assertRaisesRegex(Problem, "接手前没能把") if hanging and follow == "handover" else contextlib.nullcontext():
                        self.tick() if follow == "tick" else FakeUpdater(self.world).handover()
                    self.assertEqual(self.world.web(), OLD[:12], "readers do not wait for a worker that answers nothing")
                    self.world.hanging.clear()
                    if hanging:
                        self.tick()
                    self.assert_on(OLD)
                    self.assertFalse([message for message in said if "再盯" in message])

    def test_a_version_that_takes_the_database_down_goes_back(self):
        """Seen in the review: a database that is away proved nothing, so the version that kept it away was never taken back."""
        since = self.while_watching(lambda: self.world.broken.update({NEW[:12]: ["database"]}))
        self.assertTrue(self.world.answers(), "it comes back as soon as that version is gone")
        self.assert_on(OLD)
        self.assertIn("数据库", self.status["last"]["reason"])
        self.assertLess(self.world.time - since, 12 * 60)

    def test_nothing_unsigned_drives_a_healthy_version_out(self):
        """Seen in the review: whoever could write behind a tag could end the watch over a good version with a few odd bytes."""
        for odd in (RecursionError(), auto_update.http.client.IncompleteRead(b""), OSError("down"), (b"[" * 60000, b"{}"), (b"", b"")):
            with self.subTest(repr(odd)[:40]):
                self.setUp()
                self.while_watching(lambda odd=odd: self.world.registry.update({"server-revoke": odd}), 1)
                self.assert_on(NEW)
                self.assertEqual(self.status["last"]["outcome"], "installed")
                self.tick(61)
                self.assertTrue(self.status["note"], "but it is said")

    def test_readers_get_the_old_version_back_although_its_worker_hangs(self):
        """Seen in the review: one container Docker could not end, and the site was not brought back either."""
        self.world.broken[NEW[:12]] = ["heartbeat"]
        self.while_watching(lambda: self.world.stuck.add("worker"), 2)
        self.assertEqual([box for box in self.world.running() if box[0] != "worker"], [("api", OLD[:12]), ("web", OLD[:12])])
        self.assertEqual((self.status["phase"], self.status["ill_since"]), ("error", None))
        served = [box for role in ("api", "web") for box in self.world.of(role)]
        self.ticks(3)
        self.assertEqual([box for role in ("api", "web") for box in self.world.of(role)], served, "readers are not bothered again")
        self.world.stuck.clear()
        self.tick()
        self.assert_on(OLD)
        self.assertEqual(self.status["last"]["outcome"], "rolled_back")

    def test_what_was_wrong_with_the_version_before_is_not_said_of_its_repair(self):
        self.world.broken[OLD[:12]] = ["health"]
        self.publish(self.revoke(sha=OLD))
        seen = []
        self.while_watching(lambda: seen.append([self.status[name] for name in ("phase", "ill_since", "recalled", "note")]))
        self.assertEqual(seen, [["observing", None, False, None]])
        self.assert_on(NEW)

    def test_a_site_without_its_pages_is_not_called_well(self):
        """Its API answers, so a return that had not brought the pages back called the site well."""
        self.while_watching(lambda: self.world.broken.update({NEW[:12]: ["health"], OLD[:12]: ["web"]}))
        self.assertEqual((self.status["phase"], bool(self.status["ill_since"])), ("error", True))
        self.world.broken.clear()
        self.tick()
        self.assert_on(OLD)
        self.assertEqual((self.status["phase"], self.status["ill_since"]), ("idle", None))

    def test_pages_that_hang_do_not_keep_the_site_away_for_long(self):
        for hung_from_the_start in (True, False):
            with self.subTest(hung_from_the_start):
                self.setUp()
                self.world.broken[NEW[:12]] = ["hangs"] if hung_from_the_start else []
                switched = []
                self.world.on_command = lambda line: switched.append(self.world.time) if " up -d" in line else None
                since = self.while_watching(lambda: self.world.broken.update({NEW[:12]: ["hangs"]})) if not hung_from_the_start else None
                if hung_from_the_start:
                    self.publish(self.release())
                    self.tick()
                    self.tick(61)
                self.assert_on(OLD)
                self.assertLess(self.world.time - (since or switched[0]), 5 * 60)

    def test_a_database_change_that_locks_readers_out_is_broken_off(self):
        """Seen in the review: it was given its full fifteen minutes, with every page of the old version waiting for a lock."""
        def locked(meanwhile):
            self.world.broken[OLD[:12]] = ["hangs"]
            try:
                for _ in range(90):
                    self.world.time += 10
                    meanwhile()
            finally:
                self.world.broken[OLD[:12]] = []
        self.world.while_migrating = locked
        self.publish(self.release())
        self.tick()
        self.tick(61)
        self.assert_on(OLD)
        self.assertIn("锁住", self.status["last"]["reason"])

        def slow(meanwhile):
            for number in range(80):
                self.world.broken[OLD[:12]] = ["hangs"] if number % 5 == 4 else []
                self.world.time += 10
                meanwhile()
            self.world.broken[OLD[:12]] = []
        self.setUp()
        self.world.while_migrating = slow
        self.install_new()

        def ill(meanwhile):
            locked(meanwhile)
            self.world.broken[OLD[:12]] = ["health"]
        self.setUp()  # One that did not answer well before proves nothing against the version that may repair it.
        self.world.broken[OLD[:12]], self.world.while_migrating = ["health"], ill
        self.install_new()

    def test_a_container_that_hangs_keeps_no_reader_waiting(self):
        """Seen in the third review: going back began with the migration's own container, and gave up when Docker hung on it."""
        def migrating(_):
            self.world.containers["d" * 64] = {**self.world.of("api")[0], "service": "setup", "oneoff": "True", "name": "amp-update-setup"}
            self.world.hanging.add("setup")
            raise Problem("timeout", "docker compose run hangs")
        self.world.while_migrating = migrating
        self.publish(self.release())
        self.tick()
        began = self.world.time + 61 * 60
        self.tick(61)
        self.assertEqual(self.world.running(), [(role, OLD[:12]) for role in ("api", "web", "worker")])
        self.assertEqual((self.status["last"]["outcome"], (self.world.root / ".env").read_text()), ("rolled_back", ENV))
        self.assertLess(self.world.time - began, 15 * 60)

        self.setUp()  # Even looking at it hangs.
        self.while_watching(lambda: (self.world.broken.update({NEW[:12]: ["health"]}), self.world.hanging.add("worker")), 2)
        self.assertEqual([box for box in self.world.running() if box[0] != "worker"], [("api", OLD[:12]), ("web", OLD[:12])])
        self.assertEqual((self.status["phase"], self.status["ill_since"]), ("error", None))
        self.world.hanging.clear()
        self.tick()
        self.assert_on(OLD)

    def test_a_worker_that_starts_slowly_is_waited_for(self):
        """Readers miss nothing meanwhile. One that never gives a sign is among the ways to be broken above."""
        self.world.first_beat = 8 * 60
        self.install_new()
        self.setUp()
        self.world.first_beat = 8 * 60
        since = self.while_watching(lambda: self.world.broken.update({NEW[:12]: ["pages"]}), 6)
        self.assert_on(OLD)
        self.assertLess(self.world.time - since, 5 * 60, "a page that fails meanwhile is not waited for")

    def test_it_goes_back_although_the_records_cannot_be_read_or_written(self):
        state = self.world.root / ".ops/auto-update/state.json"
        self.world.broken[NEW[:12]] = ["heartbeat"]
        self.while_watching(lambda: (state.write_text("{"), state.with_name("history.jsonl").write_bytes(b"\xff\n")), 2)
        self.assert_on(OLD)
        self.assertEqual(self.tick().last_line()["outcome"], "rolled_back")
        InterruptTests.stop_while_watching(self)
        state = self.world.root / ".ops/auto-update/state.json"
        state.write_text("{")
        self.world.boot = "boot-2"
        self.tick()
        self.assert_on(OLD)
        self.assertEqual((state.read_text(), self.tick().view["reason"]), ("{", "state"), "what a person has to look at stays as it is")

    def test_a_disk_that_stays_full_is_said_so(self):
        self.install_new()
        real = auto_update.write_json

        def write_json(path, value):
            if path.name == "state.json" and path.parent.name == "auto-update":
                raise OSError(28, "No space left on device")
            real(path, value)
        with mock.patch.object(auto_update, "write_json", write_json), self.assertRaisesRegex(Problem, "硬盘写不进去"):
            FakeUpdater(self.world).rollback()
        self.assertEqual(self.world.running(), [(role, OLD[:12]) for role in auto_update.ROLES])
        self.tick()
        self.assert_on(OLD)
        self.tick(61)
        self.assert_on(OLD)

    def test_a_version_that_never_settles_goes_back(self):
        self.publish(self.release())
        self.tick()
        looks = []

        def on_command(line):
            if "pg_isready" in line:
                looks.append(1)
                self.world.broken[NEW[:12]] = ["heartbeat"] if len(looks) % 10 > 7 else []
        self.world.on_command = on_command
        started = self.world.time
        self.tick(61)
        self.assert_on(OLD)
        self.assertLess(self.world.time - started, 61 * 60 + 50 * 60)

    def test_an_old_version_that_was_broken_before_only_has_to_run(self):
        self.world.broken[OLD[:12]] = ["health"]
        self.went_back(["health"])
        self.assertEqual((self.status["phase"], bool(self.status["ill_since"])), ("error", True), "a return to an ill version is no recovery")
        self.publish(self.release(sha=NEXT, run_id=101))
        self.tick()
        self.tick(61)
        self.assert_on(NEXT)

    def test_a_moved_tag_does_not_bring_back_the_wrong_image(self):
        self.publish(self.release())
        self.tick()

        def on_command(line):
            if "scripts/migrate.ts" in line:
                stranger = self.world.add_image("d" * 40)
                self.world.do_tag([stranger, "amp-release:" + OLD[:12]])
        self.world.on_command = on_command
        self.world.broken[NEW[:12]] = ["health"]
        self.tick(61)
        self.assert_on(OLD)
        self.assertEqual({box["image"] for role in ("api", "web", "worker") for box in self.world.of(role)}, {digest_of("image " + OLD)})

    def test_a_version_that_fills_the_disk_goes_back_too(self):
        """Seen in the review: going back began by writing, so a full disk kept the version that had filled it."""
        def on_command(line):
            if "scripts/migrate.ts" in line:
                self.world.fill(by=NEW[:12])

        def do_logs(*_):
            raise Problem("timeout", "docker logs hangs")
        for when, flaws, said in ((None, [], "api、web 没有按预期启动（服务器硬盘快满了"), ("web", ["health"], "健康检查没有通过（服务器硬盘快满了"),
                                  ("web", [], "worker 没有按预期启动（服务器硬盘快满了"), ("worker", [], "：服务器硬盘满了")):
            with self.subTest(said):
                self.setUp()
                self.world.do_logs, self.world.fills = do_logs, (NEW[:12], when)
                self.world.on_command = None if when else on_command
                self.went_back(flaws)
                self.assertFalse((self.world.root / ".ops/auto-update/reserve").exists())
                self.assertIn(said, self.status["message"])

    def test_a_power_cut_while_a_full_disk_is_taken_back(self):
        """Seen in the third review: with no room for the record, nothing told the next run that the site was half rebuilt."""
        def filled():
            self.setUp()
            self.install_new()
            self.world.fill(by=NEW[:12])
            return len(self.world.commands)
        start = filled()
        FakeUpdater(self.world).rollback()
        self.assert_on(OLD)
        for number in range(len(self.world.commands) - start):
            for when in ("before", "after"):
                with self.subTest(number=number, when=when):
                    start = filled()
                    self.world.kill = (start + number, when)
                    with self.assertRaises(Killed):
                        FakeUpdater(self.world).rollback()
                    self.world.kill = None
                    for _ in range(3):
                        with contextlib.suppress(OSError):  # A run that finds nothing to undo says that it cannot write.
                            self.tick()
                    self.assert_on(OLD if env_value((self.world.root / ".env").read_text(), "AMP_RELEASE") == OLD[:12] else NEW)

    def stays_after_a_failed_one(self):
        """Going back gives the reserve away, and here it is the version that stays."""
        self.setUp()
        self.install_new()
        self.world.broken[NEXT[:12]] = ["health"]
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()
        self.tick(61)
        self.assert_on(NEW)
        self.assertEqual(self.world.reserve(), 0)

    def test_a_version_that_stays_has_its_way_back_on_a_full_disk_too(self):
        """Seen in the fourth review: the reserve was only made for the next installation, and without it readers were left with nothing."""
        for way in ("rollback", "revoke"):
            with self.subTest(way):
                self.stays_after_a_failed_one()
                self.tick()
                self.world.fill(by=NEW[:12])
                if way == "revoke":
                    self.publish(self.revoke())
                    self.tick()
                else:
                    FakeUpdater(self.world).rollback(NEW[:12])
                self.assert_on(OLD)

    def test_without_room_to_go_back_the_site_is_left_alone(self):
        for way in ("rollback", "revoke"):
            with self.subTest(way):
                self.stays_after_a_failed_one()
                self.world.fill()
                boxes = set(self.world.containers)
                if way == "revoke":
                    self.publish(self.revoke())
                    with self.assertRaises(OSError):
                        self.tick()
                    row = self.world.settings["auto_update.status"]
                    self.assertEqual((row["phase"], row["recalled"]), ("error", True))
                    self.assertRegex(row["message"] + row["note"], "硬盘满了.*已经被作废，但硬盘快满了.*没有动网站")
                else:
                    with self.assertRaisesRegex(Problem, "没有动网站；先腾出空间"):
                        FakeUpdater(self.world).rollback(NEW[:12])
                self.assert_on(NEW)
                self.assertEqual(set(self.world.containers), boxes)
                self.world.full = None
                if way == "rollback":
                    FakeUpdater(self.world).rollback(NEW[:12])
                self.tick()
                self.assert_on(OLD)

    def test_what_fills_the_disk_again_after_the_return(self):
        self.install_new()
        self.world.fill()

        def after(*args, real=FakeUpdater.after_roll_back):
            self.world.fill()
            real(*args)
        with mock.patch.object(FakeUpdater, "after_roll_back", after), self.assertRaisesRegex(Problem, "网站已经退回"):
            FakeUpdater(self.world).rollback()
        self.assertEqual(self.world.running(), [(role, OLD[:12]) for role in auto_update.ROLES])
        # Also seen there: only the record is missing now, and one slow answer was enough to take the site away with no room to start it again.
        boxes, slow, real = set(self.world.containers), [False], FakeUpdater.health
        with mock.patch.object(FakeUpdater, "health", lambda *args: slow.pop() if slow else real(*args)):
            self.tick()
        self.assertEqual((set(self.world.containers), slow), (boxes, []))
        self.world.full = None
        self.tick()
        self.assert_on(OLD)

    def test_what_fills_the_disk_again_during_the_return(self):
        """Seen on a disk that was really full: the room was given back before the old connections were ended, and gone when it was needed."""
        for step, message in (("pkill", None), ("up -d", "没有按预期启动（服务器硬盘快满了，先腾出空间）")):
            with self.subTest(step):
                self.setUp()
                self.install_new()
                self.world.fill()
                self.world.on_command = lambda line, step=step: self.world.fill() if step in line else None
                if message:  # Nothing helps against that but room, and people are told so.
                    with self.assertRaisesRegex(Problem, message):
                        FakeUpdater(self.world).rollback()
                    self.tick()
                    self.assertIn("退回还没有完成：服务器硬盘满了", self.world.settings["auto_update.status"]["message"])
                    self.world.on_command = self.world.full = None
                    self.tick()
                else:
                    FakeUpdater(self.world).rollback()
                self.assert_on(OLD)

    def test_a_return_is_on_record_without_any_room(self):
        """Seen in the last review: a container that would not go ended the return before room was given back, and no later run knew of it."""
        self.install_new()
        self.world.fill()
        self.world.stuck.add("web")
        with mock.patch.object(self.world, "take", side_effect=OSError(28, "No space left on device")), self.assertRaisesRegex(Problem, "有容器删不掉"):
            FakeUpdater(self.world).rollback()
        self.world.stuck.clear()
        self.tick()
        self.assert_on(OLD)

        def link(*names, real=os.link):
            real(*names)
            raise Killed()
        self.setUp()
        self.install_new()
        with mock.patch.object(auto_update.os, "link", link), self.assertRaises(Killed):
            FakeUpdater(self.world).rollback()
        self.tick()
        self.assert_on(OLD)

    def test_a_worker_that_fills_the_disk_goes_before_there_is_room(self):
        """Seen in the last review: the site that was back could not be rebuilt for want of room, and so what took the room was left running."""
        self.install_new()
        self.world.broken[NEW[:12]] = ["health"]
        self.world.fill()
        self.world.stuck.add("worker")
        with self.assertRaisesRegex(Problem, "有容器删不掉"):
            FakeUpdater(self.world).rollback()
        self.world.stuck.clear()
        self.world.full = 0

        def do_rm(*given, real=self.world.do_rm):
            answer = real(*given)
            if ("worker", NEW[:12]) not in self.world.running():
                self.world.full = None
            return answer
        self.world.do_rm, health = do_rm, FakeUpdater.health
        with mock.patch.object(FakeUpdater, "health", lambda *given: self.world.full is None and health(*given)):
            self.tick()
        self.assert_on(OLD)

    def test_a_site_that_answers_stays_while_what_fills_the_disk_cannot_be_stopped(self):
        self.install_new()
        self.world.fill(by=NEW[:12])
        self.world.hanging.add("worker")
        with self.assertRaisesRegex(Problem, "先不动正在应答的网站"):
            FakeUpdater(self.world).rollback()
        self.assertEqual(self.world.web(), NEW[:12])
        self.world.full = None
        self.tick()
        self.assertEqual(self.world.web(), OLD[:12], "with room it goes on, whatever the worker does")
        self.world.hanging.clear()
        self.tick()
        self.assert_on(OLD)

    def test_old_connections_are_ended_on_a_full_disk_too(self):
        """Seen in the last review: Docker writes a small file for every `exec`."""
        self.install_new()
        self.world.broken[NEW[:12]] = ["connections"]
        self.world.fill(by=NEW[:12])

        def do_exec(*given, real=self.world.do_exec):
            return real(*given) if self.world.spare() >= 4096 else (126, "")
        self.world.do_exec = do_exec
        FakeUpdater(self.world).rollback()
        self.assert_on(OLD)

    def test_a_full_disk_is_said_so_before_there_was_any_release(self):
        """Seen in the fourth review: the run passed for a good one, and how long the site had been ill began anew each time."""
        self.tick()
        self.world.fill()
        self.world.broken[OLD[:12]] = ["health"]
        with self.assertRaises(OSError):
            self.tick()
        row = self.world.settings["auto_update.status"]
        self.assertEqual((row["phase"], row["reason"]), ("error", "internal"))
        self.assertRegex(row["message"], "硬盘满了.*网站现在也不正常")

    def test_an_installation_cut_short_at_its_last_records_is_watched_once_more(self):
        """By then it may have fallen ill, and nothing else would ever take it back."""
        def cut(line):
            if full and "df -B1" in line:
                self.world.fill()
            elif "register-release-notes.ts" in line and NEW in line:
                raise Killed()
        for full, fault in ((False, None), (False, "health"), (False, "pages"), (True, "health")):
            with self.subTest(full=full, fault=fault):
                self.setUp()
                self.publish(self.release())
                self.tick()
                self.world.on_command = cut
                with self.assertRaises(OSError if full else Killed):
                    self.tick(61)
                self.world.on_command = None
                self.world.broken[NEW[:12]] = [fault] if fault else []
                self.tick()
                self.assert_on(OLD if fault else NEW)
                self.assertEqual((self.status["last"]["outcome"], self.status["ill_since"]), ("rolled_back" if fault else "installed", None))
                self.assertEqual((self.world.root / ".ops/auto-update/installed.json").exists(), not fault)

    def test_what_runs_stays_when_the_version_before_cannot_start(self):
        """Its image belongs to no container any more, so somebody who makes room by hand takes it along."""
        old, kept = digest_of("image " + OLD), {}

        def clean(line):
            if "pg_isready" in line and old in self.world.images:
                kept[old] = self.world.images.pop(old)
                self.world.broken[NEW[:12]] = ["health"]
        self.publish(self.release())
        self.tick()
        self.world.on_command = lambda line: self.world.web() == NEW[:12] and clean(line)
        self.tick(61)
        self.world.on_command = None
        self.assertEqual((self.world.web(), self.status["phase"]), (NEW[:12], "error"))
        self.assertIn("先不动还在跑的网站", self.status["message"])
        self.world.images.update(kept)
        self.tick()
        self.assert_on(OLD)

    def test_a_lost_answer_about_the_image_keeps_no_site_away(self):
        """Nothing runs that could be taken away, so there is nothing to ask first."""
        real = FakeUpdater.image_id

        def image_id(updater, reference):
            if reference == digest_of("image " + OLD) and self.world.web() is None:
                raise Problem("timeout", "docker does not answer")
            return real(updater, reference)
        self.world.broken[NEW[:12]] = ["web"]
        self.publish(self.release())
        self.tick()
        with mock.patch.object(FakeUpdater, "image_id", image_id):
            self.tick(61)
        self.assert_on(OLD)

    def test_an_old_version_that_fell_ill_meanwhile_can_still_be_repaired(self):
        self.world.broken[NEW[:12]] = ["health"]
        self.publish(self.release())
        self.tick()
        self.world.on_command = lambda line: self.world.broken.update({OLD[:12]: ["health"]}) if "scripts/migrate.ts" in line else None
        self.tick(61)
        self.assertEqual(self.status["phase"], "error")
        self.ticks(4)
        self.assert_on(OLD)
        self.assertEqual(self.status["last"]["outcome"], "rolled_back")
        self.assertIn("不健康", self.status["note"])
        self.publish(self.release(sha=NEXT, run_id=101))
        self.tick()
        self.tick(61)
        self.assert_on(NEXT)

    def test_a_failed_version_leaves_the_way_back_from_the_one_before(self):
        self.install_new()
        self.world.broken[NEXT[:12]] = ["health"]
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()
        self.tick(61)
        self.assert_on(NEW)
        self.publish(self.revoke())
        self.tick()
        self.assert_on(OLD)

    def test_an_image_another_recovery_point_needs_stays(self):
        self.install_new()
        point = self.world.backups / "release-manual-1"
        point.mkdir()
        (point / "previous-image.txt").write_text(digest_of("image " + NEW) + "\n")
        FakeUpdater(self.world).rollback()
        self.assert_on(OLD)
        self.assertIn(digest_of("image " + NEW), self.world.images)


class InterruptTests(Case):
    def moments(self, flaw=()):
        """Command numbers of one whole update: every one that changes something, and each kind of look twice per phase."""
        self.prepare(flaw)
        attempt, seen, found = self.world.root / ".ops/auto-update/attempt.json", {}, []
        start = len(self.world.commands)

        def on_command(line):
            changes = bool(re.search(r"docker (stop|rm|restart|tag|pull|image rm|run)|compose .* (up|run)|pg_dump|psql", line))
            kind = (json.loads(attempt.read_text())["phase"] if attempt.exists() else None, re.sub(r"[0-9a-f]{64}|value=.*", "", line))
            seen[kind] = seen.get(kind, 0) + 1
            if seen[kind] <= 2:
                found.append((len(self.world.commands) - 1 - start, changes))
        self.world.on_command = on_command
        self.tick(61)
        return found

    def prepare(self, flaw=()):
        self.setUp()
        auto_update.write_json(self.world.root / ".ops/auto-update/config.json", {"mode": "on", "hold_minutes": 60, "observe_minutes": 5})
        self.world.broken[NEW[:12]] = list(flaw)
        self.publish(self.release())
        self.tick()

    def test_killed_at_any_command_it_ends_all_old_or_all_new(self):
        for flaw in ((), ("health",)):
            for number, changes in self.moments(flaw):
                for when in ("before", "after") if changes else ("before",):
                    with self.subTest(number=number, when=when, flaw=flaw):
                        self.prepare(flaw)
                        self.world.kill = (number + len(self.world.commands), when)
                        with self.assertRaises(Killed):
                            self.tick(61)
                        self.world.kill = None
                        self.ticks(3)
                        on = env_value((self.world.root / ".env").read_text(), "AMP_RELEASE")
                        self.assert_on(NEW if on == NEW[:12] and not flaw else OLD, self.world.commands[-1])

    def test_a_reboot_while_watching_goes_back(self):
        self.stop_while_watching()
        self.assertEqual(self.world.running()[0][1], NEW[:12], "a stop while watching changes nothing")
        self.world.boot = "boot-2"
        self.tick()
        self.assert_on(OLD)

    def test_watching_may_be_resumed_once(self):
        self.stop_while_watching()
        self.tick()
        self.assert_on(NEW)
        self.stop_while_watching()
        self.stop_while_watching(resume=True)
        self.tick()
        self.assert_on(OLD)

    def stop_while_watching(self, resume=False):
        if not resume:
            self.setUp()
            self.publish(self.release())
            self.tick()
        looks = []

        def on_command(line):
            if "pg_isready" in line:
                looks.append(1)
                if len(looks) == 5:
                    self.world.stop_at = len(self.world.commands) - 1
        self.world.on_command = on_command
        self.tick(61 if not resume else 5)
        self.world.on_command = self.world.stop_at = None
        self.assertEqual(json.loads((self.world.root / ".ops/auto-update/attempt.json").read_text())["phase"], "observe")

    def test_systemctl_stop_ends_at_a_safe_point(self):
        """Before the switch the worker starts again; in the middle of it the old version comes back first."""
        for number, _ in self.moments():
            self.prepare()
            self.world.stop_at = number + len(self.world.commands)
            with self.subTest(number=number):
                self.tick(61)
                self.world.stop_at = None
                attempt = self.world.root / ".ops/auto-update/attempt.json"
                if attempt.exists():
                    self.assertEqual(json.loads(attempt.read_text())["phase"], "observe")
                else:
                    self.assert_on(NEW if self.world.running()[0][1] == NEW[:12] else OLD)
                self.assertEqual(len(self.world.running()), 3)

    def test_going_back_waits_for_a_manual_operation_to_end(self):
        self.stop_while_watching()
        self.world.boot = "boot-2"
        holder, naps = FakeUpdater(self.world).release_lock(), []
        holder.__enter__()

        def sleep(updater, seconds, real=FakeUpdater.sleep):
            naps.append(seconds)
            if len(naps) == 5:
                holder.__exit__(None, None, None)
            real(updater, seconds)
        with mock.patch.object(FakeUpdater, "sleep", sleep):
            self.tick()
        self.assert_on(OLD)

    def test_someone_who_took_over_is_not_disturbed(self):
        self.stop_while_watching()
        env = self.world.root / ".env"
        self.world.add_image(NEXT)
        env.write_text(env.read_text().replace(NEW[:12], NEXT[:12]))
        before = len(self.world.commands)
        self.tick()
        self.assertFalse([line for line in self.world.commands[before:] if re.search(r"docker (stop|rm|restart)|compose", line)])
        self.assertFalse((self.world.root / ".ops/auto-update/attempt.json").exists())


class RevokeTests(Case):
    def test_a_waiting_version_is_dropped(self):
        self.publish(self.release())
        self.tick()
        self.publish(self.revoke(run_id=99))
        self.tick()
        self.assertEqual(self.status["phase"], "waiting", "a revocation signed before the release says nothing about it")
        self.publish(self.revoke())
        self.tick(61)
        self.assertEqual(self.status["reason"], "revoked")
        self.assert_on(OLD)
        self.publish(self.release(run_id=300))
        self.tick()
        self.tick(61)
        self.assert_on(NEW)

    def test_an_installed_version_goes_back_within_a_day(self):
        self.install_new()
        self.publish(self.revoke())
        self.tick()
        self.assert_on(OLD)
        self.assertEqual(self.status["last"]["outcome"], "rolled_back")
        self.ticks(3)
        self.assert_on(OLD)

    def test_no_weapon_against_an_older_or_manual_version(self):
        self.install_new()
        self.world.time += 25 * 3600
        self.publish(self.revoke())
        self.tick()
        self.assert_on(NEW)
        self.assertTrue(self.status["recalled"], "it stays, and is spoken of")
        self.assertIn("自动退不了", self.status["note"])
        self.publish(self.revoke(sha=OLD, run_id=201))
        self.tick()
        self.assert_on(NEW)

    def test_a_persons_pause_comes_first(self):
        """Seen in the review: a signed revocation changed a site whose keeper had said stop."""
        for where in ("server", "console"):
            with self.subTest(where):
                self.setUp()
                self.install_new()
                if where == "server":
                    FakeUpdater(self.world).pause("维护")
                else:
                    self.world.settings["auto_update.control"] = json.dumps({"paused": True})
                self.publish(self.revoke())
                self.ticks(2)
                self.assert_on(NEW)
                self.assertEqual((self.status["recalled"], "暂停" in self.status["note"]), (True, True))
                self.world.settings.pop("auto_update.control", None)
                FakeUpdater(self.world).resume()
                self.world.stuck.add("web")
                self.tick()
                with self.assertRaisesRegex(Problem, "有容器删不掉"):
                    FakeUpdater(self.world).rollback()
                self.tick()
                self.assertEqual((self.status["phase"], self.status["recalled"]), ("error", True), "as long as readers still get it")
                self.world.stuck.clear()
                self.tick()
                self.assert_on(OLD)
                self.assertFalse(self.status.get("recalled"))

    def test_a_pause_set_in_the_middle_comes_first_too(self):
        """Seen in the third review: nobody asked again while a version was watched, or once the lock had been waited for."""
        RollBackTests.while_watching(self, lambda: (FakeUpdater(self.world).pause(), self.publish(self.revoke())))
        self.assert_on(NEW)
        self.setUp()
        self.install_new()
        self.publish(self.revoke())
        holder, naps = FakeUpdater(self.world).release_lock(), []
        holder.__enter__()

        def sleep(updater, seconds, real=FakeUpdater.sleep):
            naps.append(seconds)
            if len(naps) == 5:
                FakeUpdater(self.world).pause()
                holder.__exit__(None, None, None)
            real(updater, seconds)
        with mock.patch.object(FakeUpdater, "sleep", sleep):
            self.tick()
        self.assert_on(NEW)
        self.assertEqual((self.status["recalled"], "暂停" in self.status["note"]), (True, True), "it stays, and is spoken of at once")

    def test_a_full_disk_stops_neither_a_pause_nor_a_revocation(self):
        """Seen in the third review: the run ended where it could not write, before the version that had filled the disk was taken back."""
        self.install_new()
        self.world.fill(by=NEW[:12])
        FakeUpdater(self.world).pause()
        self.assertTrue((self.world.root / ".ops/auto-update/PAUSE").exists())
        FakeUpdater(self.world).resume()
        self.publish(self.revoke())
        self.tick()
        self.assert_on(OLD)

    def test_a_pause_stops_a_download(self):
        self.publish(self.release())
        self.world.while_pulling = FakeUpdater(self.world).pause
        self.tick()
        self.assertEqual((self.status["phase"], self.status["reason"]), ("paused", "paused"))
        self.assertNotIn(digest_of("image " + NEW), self.world.images)

    def test_nothing_goes_on_top_of_a_version_that_was_taken_back(self):
        """Seen in the review: the next version, built on it, went in first, and the revocation had nothing left to act on."""
        self.install_new()
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()
        self.assertEqual(self.status["phase"], "waiting")
        real = FakeUpdater.revoke_live
        with mock.patch.object(FakeUpdater, "revoke_live", lambda updater, state, live: self.publish(self.revoke()) and False):
            self.tick(56)  # Signed at the very moment the version on top of it was about to go in.
            self.tick()
        self.assert_on(NEW)
        self.assertEqual(self.status["reason"], "recalled")
        self.assertIs(FakeUpdater.revoke_live, real)
        self.tick()
        self.assert_on(OLD)

    def test_an_older_revocation_that_arrives_late_still_counts(self):
        self.install_new()
        self.publish(self.revoke(sha=NEXT, run_id=205))
        self.tick()
        self.publish(self.revoke(run_id=204))
        self.tick()
        self.assert_on(OLD)

    def test_an_expired_revocation_does_not_go_back(self):
        self.install_new()
        self.publish(self.revoke(created_at=auto_update.stamp(START), expires_at=auto_update.stamp(START + 60)))
        self.tick()
        self.assert_on(NEW)

    def test_while_watching(self):
        self.publish(self.release())
        self.tick()

        def on_command(line):
            if "pg_isready" in line:
                self.publish(self.revoke())
        self.world.on_command = on_command
        self.tick(61)
        self.assert_on(OLD)

    def test_one_for_the_version_before_is_answered(self):
        self.install_new()
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()
        self.tick(61)
        self.publish(self.revoke())
        self.tick()
        self.assert_on(NEXT)
        self.assertEqual((self.status["recalled"], "的前一版，网站没有动" in self.status["note"]), (False, True))
        self.tick(25 * 60)
        self.assertIsNone(self.status["note"])

    def test_during_a_long_download(self):
        """Seen in the review: a download of three hours kept a revocation waiting for three hours."""
        self.install_new()
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.world.while_pulling = lambda: self.publish(self.revoke())
        self.tick()
        self.assert_on(OLD)
        self.setUp()
        self.publish(self.release())
        self.world.while_pulling = lambda: self.publish(self.revoke())
        self.tick()
        self.assertEqual(self.status["reason"], "revoked")
        self.assertNotIn(digest_of("image " + NEW), self.world.images)
        self.setUp()
        self.publish(self.release())
        self.world.while_pulling = lambda: self.publish(self.release(sha=NEXT, run_id=101))
        self.tick()
        self.assertEqual(self.status["reason"], "superseded")
        self.world.while_pulling = None
        self.tick()
        self.tick(61)
        self.assert_on(NEXT)

    def test_a_later_revocation_does_not_lift_the_one_before(self):
        self.publish(self.release())
        self.tick()
        self.publish(self.revoke(run_id=200))
        self.tick()
        self.publish(self.revoke(sha=NEXT, run_id=201))
        self.tick(61)
        self.assertEqual(self.status["reason"], "revoked")
        self.assert_on(OLD)

    def test_one_the_server_never_saw_comes_with_the_next(self):
        self.install_new()
        first = self.revoke(run_id=200)
        self.publish(self.revoke(sha=NEXT, run_id=201, earlier=[{key: first[key] for key in ("sha", "run_id", "expires_at")}]))
        self.tick()
        self.assert_on(OLD)


class RecoveryPointTests(Case):
    def test_the_retention_timer_accepts_what_was_written(self):
        retention = runpy.run_path(str(HERE / "release-retention.py"))
        for flaws in ([], ["health"]):  # An ill predecessor is replaced too, and must not stop every later clean-up.
            with self.subTest(flaws):
                self.setUp()
                self.world.broken[OLD[:12]] = flaws
                self.install_new()
                point = next(self.world.backups.iterdir())
                with mock.patch.dict(retention["completed_recovery"].__globals__, {"docker": lambda *args: args[-1]}):
                    found = retention["completed_recovery"](point)
                    self.assertEqual(found["resolved_previous_image"], digest_of("image " + OLD))
                    (point / "health.json").write_text('{"ok": false}')
                    with self.assertRaisesRegex(ValueError, "not successfully observed"):
                        retention["completed_recovery"](point)


class CommandTests(Case):
    moments, prepare = InterruptTests.moments, InterruptTests.prepare

    def updater(self):
        return FakeUpdater(self.world)

    def test_rollback_has_no_time_limit(self):
        self.install_new()
        self.world.time += 9 * 86400
        self.updater().rollback()
        self.assert_on(OLD)
        self.ticks(2)
        self.assert_on(OLD)
        with self.assertRaises(Problem):
            self.updater().rollback(OLD[:12])

    def test_confirm_lets_one_irreversible_version_through(self):
        self.publish(self.release(irreversible=["content/2.sql", "pg-boss 12.34.0 > 13.0.0-beta.1"]))
        self.tick()
        self.assertEqual(self.status["reason"], "irreversible")
        with self.assertRaises(Problem):
            self.updater().confirm(NEXT[:12])
        self.updater().confirm(NEW[:12])
        self.tick(61)
        self.assert_on(NEW)

    def test_pause_and_resume(self):
        self.updater().pause("维护")
        self.publish(self.release())
        self.tick(5)
        self.assertEqual(self.status["phase"], "paused")
        self.updater().resume()
        self.tick(61)
        self.assert_on(NEW)

    def test_rollback_goes_one_version_back_and_never_two(self):
        """Seen in the review: stopping an installation already led back, and then the version before that was taken as well."""
        self.install_new()
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()

        def stop_in_the_middle(line):
            if "scripts/migrate.ts" in line:
                self.world.stop_at = len(self.world.commands) - 1
        self.world.on_command = stop_in_the_middle
        self.tick(61)
        self.world.on_command = self.world.stop_at = None
        self.assert_on(NEW)
        updater = self.updater()
        updater.rollback()
        self.assert_on(NEW)
        self.assertIn(f"rollback {NEW[:12]}", updater.lines[-1])
        self.updater().rollback(NEW[:12])
        self.assert_on(OLD)

    def test_what_rollback_stopped_does_not_come_back_by_itself(self):
        """Seen in the third review: it said that the new version was gone, and five minutes later that version went in."""
        for moment in ("--name amp-update-probe", "docker stop -t 480", "pg_dump"):
            with self.subTest(moment):
                self.setUp()
                self.install_new()
                self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
                self.tick()

                def stop(line, moment=moment):
                    self.world.stop_at = len(self.world.commands) - 1 if moment in line else self.world.stop_at
                self.world.on_command = stop
                self.tick(61)
                self.world.on_command = self.world.stop_at = None
                updater = self.updater()
                updater.rollback()
                self.assertIn(f"{NEXT[:12]} 没有留下来", updater.lines[-1])
                self.tick(61)
                self.assertEqual(self.status["reason"], "failed")
                self.assert_on(NEW)

    def test_rollback_speaks_of_the_version_that_was_coming_not_of_one_that_failed_earlier(self):
        self.install_new()
        with (self.world.root / ".ops/auto-update/history.jsonl").open("a") as history:
            history.write(json.dumps({"release": "e" * 12, "from": NEW[:12], "outcome": "rolled_back", "reason": "很久以前"}) + "\n")
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()

        def stop(line):
            self.world.stop_at = len(self.world.commands) - 1 if "--name amp-update-probe" in line else self.world.stop_at
        self.world.on_command = stop
        self.tick(61)
        self.world.on_command = self.world.stop_at = None
        updater = self.updater()
        updater.rollback()
        self.assertIn(f"{NEXT[:12]} 没有留下来（还没有开始换）", updater.lines[-1])
        self.tick(61)
        self.assertEqual(self.status["reason"], "failed")
        self.assert_on(NEW)

    def test_a_version_named_while_it_waits_does_not_come(self):
        """Seen in the fourth review: it said, rightly, that nothing was changed, and minutes later that version went in."""
        self.install_new()
        self.publish(self.release(sha=NEXT, basis=NEW, run_id=101))
        self.tick()
        with self.assertRaisesRegex(Problem, f"线上是 {NEW[:12]}，不是 {OLD[:12]}，没有动"):
            self.updater().rollback(OLD[:12])
        updater = self.updater()
        updater.rollback(NEXT[:12])
        self.assertIn(f"{NEXT[:12]} 没有留下来（还没有开始换）", updater.lines[-1])
        self.tick(61)
        self.assertEqual(self.status["reason"], "failed")
        self.assert_on(NEW)

    def test_rollback_with_a_name_only_means_that_one(self):
        InterruptTests.stop_while_watching(self)
        with self.assertRaisesRegex(Problem, f"没有动；先运行 rollback {NEW[:12]}"):
            self.updater().rollback(OLD[:12])
        self.assertEqual(self.world.running()[0][1], NEW[:12])
        self.updater().rollback(NEW[:12])
        self.assert_on(OLD)

    def test_handover_leaves_a_whole_site_wherever_it_comes_in(self):
        """Seen in the review: it closed the record of a half-made switch, and nobody was left to bring the site back."""
        for number, _ in self.moments():
            with self.subTest(number=number):
                self.prepare()
                self.world.kill = (len(self.world.commands) + number, "before")
                with self.assertRaises(Killed):
                    self.tick(61)
                self.world.kill = None
                self.updater().handover()
                self.assertEqual((self.status["phase"], self.status["reason"], self.status["candidate"]), ("paused", "handover", None))
                on = env_value((self.world.root / ".env").read_text(), "AMP_RELEASE")
                self.assert_on(NEW if on == NEW[:12] else OLD)
                self.assertEqual(self.world.units["aimine-auto-update.timer"], "disabled", "a reboot must not bring it back")
                self.ticks(2)
                self.assert_on(NEW if on == NEW[:12] else OLD)
        self.updater().resume()
        self.assertEqual(self.world.units["aimine-auto-update.timer"], "enabled")
        self.assertFalse((self.world.root / ".ops/auto-update/PAUSE").exists())

    def test_handover_that_cannot_tidy_up_says_what_is_left(self):
        self.world.broken[NEW[:12]] = ["health"]
        self.publish(self.release())
        self.tick()
        self.world.on_command = lambda line: self.world.stuck.add("worker") if "scripts/apply-release-controls.ts" in line else None
        self.tick(61)
        self.world.on_command = None
        self.world.of("worker")[0]["release"] = NEW[:12]
        with self.assertRaisesRegex(Problem, "再运行一次 handover.*接手时网站：worker 还是别的版本"):
            self.updater().handover()
        self.assertEqual((self.status["phase"], self.status["reason"]), ("error", "handover"))
        self.assertRegex(self.status["message"], "定时器已经关掉，不会自己再试")
        self.assertNotIn("每 5 分钟", self.status["message"])
        self.assertTrue((self.world.root / ".ops/auto-update/attempt.json").exists())
        self.world.stuck.clear()
        self.updater().handover()
        self.assert_on(OLD)

    def test_handover_on_a_full_disk_says_what_is_left(self):
        def die(line):
            if "pg_dump" in line:
                self.world.on_command = None
                raise Killed()
        self.publish(self.release())
        self.tick()
        self.world.on_command = die
        with self.assertRaises(Killed):
            self.tick(61)
        self.world.fill()
        with self.assertRaisesRegex(Problem, "接手前没能把上一次安装收拾完.*接手时网站：正常"):
            self.updater().handover()
        row = self.world.settings["auto_update.status"]
        self.assertEqual((row["phase"], row["reason"]), ("error", "handover"))
        self.world.full = None
        self.updater().handover()
        self.assert_on(OLD)

    def test_the_mode_needs_a_proof_by_the_installed_program(self):
        updater = self.updater()
        updater.tools_home = HERE
        updater.mode("shadow")
        with self.assertRaisesRegex(Problem, "演练"):
            updater.mode("on")
        updater.save_state({"version": 1, "proved": file_hash(HERE / "auto_update.py")})
        updater.mode("on")
        self.assertEqual(updater.config(), {"mode": "on", "hold_minutes": 60, "observe_minutes": 15})

    def test_handover_while_watching_leaves_the_way_back(self):
        InterruptTests.stop_while_watching(self)
        self.updater().handover()
        self.assert_on(NEW)
        self.updater().rollback()
        self.assert_on(OLD)
        InterruptTests.stop_while_watching(self)  # One that is ill at that moment is not left to a person.
        self.world.of("web")[0]["running"] = False
        self.updater().handover()
        self.assert_on(OLD)

    def test_handover_copes_with_a_file_it_cannot_read(self):
        home = self.world.root / ".ops/auto-update"
        (home / "attempt.json").write_text('{"phase": "swi')
        self.world.of("web")[0]["running"] = False
        self.assertEqual(self.tick().view["reason"], "state")
        self.assertIn("web 没在运行", self.status["message"])
        self.assertTrue(self.status["ill_since"])
        self.world.of("web")[0]["running"] = True
        self.updater().handover()
        self.assertEqual(len(list(home.glob("attempt-unreadable-*.json"))), 1)
        self.updater().resume()
        self.install_new()

    def test_status_prints_no_secret(self):
        self.tick()
        updater = self.updater()
        updater.status()
        self.assertNotIn("s3cret", "\n".join(updater.lines) + json.dumps(self.status))
        self.assertIn("（北京时间）", updater.lines[0])


class SetUpTests(Case):
    """`install`, as the person who puts the updater on the server runs it."""

    def setUp(self):
        super().setUp()
        for name in ("docker-compose.yml", "deploy/Caddyfile"):
            shutil.copyfile(HERE.parent / name, self.world.root / name)
        self.program = self.carry(digest_of("image " + OLD))
        (self.world.root / ".ops/auto-update/config.json").unlink()
        patch = mock.patch.object(os, "geteuid", lambda: 0)
        patch.start()
        self.addCleanup(patch.stop)

    def carry(self, image):
        """What this image holds under /app, as far as the installer looks at it."""
        folder = self.world.programs[image] = self.folder / image[7:19]
        (folder / "deploy").mkdir(parents=True)
        for name in ("docker-compose.yml", "deploy/Caddyfile", *(f"deploy/{name}" for name in (*auto_update.TOOLS, *auto_update.UNITS))):
            shutil.copyfile(HERE.parent / name, folder / name)
        return folder

    def set_up(self, mode="on", systemd=True, tools=None):
        updater = FakeUpdater(self.world)
        updater.tools_home, updater.units, updater.systemd = self.folder / "tools", self.folder / "units", self.folder if systemd else self.folder / "none"
        updater.units.mkdir(exist_ok=True)
        updater.set_up(mode, tools)
        return updater

    @property
    def mode(self):
        path = self.world.root / ".ops/auto-update/config.json"
        return json.loads(path.read_text())["mode"] if path.exists() else None

    @property
    def services(self):
        return {key for key, box in self.world.containers.items() if box["service"] in auto_update.ROLES}

    def test_it_places_the_live_versions_tools_proves_a_return_and_starts_the_timer(self):
        with open(self.program / "deploy/verify-release.ts", "a") as stream:
            stream.write("// as in the live image, not as in the folder this was started from\n")
        before = self.services
        self.publish(self.release())
        updater = self.set_up()
        for name, permissions in auto_update.TOOLS.items():
            placed = self.folder / "tools" / name
            self.assertEqual((placed.read_bytes(), placed.stat().st_mode & 0o777), ((self.program / "deploy" / name).read_bytes(), permissions))
        self.assertEqual(sorted(path.name for path in (self.folder / "units").iterdir()), sorted(auto_update.UNITS))
        self.assert_on(OLD)
        self.assertFalse(before & self.services, "the proof rebuilds all three services")
        self.assertEqual((self.mode, self.status["reason"]), ("on", "shadow"))
        self.assertIn("演练退回通过", "\n".join(updater.lines))
        self.assertEqual(self.world.units, {"aimine-auto-update.timer": "enabled", "aimine-release-retention.timer": "enabled"})
        self.tick()
        self.tick(61)
        self.assert_on(NEW)

    def test_a_live_version_without_the_updater_takes_it_from_a_named_image(self):
        """So that the first automatic release can be the one that brings the updater, without a manual one before it."""
        for name in (*auto_update.TOOLS, *auto_update.UNITS):
            (self.program / "deploy" / name).unlink()
        newer = self.carry(digest_of("image " + NEW))
        (newer / "docker-compose.yml").write_text("services: {} # a later version may bring another one; the live one's counts\n")
        self.set_up(tools=f"ghcr.nju.edu.cn/crhis-cp/ai-mine@{digest_of('image ' + NEW)}")
        self.assertEqual((self.folder / "tools/auto_update.py").read_bytes(), (HERE / "auto_update.py").read_bytes())
        self.assert_on(OLD)
        self.assertEqual(self.mode, "on")
        self.publish(self.release())
        self.tick()
        self.tick(61)
        self.assert_on(NEW)
        tools = f"amp-release:tools-{digest_of('image ' + NEW)[7:19]}"
        self.assertEqual(self.world.images[digest_of("image " + NEW)]["tags"], [tools, "amp-release:" + NEW[:12]], "the retention timer clears away what only has tags of ours")

    def test_the_site_only_goes_away_when_there_is_something_to_prove(self):
        self.set_up("shadow")
        proved = self.services
        self.set_up("on")
        self.assertEqual((self.services, self.mode), (proved, "on"))
        with open(self.program / "deploy/auto_update.py", "a") as stream:
            stream.write("# a later version of the updater\n")
        self.set_up("on")
        self.assertFalse(self.services & proved)

    def test_newer_tools_are_not_replaced_by_the_live_versions_older_ones(self):
        self.carry(digest_of("image " + NEW))
        self.world.images[self.world.add_image(NEW)]["created"] = "2026-12-22T00:00:00.1Z"
        self.set_up(tools=digest_of("image " + NEW))
        with self.assertRaisesRegex(Problem, "旧"):
            self.set_up()
        self.set_up(tools=digest_of("image " + OLD))  # Named by a person: then it is meant.
        self.set_up()

    def test_it_says_when_nothing_will_happen_yet(self):
        self.world.units["aimine-release-retention.timer"] = "disabled"
        FakeUpdater(self.world).pause("维护")
        said = "\n".join(self.set_up().lines)
        self.assertIn("暂停着的（服务器）", said)
        self.assertEqual(self.world.units, {"aimine-auto-update.timer": "enabled", "aimine-release-retention.timer": "disabled"}, "what a person turned off stays off")
        self.assertIn("清理旧版本的定时器", said)

    def test_cut_short_anywhere_the_site_comes_back_by_itself(self):
        """Seen in the review: a closed laptop in the middle of the proof left no site, and nothing that would bring it back."""
        self.set_up()
        total, ended = len(self.world.commands), 0
        for number in range(total):
            for how in ("before", "after", "politely"):
                with self.subTest(number=number, how=how, command=self.world.commands[-1]):
                    self.setUp()
                    if how == "politely":
                        self.world.stop_at = number
                    else:
                        self.world.kill = (number, how)
                    with self.assertRaises((Killed, auto_update.Stopped)):
                        self.set_up()
                    ended += 1
                    self.world.kill = self.world.stop_at = None
                    self.assertNotEqual(self.mode, "on")
                    if self.world.units.get("aimine-auto-update.timer") == "enabled":
                        self.ticks(2)
                    self.assertEqual(self.world.running(), [(role, OLD[:12]) for role in auto_update.ROLES])
                    self.set_up()
                    self.assert_on(OLD)
                    self.assertTrue(json.loads((self.world.root / ".ops/auto-update/state.json").read_text())["proved"])
                    self.assertEqual(self.mode, "on")
        self.assertEqual(ended, 3 * total)

    def test_an_interrupted_proof_proves_nothing(self):
        def on_command(line):
            if "systemctl enable" in line:
                self.world.kill = (len(self.world.commands) - 1, "after")
        self.world.on_command = on_command
        with self.assertRaises(Killed):
            self.set_up()
        self.world.kill = self.world.on_command = None
        before = self.services
        self.ticks(2)
        self.assertEqual(self.services, before, "nothing was touched, so there is nothing to repair")
        self.set_up()
        self.assertFalse(self.services & before)

    def refused(self, words, **options):
        before = dict(self.world.containers)
        with self.assertRaises(Problem) as caught:
            self.set_up(**options)
        self.assertIn(words, str(caught.exception))
        self.assertEqual((self.world.containers, self.world.units), (before, {}))
        self.assertFalse((self.folder / "tools").exists())

    def test_it_touches_nothing_on_a_server_that_is_not_ready(self):
        self.refused("systemd", systemd=False)
        with mock.patch.object(os, "geteuid", lambda: 1000):
            self.refused("root")
        with mock.patch.object(self.world, "command", lambda words, given, into, real=self.world.command: (0, "") if words[-1] == "--help" else real(words, given, into)):
            self.refused("太旧")
        self.world.broken["patched"] = True
        self.refused("手工改过")
        self.world.broken = {OLD[:12]: ["health"]}
        self.refused("先修好")
        self.world.broken = {}
        attempt = self.world.root / ".ops/auto-update/attempt.json"
        attempt.write_text('{"phase": "rolling_back"}')
        self.refused("还没有收拾好")
        attempt.unlink()
        (self.world.root / "deploy/Caddyfile").write_text("another\n")
        self.refused("deploy/Caddyfile")
        (self.program / "deploy/auto_update.py").unlink()
        self.refused("还没有自动更新程序")
        for tools in ("amp-release:latest", "ghcr.io/crhis-cp/ai-mine:main", "ghcr.io/crhis-cp/ai-mine@sha256:12"):
            self.refused("sha256", tools=tools)

    def test_no_proof_without_room(self):
        """Seen in the last review: with the worker down, exchanging the worker alone passed for the proof."""
        self.world.fill()
        self.world.full = 3 * auto_update.RESERVE
        self.world.of("worker")[0]["running"] = False
        before = {box["since"] for role in auto_update.SITE for box in self.world.of(role)}
        with self.assertRaisesRegex(Problem, "演练没有做完：硬盘快满了"):
            self.set_up()
        self.assertEqual((self.mode, {box["since"] for role in auto_update.SITE for box in self.world.of(role)}), ("shadow", before))

    def test_a_failed_proof_leaves_it_off_and_the_timer_goes_on_trying(self):
        self.world.on_command = lambda line: self.world.broken.update({OLD[:12]: ["health"]}) if " up -d" in line else None
        with self.assertRaises(Problem) as caught:
            self.set_up()
        self.assertIn("没有启用", str(caught.exception))
        self.assertEqual((self.mode, self.world.units), ("shadow", {"aimine-auto-update.timer": "enabled"}))
        self.assertEqual(self.status["phase"], "error")
        self.assertEqual(self.tick().view["phase"], "error")
        with self.assertRaises(Problem):
            FakeUpdater(self.world).rollback()  # There is nothing to go back to; it only tries the same once more.
        rebuilt = self.services
        self.ticks(3)
        self.assertEqual(self.services, rebuilt, "rebuilt three times without getting well: not taken away every five minutes")
        with self.assertRaisesRegex(Problem, "不会自己再试") as caught:
            FakeUpdater(self.world).handover()
        self.assertNotIn("每 5 分钟", str(caught.exception) + self.status["message"])
        self.world.broken, self.world.on_command = {}, None
        self.tick()
        self.assert_on(OLD)
        self.assertEqual(self.mode, "shadow")


class UnitTests(unittest.TestCase):
    def test_the_units_run_the_placed_program_and_let_it_stop_in_peace(self):
        def section(name, part):
            parser = configparser.RawConfigParser(strict=False)
            parser.optionxform = str
            parser.read_string((HERE / name).read_text())
            return dict(parser[part])
        service = section("aimine-auto-update.service", "Service")
        self.assertEqual(service["ExecStart"], f"/usr/bin/python3 -B {Updater(root='/x').tools_home}/auto_update.py tick")
        self.assertEqual((service["Type"], service["KillMode"], service["TimeoutStopSec"]), ("oneshot", "mixed", "15min"))
        self.assertNotIn("docker.service", section("aimine-auto-update.service", "Unit").get("Requires", ""), "a Docker upgrade would stop the updater")
        self.assertEqual(section("aimine-auto-update.timer", "Timer")["Unit"], "aimine-auto-update.service")
        for name in (*auto_update.TOOLS, *auto_update.UNITS):
            self.assertTrue((HERE / name).is_file(), name)


class VerifierTests(unittest.TestCase):
    """verify-release.ts itself, with the npm that comes with this machine's Node, as in the image."""

    def answer(self, record, bundle, root=None):
        given = {"record": record, "bundle": bundle, "root": root or (HERE / "sigstore-root.json").read_bytes()}
        done = subprocess.run(["node", str(HERE / "verify-release.ts")], input=json.dumps({key: base64.b64encode(value).decode() for key, value in given.items()}),
                              capture_output=True, text=True, timeout=60)
        answer = json.loads(done.stdout.strip().splitlines()[-1])
        self.assertEqual(answer["ok"], done.returncode == 0)
        return answer

    def setUp(self):
        """Signed on GitHub for these tests by a temporary workflow on a branch of this repository: all of it real, only the wrong workflow."""
        sample = json.loads((HERE / "fixtures/auto-update/signed.json").read_text())
        self.raw, self.bundle = (base64.b64decode(sample[part]) for part in ("record", "bundle"))

    def test_only_a_signature_over_these_bytes_counts(self):
        for bundle in (b"", b"{}", b"[]", b"null"):
            self.assertIs(self.answer(b"{}", bundle)["ok"], False)
        self.assertIs(self.answer(self.raw, self.bundle)["ok"], True)
        middle = len(self.raw) // 2
        for record in (self.raw + b" ", self.raw[:-1], self.raw[:middle] + bytes([self.raw[middle] ^ 1]) + self.raw[middle + 1:], b""):
            self.assertEqual(self.answer(record, self.bundle), {"ok": False, "reason": "SIGNATURE_ERROR"})

    def test_another_trust_root_or_a_log_entry_of_something_else_is_no_signature(self):
        root = json.loads((HERE / "sigstore-root.json").read_text())
        for part in ("certificateAuthorities", "ctlogs", "tlogs"):
            self.assertIs(self.answer(self.raw, self.bundle, json.dumps({**root, part: []}).encode())["ok"], False, part)
        bundle = json.loads(self.bundle)
        del bundle["verificationMaterial"]["tlogEntries"]
        self.assertIs(self.answer(self.raw, json.dumps(bundle).encode())["ok"], False)

    def test_a_valid_signature_of_another_workflow_is_refused(self):
        answer, record = self.answer(self.raw, self.bundle), auto_update.parse_record(self.raw, "release")
        with self.assertRaises(Problem) as caught:
            auto_update.check_claims(answer, self.raw, record)
        self.assertEqual(caught.exception.code, "identity")
        self.assertRegex(str(caught.exception), "san、9、14、18、20")
        signer, claims = auto_update.expected_claims(record)
        branch = "refs/heads/claude/project-thread-e9h5ye"
        ours = f"{auto_update.REPOSITORY}/.github/workflows/tmp-auto-update-sample.yml@{branch}"
        self.assertEqual(answer["san"], ours)
        # Everything else is what the updater expects: the repository, its owner, the commit, the run and the runner.
        self.assertEqual({**answer["claims"], "9": signer, "14": "refs/heads/main", "18": signer, "20": "workflow_dispatch"}, {**answer["claims"], **claims})


if __name__ == "__main__":
    unittest.main()
