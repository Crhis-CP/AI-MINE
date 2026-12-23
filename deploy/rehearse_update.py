#!/usr/bin/env python3
"""auto_update.py with the real things: released images, PostgreSQL, Compose and the whole site (TASK-1050).

For a throwaway machine only. It builds a site of its own under /opt/aimine with the Compose project "amp", runs the
older of two released images on it, and lets the updater install the newer one, go back, and survive versions that
break and processes that die. It refuses a machine whose /opt/aimine or "amp" containers it did not make itself.
Nothing is collected and no model is called. Only two things are not real: where an instruction comes from, and who
signed it; the signature check itself runs in each image on a real signature (fixtures/auto-update/signed.json).

  sudo python3 -B deploy/rehearse_update.py [--basis <commit>=<image> --candidate <commit>=<image>] [scenario ...]
  sudo python3 -B deploy/rehearse_update.py --record <file> [scenario ...]   # a release about to be signed, exactly as it says
"""
import argparse
import base64
import contextlib
import hashlib
import http.client
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile
import threading
import time

import auto_update
from auto_update import KEYS, PACKAGE, PROJECT, REGISTRY, ROLES, Problem, Updater, env_replace, env_value

HERE = Path(__file__).resolve().parent
ROOT, BACKUPS = Path("/opt/aimine"), Path("/opt/aimine-backup")
MARK, SHELF = ROOT / ".rehearsal", ROOT / ".rehearsal-instructions.json"
KEEP = "rehearsal-keep"  # Not one of the updater's own repositories, so an image it drops can come back for the next scenario.
SIGNED = HERE / "fixtures/auto-update/signed.json"
# The two versions production ran last under the manual release; every later pair is named by whoever runs this.
RELEASED = ("4bbcf31f4f080c49fde2a440d7ecd08ccc746eef=ghcr.io/crhis-cp/ai-mine@sha256:ad71edb13b36eb98c5c2078aeaa434207e47a71d5584013fd60e318e672cd616",
            "bea759d604220f15a9c1483b1f436c6e40d0bc1b=ghcr.io/crhis-cp/ai-mine@sha256:de04dc7aba42133a78c1f3ff072d7f3b49f5549942a7194c66e40d9b5cfff0f7")
STEPS = ["good", "jobs", "back", "again", "unhealthy", "worker-dies", "eats-connections", "locks-readers-out", "database-away", "kill-drain", "kill-backup",
         "kill-migrate", "kill-activate", "kill-observe", "kill-finish", "kill-rollback", "stop-switch", "reboot", "revoked", "handover", "first-install"]


class Rehearsal(Updater):
    interval, patience = 60, 45

    def __init__(self):
        super().__init__(root=ROOT, backups=BACKUPS, host="rehearsal.invalid", tools=HERE, maintenance=ROOT / ".rehearsal-maintenance")

    def sleep(self, seconds):
        super().sleep(min(seconds, 1.5))

    def fetch(self, tag):
        found = json.loads(SHELF.read_text()).get(tag) if SHELF.exists() else None
        return tuple(base64.b64decode(part) for part in found) if found else None

    def verify(self, image, record, bundle):
        sample = json.loads(SIGNED.read_text())
        raw, signature = base64.b64decode(sample["record"]), base64.b64decode(sample["bundle"])
        good, bad = super().verify(image, raw, signature), super().verify(image, raw + b" ", signature)
        if good.get("ok") is not True or good["sha256"] != hashlib.sha256(raw).hexdigest() or bad.get("ok") is not False:
            raise Problem("verifier", "the image's own verifier does not work")
        if not any(base64.b64decode(part[0]) == record for part in json.loads(SHELF.read_text()).values()):
            return {"ok": False, "reason": "SIGNATURE_ERROR"}
        signer, claims = auto_update.expected_claims(json.loads(record))
        return {"ok": True, "sha256": hashlib.sha256(record).hexdigest(), "san": signer, "claims": claims}


def sh(*command, given=None, check=True, timeout=600):
    result = subprocess.run(command, input=given, capture_output=True, text=True, timeout=timeout)
    if check and result.returncode:
        raise SystemExit(f"{' '.join(command[:6])} failed: {result.stderr[-1500:]}")
    return result.stdout.strip()


def compose(*args, **options):
    return sh("docker", "compose", "--project-name", PROJECT, "--env-file", str(ROOT / ".env"), "-f", str(ROOT / "docker-compose.yml"), *args, **options)


def expect(condition, message):
    if not condition:
        raise AssertionError(message)


class Visitor(threading.Thread):
    """Asks for a page four times a second. The longest time without an answer is what a change costs the readers."""

    def __init__(self):
        super().__init__(daemon=True)
        self.longest, self.last, self.left = 0.0, time.monotonic(), threading.Event()
        self.start()

    def run(self):
        while not self.left.wait(0.25):
            with contextlib.suppress(OSError, http.client.HTTPException):
                connection = http.client.HTTPConnection("127.0.0.1", 3000, timeout=2)
                connection.request("GET", "/all", headers={"Host": "rehearsal.invalid"})
                if connection.getresponse().status == 200:
                    self.longest, self.last = self.waited(), time.monotonic()

    def waited(self):
        return max(self.longest, time.monotonic() - self.last)


class Stage:
    def __init__(self, source, basis, candidate, record=None):
        self.source, self.record = source, record
        self.serial = 1000
        self.commits = {}
        self.basis, self.candidate = self.take(*basis), self.take(*candidate)
        self.live = self.basis

    def take(self, commit, image):
        """A version by its real commit, kept under a tag the updater never touches."""
        if subprocess.run(["docker", "image", "inspect", image], capture_output=True).returncode:
            sh("docker", "pull", "--quiet", image, timeout=1800)
        sh("docker", "tag", image, f"{KEEP}:{commit[:12]}")
        self.commits[commit[:12]] = commit
        return commit[:12]

    def derive(self, name, files=(), tree=()):
        """A version of its own made from the candidate, broken on purpose where a file is given."""
        commit = hashlib.sha1(f"{name} {self.candidate}".encode()).hexdigest()
        box = sh("docker", "create", f"{KEEP}:{self.candidate}")
        for part in tree:
            sh("docker", "cp", f"{self.source}/{part}/.", f"{box}:/app/{part}/")
        with tempfile.TemporaryDirectory() as folder:
            for target, text in files:
                path = Path(folder) / Path(target).name
                path.write_text(text)
                path.chmod(0o644)
                sh("docker", "cp", str(path), f"{box}:/app/{target}")
        sh("docker", "commit", "--change", f"LABEL rehearsal={name}", box, f"{KEEP}:{commit[:12]}")
        sh("docker", "rm", box)
        self.commits[commit[:12]] = commit
        return commit[:12]

    def build(self):
        """The basis site: its own program and data on the candidate's docker-compose.yml, as the real server will have it."""
        for folder in (ROOT / "deploy", ROOT / ".ops/auto-update", BACKUPS):
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        MARK.write_text("made by deploy/rehearse_update.py\n")
        for name in ("docker-compose.yml", "deploy/Caddyfile"):
            (ROOT / name).write_bytes((self.source / name).read_bytes())
        for name in ("release.lock", "release-channel.lock"):
            (ROOT / ".ops" / name).touch()
        text = sh("docker", "run", "--rm", "--network", "none", "--user", "0", "--entrypoint", "sh", f"{KEEP}:{self.basis}", "-c",
                  "node scripts/init-env.ts --llm-key not-a-real-key >/dev/null && cat .env") + "\n"
        sh("docker", "tag", f"{KEEP}:{self.basis}", f"amp-release:{self.basis}")
        for key, value in {"APP_IMAGE": f"amp-release:{self.basis}", "AMP_RELEASE": self.basis, "SITE_URL": "https://rehearsal.invalid",
                           "PRIVATE_HOST": "private.rehearsal.invalid", "COLLECT_ENABLED": "false", "MODEL_CALLS_ENABLED": "false"}.items():
            text = env_replace(text, key, [f"{key}={value}\n"])
        auto_update.write_file(ROOT / ".env", text)
        confirmed = Rehearsal().scoring(f"{KEEP}:{self.basis}", None)["needs"]
        text = env_replace(text, KEYS[2], [f"{KEYS[2]}={confirmed}\n"])
        auto_update.write_file(ROOT / ".env", text)
        auto_update.write_json(ROOT / ".ops/auto-update/config.json", {"mode": "on", "hold_minutes": 0, "observe_minutes": 5})
        self.env = text
        compose("up", "-d", "--wait", "--no-build", "db", timeout=900)
        compose("run", "--rm", "--no-deps", "setup")
        sh("docker", "exec", "-i", f"{PROJECT}-db-1", "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "amp", "-d", "amp",
           given=(HERE / "fixtures/auto-update/article.sql").read_text())
        compose("up", "-d", "--no-deps", "--no-build", *ROLES)
        updater = Rehearsal()
        expect(updater.wait_healthy(self.basis, 120), "the basis site did not become healthy")
        expect(updater.article(), "the basis site lists no story")

    def offer(self, target, basis=None, kind="release"):
        self.serial += 1
        moment = time.time()
        record = {"version": 1, "kind": kind, "number": self.serial, "attempt": 1, "run_id": self.serial, "created_at": auto_update.stamp(moment),
                  "expires_at": auto_update.stamp(moment + 3600), "sha": self.commits[target]}
        if kind == "revoke":
            record["earlier"] = []
        elif self.record and target == self.candidate:
            record = {**self.record, **record}  # The updater fetches the image itself, by the digest in the record.
        else:
            sh("docker", "tag", f"{KEEP}:{target}", f"amp-release:{target}")
            image = sh("docker", "image", "inspect", "--format", "{{.Id}}", f"amp-release:{target}")
            needs, confirmed = Rehearsal().scoring(image, None)["needs"], env_value((ROOT / ".env").read_text(), KEYS[2])
            names = [item["name"] for item in json.loads(sh("docker", "run", "--rm", "--network", "none", "--entrypoint", "node", image, "--input-type=module",
                                                            "-e", auto_update.INVENTORY))]
            record.update(basis=self.commits[basis or self.live], image={"digest": image, "config": image, "compressed_bytes": 1, "unpacked_bytes": 1},
                          host={name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in ("docker-compose.yml", "deploy/Caddyfile")},
                          tools={name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in auto_update.TOOLS}, updater=auto_update.PROTOCOL,
                          selection=None if needs == confirmed else needs, migrations=names[-200:], irreversible=[], pages=["/hot"], review=auto_update.REPOSITORY + "/issues/1#issuecomment-1")
        shelf = json.loads(SHELF.read_text()) if SHELF.exists() else {}
        shelf[auto_update.TAGS[kind]] = [base64.b64encode(part).decode() for part in (json.dumps(record).encode(), b"{}")]
        auto_update.write_json(SHELF, shelf)
        return record

    def tick(self):
        return Rehearsal().once()

    def spawn(self):
        return subprocess.Popen([sys.executable, "-B", str(HERE / "rehearse_update.py"), "--tick"], cwd="/")

    def settled(self, release):
        """Everything is on this version and nothing is left over: containers, .env, attempt, one-off containers, pages."""
        updater = Rehearsal()
        live = updater.live()
        expect(live["release"] == release, f"on {live['release']} instead of {release}")
        expect(updater.runs(live), "not exactly one running container per service")
        expect(not updater.attempt(), "an attempt is left over")
        expect(updater.wait_healthy(release, 30), "not healthy")
        names = sh("docker", "ps", "-a", "--format", "{{.Names}}").split()
        expect(not [name for name in names if name.startswith(f"{PROJECT}-update") or name.count("_")], f"left-over containers: {names}")
        wrong = updater.wrong_page({"pages": {page: 200 for page in auto_update.CORE_PAGES}, "article": True})
        expect(not wrong, f"page: {wrong}")
        others = [line for line in (ROOT / ".env").read_text().splitlines() if not line.startswith(KEYS)]
        expect(others == [line for line in self.env.splitlines() if not line.startswith(KEYS)], ".env changed elsewhere")
        self.live = release

    def jobs(self, least=5):
        """The running worker takes and finishes jobs of its own, and none of them fails."""
        since = sh("docker", "inspect", "--format", "{{.State.StartedAt}}", f"{PROJECT}-worker-1")
        for _ in range(60):
            done, failed = Rehearsal().psql("SELECT count(*) FILTER (WHERE status='ok') || ' ' || count(*) FILTER (WHERE status NOT IN ('ok','running'))"
                                            " FROM job_runs WHERE started_at > :'since'::timestamptz;\n", since=since).split()
            expect(failed == "0", f"{failed} jobs failed")
            if int(done) >= least:
                return
            time.sleep(2)
        raise AssertionError(f"only {done} jobs were done")

    # --- scenarios

    def install(self, target):
        irreversible = self.offer(target).get("irreversible")
        self.tick()
        if irreversible:  # The server waits here until a person says so.
            expect(Rehearsal().live()["release"] == self.live, "an irreversible change was installed without a word from anybody")
            Rehearsal().confirm(target)
            self.tick()

    def good(self):
        self.install(self.candidate)
        self.settled(self.candidate)
        point = sorted(BACKUPS.iterdir())[-1]
        found = runpy.run_path(str(HERE / "release-retention.py"))["completed_recovery"](point)
        expect(found["resolved_previous_image"] == Rehearsal().image_id(f"{KEEP}:{self.basis}"), "the retention timer does not know the recovery point")

    def one_way(self):
        """A release that says itself that the older program may not run on what it leaves behind."""
        if one_way := self.record and self.record["irreversible"]:
            print(f"    skipped: {', '.join(one_way)} cannot be undone", flush=True)
        return one_way

    def back(self):
        """The older program on the newer schema, after the newer worker has done work of its own."""
        self.jobs()
        if self.one_way():
            return
        Rehearsal().rollback()
        self.settled(self.basis)
        self.jobs()

    def again(self):
        if self.one_way():
            return
        self.good()
        self.jobs()

    def broken(self, name, *files):
        before = self.live
        self.install(self.derive(name, files))
        last = json.loads((ROOT / ".ops/auto-update/history.jsonl").read_text().splitlines()[-1])
        expect(last["outcome"] == "rolled_back", f"ended as {last}")
        self.settled(before)
        print(f"    went back because: {last['reason']}", flush=True)

    def unhealthy(self):
        self.broken("unhealthy", ("apps/api/src/main.ts", (HERE / "fixtures/unhealthy-api.ts").read_text()))

    def worker_dies(self):
        self.broken("worker-dies", ("apps/worker/src/main.ts", "setTimeout(() => process.exit(1), 4000);\n"))

    def eats_connections(self):
        """Uses up every connection PostgreSQL has, also while the updater wants to ask about the migration lock."""
        self.broken("eats-connections", ("apps/api/src/main.ts", 'import http from "node:http";\nimport postgres from "postgres";\n'
                                         "const sql = postgres(process.env.DATABASE_URL!, { max: 400 });\n"
                                         "for (let i = 0; i < 400; i++) void sql`select pg_sleep(600)`.catch(() => {});\n"
                                         'http.createServer((_, answer) => answer.writeHead(503).end("{}")).listen(3001, "0.0.0.0");\n'))

    def locks_readers_out(self):
        """A database change that keeps every table behind the readers' pages to itself: it is broken off, and nothing of it stays."""
        name, manifest = "publication/209901010000_rehearsal_lock.sql", "database/migration-inventory.json"
        listed = json.loads(sh("docker", "run", "--rm", "--network", "none", "--entrypoint", "cat", f"{KEEP}:{self.candidate}", f"/app/{manifest}"))
        listed["migrations"].append({"name": name, "dependsOn": []})
        self.broken("locks-readers-out", (manifest, json.dumps(listed)), (f"database/migrations/{name}", "DO $$ DECLARE name text; BEGIN\n"
                    "FOR name IN SELECT format('%I.%I', schemaname, tablename) FROM pg_tables WHERE schemaname = 'publication' LOOP\n"
                    "EXECUTE 'LOCK TABLE ' || name || ' IN ACCESS EXCLUSIVE MODE'; END LOOP; END $$;\nSELECT pg_sleep(600);\n"))

    def database_away(self):
        """PostgreSQL does not answer for as long as the new version runs, and is back once that is gone."""
        before, target = self.live, self.derive("database-away")
        process, state = self.reach("database-away", target, lambda state: state.get("phase") == "observe")
        sh("docker", "pause", f"{PROJECT}-db-1")
        while any(box["release"] == [target] for box in Rehearsal().containers(*ROLES)):
            expect(process.poll() is None, "it ended with the new version still there")
            time.sleep(0.5)
        print(f"    in phase {state().get('phase')} the new version is gone: {state().get('reason')}", flush=True)
        sh("docker", "unpause", f"{PROJECT}-db-1")
        process.wait(300)
        self.settled(before)

    def reach(self, name, target, ready):
        """The timer's run in a process of its own, at a chosen moment of installing this version."""
        self.offer(target)
        process = self.spawn()
        attempt = ROOT / ".ops/auto-update/attempt.json"

        def state():
            try:
                return json.loads(attempt.read_text())
            except (OSError, ValueError):
                return {}
        end = time.monotonic() + 240
        while not ready(state()):
            expect(process.poll() is None and time.monotonic() < end, f"the moment for {name} never came")
            time.sleep(0.02)
        return process, state

    def killed(self, name, ready, files=(), after=(), then=None):
        """kill -9 at a chosen moment, then the timer's next run on whatever is left."""
        before, target = self.live, self.derive(name, files)
        process, state = self.reach(name, target, ready)
        process.send_signal(signal.SIGKILL)
        process.wait()
        print(f"    killed in phase {state().get('phase')}", flush=True)
        for step in after:
            step(ROOT / ".ops/auto-update/attempt.json")
        (then or self.tick)()
        self.settled(target if Rehearsal().live()["release"] == target else before)

    def kill_drain(self):
        self.killed("kill-drain", lambda state: state.get("phase") == "drain")

    def kill_backup(self):
        self.killed("kill-backup", lambda state: state.get("phase") == "backup" and (Path(state["backup"]) / "database.dump").exists())

    def kill_migrate(self):
        self.killed("kill-migrate", lambda state: state.get("phase") == "switch" and f"{PROJECT}-update-setup" in sh("docker", "ps", "--format", "{{.Names}}"))

    def kill_activate(self):
        self.killed("kill-activate", lambda state: state.get("phase") == "switch" and f"{PROJECT}-api-1" not in sh("docker", "ps", "-a", "--format", "{{.Names}}"))

    def kill_observe(self):
        self.killed("kill-observe", lambda state: state.get("phase") == "observe")

    def kill_finish(self):
        """Among the last records: the next run watches it once more, and then it counts as installed."""
        installed, before = ROOT / ".ops/auto-update/installed.json", self.live
        self.killed("kill-finish", lambda state: state.get("id") and auto_update.read_json(installed, {}).get("id") == state["id"])
        expect(self.live != before and auto_update.read_json(installed).get("observed_again"), "it has to stay, and only after another watch")

    def kill_rollback(self):
        self.killed("kill-rollback", lambda state: state.get("phase") == "rolling_back" and f"{PROJECT}-web-1" not in sh("docker", "ps", "-a", "--format", "{{.Names}}"),
                    [("apps/api/src/main.ts", (HERE / "fixtures/unhealthy-api.ts").read_text())])

    def reboot(self):
        def other_boot(path):
            auto_update.write_json(path, {**json.loads(path.read_text()), "boot": "another"})
        before = self.live
        self.killed("reboot", lambda state: state.get("phase") == "observe", after=[other_boot])
        expect(self.live == before, "a reboot while watching has to go back")

    def stop_switch(self):
        """systemctl stop in the middle of the switch: the process itself goes back before it ends."""
        before, target = self.live, self.derive("stop-switch")
        self.offer(target)
        process, attempt = self.spawn(), ROOT / ".ops/auto-update/attempt.json"
        while not (attempt.exists() and '"phase": "switch"' in attempt.read_text()):
            expect(process.poll() is None, "it ended before the switch")
            time.sleep(0.02)
        process.terminate()
        expect(process.wait(300) == 0, "it did not end cleanly")
        self.settled(before)

    def revoked(self):
        before, target = self.live, self.derive("revoked")
        self.install(target)
        self.settled(target)
        self.offer(target, kind="revoke")
        self.tick()
        self.settled(before)

    def handover(self):
        """A person takes over a site that a power cut left without its containers, and gets a whole one."""
        self.killed("handover", lambda state: state.get("phase") == "switch" and f"{PROJECT}-web-1" not in sh("docker", "ps", "-a", "--format", "{{.Names}}"),
                    then=lambda: Rehearsal().handover())
        (ROOT / ".ops/auto-update/PAUSE").unlink()

    def first_install(self):
        """The one command a person runs on the server, and then the timer left alone, both exactly as they are there."""
        if not Path("/run/systemd/system").is_dir():
            return print("    skipped: this machine does not run systemd", flush=True)
        service, timer, home = "aimine-auto-update.service", "aimine-auto-update.timer", ROOT / ".ops/auto-update"
        command = ["env", "AIMINE_HOST=rehearsal.invalid", sys.executable, "-B", str(self.source / "deploy/auto_update.py"), "install"]
        environment = Path("/etc/aimine/release.env")
        environment.parent.mkdir(exist_ok=True)
        environment.write_text("AIMINE_HOST=rehearsal.invalid\n")
        if subprocess.run(["docker", "run", "--rm", "--network", "none", "--entrypoint", "test", f"{KEEP}:{self.live}", "-f", "/app/deploy/auto_update.py"]).returncode:
            newer = self.derive("with-updater", tree=["deploy"])  # The live version was released before there was an updater.
            command += ["--from", sh("docker", "image", "inspect", "--format", "{{.Id}}", f"{KEEP}:{newer}")]

        def apis():
            return sh("docker", "ps", "-q", "--filter", "label=com.docker.compose.service=api")
        before = apis()
        (home / "config.json").unlink()
        (home / "status.json").unlink()
        print(sh(*command, timeout=1500), flush=True)
        expect(apis() != before, "going back was not tried")
        expect(json.loads((home / "config.json").read_text())["mode"] == "on", "not switched on")
        first = json.loads((home / "status.json").read_text())["at"]
        for _ in range(240):
            now = json.loads((home / "status.json").read_text())
            if now["at"] > first and sh("systemctl", "show", "-p", "ActiveState", "--value", service) == "inactive":
                break
            time.sleep(2)
        else:
            raise AssertionError("the timer did not start the service: " + sh("systemctl", "status", service, timer, check=False))
        print(f"    the timer's own run says: {now['message']}", flush=True)
        self.settled(self.live)

        # Once more, as if nothing had been proved yet, and killed while the site is away.
        state = json.loads((home / "state.json").read_text())
        auto_update.write_json(home / "state.json", {**state, "proved": None})
        process = subprocess.Popen(command)
        while f"{PROJECT}-web-1" in sh("docker", "ps", "-a", "--format", "{{.Names}}").split():
            expect(process.poll() is None, "it ended before the site went away")
            time.sleep(0.05)
        process.kill()
        process.wait()
        expect(sh("systemctl", "is-active", timer, check=False) == "active", "nothing would bring the site back")
        sh("systemctl", "start", service)  # The timer would do so within five minutes.
        self.settled(self.live)
        before = apis()
        print(sh(*command, timeout=1500), flush=True)
        expect(apis() == before, "proved already, so the site need not have gone away")

        def person(*words):
            print(sh("env", "AIMINE_HOST=rehearsal.invalid", sys.executable, "-B", "/usr/local/lib/aimine-maintenance/auto_update.py", *words), flush=True)
            return [sh("systemctl", question, timer, check=False) for question in ("is-enabled", "is-active")]
        for words, timers in ((["handover"], ["disabled", "inactive"]), (["mode", "shadow"], ["disabled", "inactive"]), (["resume"], ["enabled", "active"]),
                              (["mode", "on"], ["enabled", "active"]), (["status"], ["enabled", "active"]), (["handover"], ["disabled", "inactive"])):
            expect(person(*words) == timers, f"after {words} the timer is not {timers}")
        print(sh("journalctl", "-u", service, "--no-pager", "-n", "20", check=False), flush=True)
        self.settled(self.live)


def machine_is_ours():
    boxes = subprocess.run(["docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={PROJECT}"], capture_output=True, text=True, check=True).stdout
    return MARK.exists() or not ROOT.exists() and not boxes.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--basis", default=RELEASED[0])
    parser.add_argument("--candidate", default=RELEASED[1])
    parser.add_argument("--record", type=Path)
    parser.add_argument("--source", type=Path, default=HERE.parent)
    parser.add_argument("--tick", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("steps", nargs="*", metavar="scenario", help="default: all of " + ", ".join(STEPS))
    args = parser.parse_args()
    os.umask(0o077)
    if not machine_is_ours():
        raise SystemExit("This machine has a site that this script did not make; refusing to touch it")
    if args.tick:
        updater = Rehearsal()
        signal.signal(signal.SIGTERM, lambda *_: setattr(updater, "stopping", True))
        return updater.once()
    record = json.loads(args.record.read_text()) if args.record else None
    if record:
        packages = f"{REGISTRY}/{PACKAGE}"
        args.basis, args.candidate = f"{record['basis']}={packages}:candidate-{record['basis']}", f"{record['sha']}={packages}@{record['image']['digest']}"
    stage = Stage(args.source, *(value.split("=", 1) for value in (args.basis, args.candidate)), record)
    started = time.monotonic()
    if not MARK.exists():
        stage.build()
        print(f"site on {stage.basis} built in {time.monotonic() - started:.0f} s", flush=True)
    else:
        stage.env = (ROOT / ".env").read_text()
        stage.live = env_value(stage.env, "AMP_RELEASE")
        stage.serial = int(time.time())
    for step in args.steps or STEPS:
        started, visitor = time.monotonic(), Visitor()
        print(f"--- {step} (on {stage.live})", flush=True)
        getattr(stage, step.replace("-", "_"))()
        visitor.left.set()
        print(f"ok  {step}: {time.monotonic() - started:.0f} s, no answer for {visitor.waited():.0f} s at most", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
