"""What is signed for the server, and what never is (TASK-1051). No network, Docker or registry."""
import base64
import contextlib
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest import mock

import auto_update
import release_offer as offer
from release_offer import Refused

OWNER = int(auto_update.OWNER_ID)
REVIEW = auto_update.REPOSITORY + "/issues/348#issuecomment-77"


class SqlTests(unittest.TestCase):
    def kind(self, sql):
        text = offer.statements(sql)
        return "irreversible" if offer.IRREVERSIBLE.search(text) or offer.NOT_NULL_COLUMN.search(text) else "noted" if offer.TO_BE_REVIEWED.search(text) else None

    def test_what_the_previous_program_could_trip_over(self):
        for sql in ("DROP TABLE a;", "drop  table if exists a", "ALTER TABLE a DROP COLUMN b;", "TRUNCATE a;", "DELETE FROM a WHERE b;", "ALTER TABLE a RENAME TO b;",
                    "ALTER TABLE a RENAME COLUMN b TO c;", "ALTER TABLE a ALTER COLUMN b TYPE bigint;", "ALTER TABLE a ALTER b SET DATA TYPE bigint;",
                    "ALTER TABLE a ALTER COLUMN b SET NOT NULL;", "ALTER TABLE a ADD COLUMN b text NOT NULL;", "ALTER TABLE a ADD COLUMN c int DEFAULT 1, ADD COLUMN b text NOT NULL;",
                    "ALTER TABLE a ADD COLUMN IF NOT EXISTS b text CHECK (b <> '') NOT NULL;", "DO $$ BEGIN EXECUTE 'DROP TABLE a'; END $$;", "DROP VIEW a;"):
            self.assertEqual(self.kind(sql), "irreversible", sql)
        for sql in ("UPDATE a SET b=1;", "UPDATE public.a AS x SET b=1", "ALTER TABLE a DROP CONSTRAINT b;", "ALTER TABLE a ADD CONSTRAINT b CHECK (c>0);",
                    "CREATE UNIQUE INDEX a ON b(c);", "CREATE OR REPLACE FUNCTION a() RETURNS void AS $$ $$;", "DROP INDEX a;"):
            self.assertEqual(self.kind(sql), "noted", sql)
        for sql in ("CREATE TABLE a (b text NOT NULL, c int NOT NULL DEFAULT 1);", "ALTER TABLE a ADD COLUMN b text;", "ALTER TABLE a ADD COLUMN b int NOT NULL DEFAULT 0;",
                    "ALTER TABLE a ADD COLUMN b int DEFAULT 0 NOT NULL;", "CREATE INDEX a ON b(c); -- DROP TABLE a", "/* DELETE FROM a */ CREATE INDEX a ON b(c);",
                    "ALTER TABLE a ADD COLUMN b text; CREATE TABLE c (d int NOT NULL);", "COMMENT ON TABLE a IS 'x';"):
            self.assertIsNone(self.kind(sql), sql)


class RecordTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.git("init", "-q", "-b", "main")
        for name in ("docker-compose.yml", "deploy/Caddyfile", *(f"deploy/{tool}" for tool in auto_update.TOOLS)):
            self.write(name, name)
        self.write("database/migrations/0001_a.sql", "CREATE TABLE a(b int);")
        self.basis = self.commit()
        self.write("database/migrations/0002_b.sql", "ALTER TABLE a ADD COLUMN c int;")
        self.write("modules/x/migrations/2026_c.sql", "UPDATE a SET c=1;")
        self.write("modules/x/readme.md", "not a migration")
        self.sha = self.commit()
        self.comment = {"user": {"id": OWNER}, "issue_url": offer.API + "/issues/348", "body": f"审查 {self.basis[:12]}..{self.sha[:12]}，没有 P0/P1。2026_c.sql 看过"}
        self.live = {"ok": True, "release": self.basis[:12]}
        environment = {"GITHUB_RUN_NUMBER": "7", "GITHUB_RUN_ATTEMPT": "2", "GITHUB_RUN_ID": "991"}
        for patch in (mock.patch.object(offer, "ROOT", self.root), mock.patch.object(offer, "live_release", lambda: self.live), mock.patch.dict("os.environ", environment),
                      mock.patch.object(offer, "ask", lambda url, *_, **__: (200 if url.endswith("/comments/77") else 404, {}, json.dumps(self.comment).encode()))):
            patch.start()
            self.addCleanup(patch.stop)

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args], capture_output=True, text=True, check=True).stdout

    def write(self, name, text):
        (self.root / name).parent.mkdir(parents=True, exist_ok=True)
        (self.root / name).write_text(text)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "x")
        return self.git("rev-parse", "HEAD").strip()

    def build(self, basis=None, sha=None, review=REVIEW, selection=""):
        sha, folder = sha or self.sha, self.root / ".git/registry"
        folder.mkdir(exist_ok=True)
        (folder / "registry.json").write_text(json.dumps({"sha": sha, "repository": "ghcr.io/crhis-cp/ai-mine", "manifest_digest": "sha256:" + "1" * 64,
                                                          "config_id": "sha256:" + "2" * 64, "layers": [{"size": 3}, {"size": 4}]}))
        (folder / "release-manifest.json").write_text(json.dumps({"source": {"sha": sha}, "image": {"layer_tar_bytes": 70}}))
        with contextlib.redirect_stdout(io.StringIO()) as output:
            record = offer.build_record(basis or self.basis, sha, review, selection, folder, None)
        self.said = output.getvalue()
        return record

    def refused(self, words, **options):
        with self.assertRaises((Refused, auto_update.Problem)) as caught:
            self.build(**options)
        self.assertIn(words, str(caught.exception))

    def test_a_record_the_server_understands(self):
        record = self.build()
        self.assertEqual(auto_update.parse_record(json.dumps(record).encode(), "release"), record)
        self.assertEqual((record["sha"], record["basis"], record["run_id"], record["attempt"], record["selection"]), (self.sha, self.basis, 991, 2, None))
        self.assertEqual((record["migrations"], record["irreversible"]), (["0002_b.sql", "modules/x/migrations/2026_c.sql"], []))
        self.assertEqual(record["image"], {"digest": "sha256:" + "1" * 64, "config": "sha256:" + "2" * 64, "compressed_bytes": 7, "unpacked_bytes": 70})
        self.assertEqual(record["host"]["deploy/Caddyfile"], hashlib.sha256(b"deploy/Caddyfile").hexdigest())
        self.live = None
        self.build()
        self.assertIn("::warning::", self.said, "an unreachable site is said, not fatal: the server looks again")

    def test_what_is_not_signed(self):
        self.refused("40 位", basis=self.basis[:12])
        self.refused("就是线上这一版", basis=self.sha)
        self.refused("留言的链接", review="https://github.com/Crhis-CP/AI-MINE/issues/1#issuecomment-77")
        self.refused("HTTP 404", review=REVIEW[:-1] + "8")
        self.refused("selection", selection="yes")
        self.live = {"release": "f" * 12}
        self.refused("线上现在是")
        self.live = None
        for change, words in (({"user": {"id": 1}}, "不是仓库所有者"), ({"issue_url": offer.API + "/issues/349"}, "不在 #348"),
                              ({"body": self.comment["body"].replace(self.basis[:12], "")}, "缺：" + self.basis[:12]),
                              ({"body": self.comment["body"].replace("2026_c.sql", "")}, "点名")):
            before, self.comment = self.comment, {**self.comment, **change}
            self.refused(words)
            self.comment = before
        self.write("docker-compose.yml", "changed but not committed")
        self.refused("签出的不是")

    def test_only_forward_and_never_over_a_rewritten_migration(self):
        self.git("checkout", "-q", self.basis)
        self.write("other", "x")
        side = self.commit()
        self.git("checkout", "-q", "main")
        self.refused("只能往前走", basis=side)
        self.write("database/migrations/0001_a.sql", "CREATE TABLE a(b bigint);")
        self.refused("被改过或删掉", sha=self.commit())

    def test_an_irreversible_change_is_named_for_the_server(self):
        self.write("database/migrations/0003_d.sql", "ALTER TABLE a DROP COLUMN b;")
        sha = self.commit()
        self.comment["body"] += sha[:12]
        self.refused("0003_d.sql", sha=sha)
        self.comment["body"] += " 0003_d.sql"
        self.assertEqual(self.build(sha=sha)["irreversible"], ["0003_d.sql"])


class RegistryTests(unittest.TestCase):
    """push() against the registry protocol, read back by the server's own fetch()."""

    def setUp(self):
        self.blobs, self.manifests, self.refuse = {}, {}, set()
        for patch in (mock.patch.object(offer, "ask", self.ask), mock.patch.object(offer.time, "sleep", lambda _: None),
                      mock.patch.object(auto_update.Updater, "fetch", self.fetch)):
            patch.start()
            self.addCleanup(patch.stop)

    def ask(self, url, token=None, method="GET", body=None, headers=None):
        path = url.removeprefix("https://ghcr.io")
        self.assertTrue(url.startswith("https://ghcr.io/"), url)
        if path.startswith("/token?"):
            good = token == "Basic " + base64.b64encode(b"who:secret").decode() and "pull,push" in path
            return (200, {}, b'{"token":"t"}') if good else (401, {}, b"")
        self.assertEqual(token, "Bearer t")
        self.assertTrue(path.startswith("/v2/crhis-cp/ai-mine/"), path)
        path = path.removeprefix("/v2/crhis-cp/ai-mine/")
        if method == "HEAD":
            return (200 if path.removeprefix("blobs/") in self.blobs else 404), {}, b""
        if method == "POST":
            return 202, {"Location": "/v2/crhis-cp/ai-mine/blobs/upload/1?state=x"}, b""
        if path.startswith("blobs/upload/1?state=x&digest="):
            self.assertEqual("sha256:" + hashlib.sha256(body).hexdigest(), path.split("digest=")[1])
            self.blobs[path.split("digest=")[1]] = body
            return 201, {}, b""
        value = json.loads(body)
        self.assertEqual(headers["Content-Type"], value["mediaType"])
        for item in [value["config"], *value["layers"]]:
            self.assertEqual((len(self.blobs[item["digest"]]), base64.b64decode(item["data"])), (item["size"], self.blobs[item["digest"]]))
        self.manifests[path.removeprefix("manifests/")] = body
        return 201, {}, b""

    def fetch(self, tag):
        """The real parsing, with the network taken out."""
        if tag not in self.manifests:
            return None
        answers = [io.BytesIO(b'{"token":"t"}'), io.BytesIO(self.manifests[tag])]
        opener = mock.Mock(open=lambda *_, **__: contextlib.nullcontext(answers.pop(0)))
        with mock.patch.object(auto_update.urllib.request, "build_opener", return_value=opener):
            return REAL_FETCH(auto_update.Updater(root="/nowhere"), tag)

    def test_handed_over_and_read_back(self):
        offer.push("server-release", b"record", b"bundle", "who", "secret")
        self.assertEqual(self.fetch("server-release"), (b"record", b"bundle"))
        with self.assertRaises(Refused):
            offer.push("server-release", b"record", b"bundle", "who", "wrong")
        with self.assertRaises(Refused):
            offer.push("server-release", b"x" * 50000, b"bundle", "who", "secret")

    def signed(self):
        """Signing and its check without Sigstore: whatever is handed over counts as signed."""
        return mock.patch.multiple(offer, sign=lambda value: (json.dumps(value).encode(), b"b"), check_signature=mock.DEFAULT)

    def revoke(self, sha=None, run_id=10, attempt=1, age=0):
        """As main() does it, `age` seconds ago; returns the record behind the tag."""
        environment = {"GITHUB_RUN_NUMBER": "1", "GITHUB_RUN_ATTEMPT": str(attempt), "GITHUB_RUN_ID": str(run_id)}
        head = subprocess.run(["git", "-C", str(offer.ROOT), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        with mock.patch.dict("os.environ", environment), mock.patch.object(offer.time, "time", lambda now=time.time(): now - age):
            offer.hand_over(offer.build_revocation(sha or head), "who", "secret")
        return json.loads(self.fetch("server-revoke")[0])

    def test_an_older_run_never_replaces_a_newer_one(self):
        with self.signed() as patched:
            self.revoke()
            self.assertEqual(patched["check_signature"].call_count, 1)
            for run_id, attempt in ((9, 5), (10, 1)):
                with self.assertRaises(Refused):
                    self.revoke(run_id=run_id, attempt=attempt)
            self.assertEqual(self.revoke(attempt=2)["attempt"], 2)
        self.assertEqual(sorted(self.manifests), ["server-revoke"])

    def test_a_revocation_carries_the_earlier_ones_as_long_as_they_can_matter(self):
        with self.signed(), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.revoke(run_id=1, age=30 * 86400)["earlier"], [])
            self.assertEqual(self.revoke(run_id=2, age=3 * 86400)["earlier"], [], "every release signed before the first has run out")
            self.assertEqual([item["run_id"] for item in self.revoke(run_id=3, age=60)["earlier"]], [2])
            last = self.revoke(run_id=4)
            self.assertEqual([item["run_id"] for item in last["earlier"]], [2, 3])
            self.assertEqual(auto_update.parse_record(json.dumps(last).encode(), "revoke"), last)
            for rubbish in (b"{}", b"not JSON"):  # What someone else put there must not stop an emergency.
                offer.push("server-revoke", rubbish, b"b", "who", "secret")
                self.assertEqual(self.revoke(run_id=1)["earlier"], [])
            self.manifests["server-revoke"] = b'{"layers": []}'
            self.assertEqual(self.revoke(run_id=1)["earlier"], [])
            for sha in ("f" * 40, "abc"):
                with self.assertRaises(Refused):
                    self.revoke(sha=sha)

    def test_nothing_is_handed_over_unless_the_servers_own_check_accepts_it(self):
        with mock.patch.object(offer, "sign", lambda value: (json.dumps(value).encode(), b"{}")), self.assertRaises(Refused):
            self.revoke()
        self.assertEqual(self.manifests, {})


REAL_FETCH = auto_update.Updater.fetch


class WatchTests(unittest.TestCase):
    OLD, NEW = "a" * 40, "b" * 40

    def follow(self, *periods, hours=5):
        """periods: (minutes, what the site answers); the last one goes on."""
        self.time, said = 0.0, []

        def look():
            left = self.time / 60
            for minutes, answer in periods:
                if left < minutes:
                    break
                left -= minutes
            return None if answer is None else {"release": answer[0], **({"update": dict(zip(("phase", "reason", "candidate"), answer[1:]))} if len(answer) > 1 else {})}

        def sleep(seconds):
            self.time += seconds
        offer.follow(self.OLD, self.NEW, hours, look=look, clock=lambda: self.time, sleep=sleep, say=said.append)
        return said

    def fails(self, words, *periods, before=None, **options):
        with self.assertRaises(Refused) as caught:
            self.follow(*periods, **options)
        self.assertIn(words, str(caught.exception))
        if before:
            self.assertLess(self.time, before * 60)

    def test_it_ends_well_only_after_twenty_quiet_minutes(self):
        old, new = ("a" * 12,), ("b" * 12,)
        said = self.follow((70, old), (3, None), (0, new))
        self.assertEqual(self.time, (73 + 20) * 60)
        self.assertEqual(len(said), 2, "said once per change")
        self.fails("又退回了", (70, old), (9, new), (0, old))
        self.fails("既不是旧版", (5, ("c" * 12,)))
        self.fails("没有正常回答", (70, old), (4, new), (0, None), before=95)
        self.fails("还是", (0, old))

    def test_a_server_that_waits_for_a_person_is_said_early(self):
        for reason, words in offer.STUCK.items():
            self.fails(words, (60, ("a" * 12, "blocked", reason)), before=20)
        self.follow((40, ("a" * 12, "blocked", "failed", "c" * 12)), (10, ("a" * 12, "waiting", None, "b" * 12)), (0, ("b" * 12,)))
        self.follow((10, ("a" * 12, "blocked", "paused")), (30, ("a" * 12, "waiting", None)), (10, ("a" * 12, "blocked", "disk")), (0, ("b" * 12,)))


if __name__ == "__main__":
    unittest.main()
