"""What is signed for the server, and what never is (TASK-1051). No network, Docker or registry."""
import base64
import contextlib
import datetime as dt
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
    def test_what_the_previous_program_could_trip_over(self):
        for sql in ("DROP TABLE a;", "drop  table if exists a", "ALTER TABLE a DROP COLUMN b;", "ALTER TABLE a DROP b;", "ALTER TABLE a DROP IF EXISTS b CASCADE;", "TRUNCATE a;",
                    "DELETE FROM a WHERE b;", "WITH x AS (DELETE FROM a RETURNING 1) SELECT 1;", "MERGE INTO a USING b ON a.c=b.c WHEN MATCHED THEN DELETE;",
                    "ALTER TABLE a RENAME TO b;", "ALTER TABLE a RENAME COLUMN b TO c;", "ALTER TABLE a ALTER COLUMN b TYPE bigint;", "ALTER TABLE a ALTER b SET DATA TYPE bigint;",
                    'ALTER TABLE a ALTER COLUMN "b c" TYPE bigint;', "ALTER TABLE a ALTER COLUMN/**/b/**/TYPE bigint;", "ALTER TYPE a ALTER ATTRIBUTE b TYPE bigint;",
                    "ALTER TABLE a ALTER COLUMN b SET NOT NULL;", "ALTER TABLE a ALTER b DROP DEFAULT;", "ALTER TABLE a DETACH PARTITION b;", "ALTER TABLE a SET SCHEMA b;",
                    "ALTER TABLE a ADD COLUMN b text NOT NULL;", "ALTER TABLE a ADD b text NOT NULL;", "ALTER TABLE a ADD COLUMN b int PRIMARY KEY;",
                    "ALTER TABLE a ADD COLUMN c int DEFAULT 1, ADD COLUMN b text NOT NULL;", "ALTER TABLE a ADD COLUMN IF NOT EXISTS b text CHECK (b <> '') NOT NULL;",
                    "ALTER TABLE a ALTER b DROP IDENTITY;", "ALTER TABLE a ALTER COLUMN b DROP EXPRESSION IF EXISTS;",
                    # Columns named like something that may go, and a default that is only a word in a check.
                    "ALTER TABLE a DROP policy;", "ALTER TABLE a DROP rule CASCADE;", "ALTER TABLE a DROP index, DROP trigger;",
                    "ALTER TABLE a ADD COLUMN b text NOT NULL CHECK (b <> 'default');", "ALTER TABLE a ADD COLUMN b text CHECK (b <> 'default') NOT NULL;",
                    "ALTER TABLE a ADD COLUMN b text NOT NULL CHECK (b IN ('site-default-model', 'user'));", 'ALTER TABLE a ADD COLUMN "default" boolean NOT NULL;',
                    "DO $$ BEGIN EXECUTE 'ALTER TABLE a ADD COLUMN b text NOT NULL CHECK (b <> ''default'')'; END $$;",
                    *(f"DROP {kind} a;" for kind in ("VIEW", "FUNCTION", "PROCEDURE", "ROUTINE", "DOMAIN", "AGGREGATE", "TYPE", "SCHEMA", "SEQUENCE", "OWNED BY")),
                    # Hidden in a string or a body, or behind a string that looks like the start of a comment.
                    "DO $$ BEGIN EXECUTE 'DROP TABLE a'; END $$;", "DO $x$ BEGIN -- it's\n EXECUTE $y$ DROP TABLE a $y$; END $x$;", "SELECT 'image/*'; DROP TABLE a; SELECT '*/*';",
                    "SELECT length('--'); DROP TABLE a;", "SELECT 'it''s --'; DROP TABLE a;", "SELECT E'\\'--'; DROP TABLE a;", 'COMMENT ON COLUMN a."--b" IS \'\'; DROP TABLE a;',
                    "/* a /* b */ c */ DROP TABLE a;", "SELECT $$ it's $$; DROP TABLE a; -- '"):
            self.assertTrue(offer.cannot_be_undone(sql), sql)

    def test_what_only_adds_or_is_for_the_review_to_judge(self):
        for sql in ("CREATE TABLE a (b text NOT NULL, c int NOT NULL DEFAULT 1);", "ALTER TABLE a ADD COLUMN b text;", "ALTER TABLE a ADD COLUMN b int NOT NULL DEFAULT 0;",
                    "ALTER TABLE a ADD b int NOT NULL DEFAULT 0;", "ALTER TABLE a ADD COLUMN b int DEFAULT 0 NOT NULL;", "ALTER TABLE a ADD COLUMN b text; CREATE TABLE c (d int NOT NULL);",
                    "ALTER TABLE a ADD COLUMN b text, ADD CONSTRAINT c CHECK (b IS NOT NULL OR d);", "ALTER TABLE a ADD PRIMARY KEY (b);", "ALTER TABLE a DROP CONSTRAINT IF EXISTS b;",
                    "ALTER TABLE a ALTER b DROP NOT NULL;", "DROP INDEX a;", "DROP INDEX CONCURRENTLY IF EXISTS a;",
                    "DROP POLICY b ON a;", "DROP POLICY IF EXISTS b ON a;", "DROP TRIGGER b ON a;", 'DROP RULE "b" ON a;', "ALTER TABLE a ADD COLUMN b text NOT NULL DEFAULT 'default';",
                    "CREATE TABLE a (b int REFERENCES c ON DELETE CASCADE);",
                    "CREATE TRIGGER a BEFORE UPDATE OR DELETE ON b FOR EACH ROW EXECUTE FUNCTION c();", "ALTER TYPE a ADD VALUE 'b';", "UPDATE a SET b=1;",
                    "CREATE INDEX a ON b(c); -- DROP TABLE a", "/* DELETE FROM a */ CREATE INDEX a ON b(c);", "/* a /* b */ DROP TABLE a; */ SELECT 1;",
                    "DO $$ BEGIN -- don't DROP TABLE a\n PERFORM 1; END $$;", "COMMENT ON TABLE a IS 'x';"):
            self.assertFalse(offer.cannot_be_undone(sql), sql)


class RecordTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.git("init", "-q", "-b", "main")
        for name in ("docker-compose.yml", "deploy/Caddyfile", *(f"deploy/{tool}" for tool in auto_update.TOOLS)):
            self.write(name, name)
        self.write("database/migrations/0001_a.sql", "CREATE TABLE a(b int);")
        self.library("12.34.0")
        self.basis = self.commit()
        self.write("database/migrations/0002_b.sql", "ALTER TABLE a ADD COLUMN c int;")
        self.write("modules/x/migrations/2026_c.sql", "UPDATE a SET c=1;")
        self.write("modules/x/readme.md", "not a migration")
        self.sha = self.commit()
        self.comment = {"user": {"id": OWNER}, "issue_url": offer.API + "/issues/348", "body": self.review(self.sha, "0002_b.sql 只加列。2026_c.sql 回填，旧版不受影响。")}
        self.live = {"ok": True, "release": self.basis[:12]}
        environment = {"GITHUB_RUN_NUMBER": "7", "GITHUB_RUN_ATTEMPT": "2", "GITHUB_RUN_ID": "991"}
        for patch in (mock.patch.object(offer, "ROOT", self.root), mock.patch.object(offer, "live_release", lambda: self.live), mock.patch.dict("os.environ", environment),
                      mock.patch.object(offer, "ask", lambda url, *_, **__: (200 if url.endswith("/comments/77") else 404, {}, json.dumps(self.comment).encode()))):
            patch.start()
            self.addCleanup(patch.stop)

    def review(self, sha, text=""):
        return f"[Codex→Claude]\r\n\r\n**整体审查通过** `{self.basis[:12]}..{sha[:12]}`\r\n\r\n没有 P0/P1。{text}"

    def library(self, version, **further):
        copies = {"node_modules/pg-boss": version, **{f"packages/{name}/node_modules/pg-boss": other for name, other in further.items()}}
        self.write("package-lock.json", json.dumps({"packages": {name: {"version": value} for name, value in copies.items()}}))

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

    def refused(self, words, call=None, **options):
        with self.assertRaises((Refused, auto_update.Problem)) as caught:
            (call or self.build)(**options)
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
        self.live, self.comment["user"] = None, {"id": 1}
        self.refused("不是仓库所有者")
        self.comment["user"] = {"id": OWNER}
        said, ends, changes = self.comment["body"], f"{self.basis[:12]}..{self.sha[:12]}", ["0002_b.sql", "modules/x/migrations/2026_c.sql"]
        for change, words in (({"issue_url": offer.API + "/issues/349"}, "不在 #348"),
                              ({"body": said.replace(self.basis[:12], "0" * 12)}, "没有读到单独一行"),
                              ({"body": said.replace("0002_b.sql", "")}, "还缺：0002_b.sql"), ({"body": said.replace("2026_c.sql", "")}, "还缺：modules/x/migrations/2026_c.sql"),
                              *(({"body": f"{text}\n0002_b.sql 2026_c.sql"}, "没有读到单独一行") for text in (
                                  f"整体审查 {ends}：不通过，有两处 P0，不要发布。", f"整体审查通过 {ends} 的前提是先改 0002_b.sql", f"请审 {ends}，通过就写“整体审查通过 {ends}”",
                                  *(f"请审完写：\n{before}整体审查通过 {ends}{after}" for before, after in (
                                      ("```\n", "\n```"), ("~~~text\n", "\n~~~"), ("````\n```\n```\n", "\n````"), ("```\n~~~\n", "\n```"), ("```\n", ""),
                                      ("- ```\n  ", "\n  ```"), ("\n    ", ""), ("\n\t", ""), ("<!--\n", "\n-->"), ("<!--\n", ""),
                                      ("```git diff a..b```\n```\n", "\n```"), ("```", "```"))),
                                  f"> 整体审查通过 {ends}", ""))):
            before, self.comment = self.comment, {**self.comment, **change}
            self.refused(words, lambda: offer.check_review(REVIEW, self.basis, self.sha, changes, None))
            self.comment = before
        self.comment["body"] = f"```\n整体审查通过 <旧>..<新>\n```\n```git diff a..b```\n整体审查通过 {ends}\n\n<!-- x -->0002_b.sql 2026_c.sql"
        self.build()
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
        self.library("12.35.0")  # pg-boss changes its own tables when the new worker starts.
        sha, library = self.commit(), "pg-boss 12.34.0 > 12.35.0"
        self.comment["body"] = self.review(sha, "0002_b.sql 2026_c.sql")
        self.refused(f"还缺：0003_d.sql、{library}", sha=sha)
        self.comment["body"] += f" 0003_d.sql {library}"
        record = self.build(sha=sha)
        self.assertEqual((record["irreversible"], record["migrations"]), (["0003_d.sql", library], ["0002_b.sql", "0003_d.sql", "modules/x/migrations/2026_c.sql"]))
        self.assertIn("服务器会等人确认", self.said)

    def test_another_copy_of_the_queue_library_counts_as_well(self):
        self.library("12.34.0", backend="12.35.0")
        sha = self.commit()
        self.comment["body"] = self.review(sha, "0002_b.sql 2026_c.sql")
        self.refused("还缺：pg-boss 12.34.0 > 12.34.0 and 12.35.0", sha=sha)
        self.library("12.35.0", backend="12.34.0")
        self.assertEqual(offer.database_changes(sha, self.commit())[1], ["pg-boss 12.34.0 and 12.35.0 > 12.35.0 and 12.34.0"], "which copy is which matters")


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
        answers = [b'{"token":"t"}', self.manifests[tag]]
        opener = mock.Mock(open=lambda *_, **__: contextlib.nullcontext(mock.Mock(headers={}, read1=io.BytesIO(answers.pop(0)).read1)))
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
                with self.assertRaises(Refused) as caught:
                    self.revoke(run_id=run_id, attempt=attempt)
                self.assertIn("若还没有作废，重新触发一次", str(caught.exception), "two within seconds can overtake each other")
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

    def release(self, sha, run_id):
        return {"kind": "release", "sha": sha, "run_id": run_id, "attempt": 1}

    def test_a_release_that_was_taken_back_before_it_was_signed_is_not_offered(self):
        head = subprocess.run(["git", "-C", str(offer.ROOT), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        with self.signed(), contextlib.redirect_stdout(io.StringIO()):
            self.revoke(run_id=101)
            self.revoke(sha=head, run_id=102)
            with self.assertRaises(Refused) as caught:
                offer.hand_over(self.release(head, 100), "who", "secret")
            self.assertIn("已经作废（运行 102）", str(caught.exception))
            self.assertNotIn("server-release", self.manifests)
            self.assertTrue(offer.hand_over(self.release(head, 103), "who", "secret"), "signed anew afterwards, on purpose")

    def test_what_was_offered_counts_as_offered_when_it_cannot_be_read_back(self):
        """Otherwise the job would end red, and nobody would watch a release that the server installs all the same."""
        away = auto_update.Problem("unreachable", "暂时读不到发布指令")
        answers = [None, None, *[away] * 6, None, None, away, (b"another", b"b"), *[away] * 4]
        with self.signed(), mock.patch.object(auto_update.Updater, "fetch", mock.Mock(side_effect=answers)):
            self.assertFalse(offer.hand_over(self.release("b" * 40, 100), "who", "secret"))
            self.assertFalse(offer.hand_over(self.release("b" * 40, 100), "who", "secret"))
        self.assertIn("server-release", self.manifests)
        environment = {"GITHUB_ACTOR": "who", "GITHUB_TOKEN": "secret", "RELEASE_SHA": "b" * 40, "BASIS": "a" * 40, "GITHUB_STEP_SUMMARY": ""}
        for command, ends in (("offer", 0), ("revoke", 1)):
            with mock.patch.dict("os.environ", environment), mock.patch("sys.argv", ["x", command, *(["--registry", "."] if command == "offer" else [])]), \
                    mock.patch.multiple(offer, build_record=mock.DEFAULT, build_revocation=mock.DEFAULT, hand_over=lambda *_: False), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(offer.main(), ends, command)
            self.assertIn("没能读回来", output.getvalue())

    def test_a_lost_answer_is_settled_by_reading_back(self):
        lost = (("b" * 40, True, None), ("c" * 40, False, None), ("d" * 40, True, 502), ("e" * 40, False, 504))  # Whether the registry had taken it, and what came back.
        for run_id, (sha, taken, answer) in enumerate(lost, 100):
            def ask(url, *args, **options):
                if "/manifests/" not in url:
                    return self.ask(url, *args, **options)
                if taken:
                    self.ask(url, *args, **options)
                if answer:
                    return answer, {}, b""
                raise ConnectionResetError("reset by peer")
            with self.signed(), mock.patch.object(offer, "ask", ask), contextlib.redirect_stdout(io.StringIO()):
                if taken:
                    self.assertTrue(offer.hand_over(self.release(sha, run_id), "who", "secret"))
                else:
                    with self.assertRaises(Refused) as caught:
                        offer.hand_over(self.release(sha, run_id), "who", "secret")
                    self.assertIn("重跑失败的作业", str(caught.exception))
        self.assertEqual(json.loads(self.fetch("server-release")[0])["sha"], "d" * 40)

    def test_a_connection_or_a_command_that_fails_is_said_in_one_line(self):
        for error in (ConnectionResetError("reset by peer"), offer.http.client.IncompleteRead(b""), subprocess.TimeoutExpired("node", 300)):
            with mock.patch.dict("os.environ", {"GITHUB_STEP_SUMMARY": ""}), mock.patch("sys.argv", ["x", "revoke"]), \
                    mock.patch.object(offer, "build_revocation", mock.Mock(side_effect=error)), contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(offer.main(), 1)
            self.assertRegex(output.getvalue(), r"^::error::[^\n]+重跑失败的作业”\n$")

    def test_nothing_is_handed_over_unless_the_servers_own_check_accepts_it(self):
        with mock.patch.object(offer, "sign", lambda value: (json.dumps(value).encode(), b"{}")), self.assertRaises(Refused):
            self.revoke()
        self.assertEqual(self.manifests, {})


REAL_FETCH = auto_update.Updater.fetch


class WatchTests(unittest.TestCase):
    OLD, NEW = "a" * 40, "b" * 40

    def follow(self, *periods, hours=4):
        """periods: (minutes, what the site answers); the last one goes on. An answer's last part is the minute the server spoke last."""
        self.time, said = 0.0, []

        def look():
            left = self.time / 60
            for minutes, answer in periods:
                if left < minutes:
                    break
                left -= minutes
            update = answer and dict(zip(("phase", "reason", "candidate", "at"), answer[1:]))
            if update and "at" in update:
                update["at"] = dt.datetime.fromtimestamp(self.time if update["at"] is None else update["at"] * 60, dt.timezone.utc).isoformat()
            return answer and {"release": answer[0], **({"update": update} if update else {})}

        def sleep(seconds):
            self.time += seconds
        offer.follow(self.OLD, self.NEW, hours, look=look, clock=lambda: self.time, sleep=sleep, say=said.append, now=lambda: self.time)
        return said

    def fails(self, words, *periods, before=None, **options):
        with self.assertRaises(Refused) as caught:
            self.follow(*periods, **options)
        self.assertIn(words, str(caught.exception))
        if before:
            self.assertLess(self.time, before * 60)

    def test_it_ends_well_only_when_the_server_no_longer_goes_back(self):
        old, new, watched, done = ("a" * 12,), ("b" * 12,), ("b" * 12, "observing", None, "b" * 12), ("b" * 12, "idle", "current", None)
        for periods, minutes in (([(70, old), (0, new)], 70 + 60),  # Nothing is heard from the server: longer than it can take.
                                 ([(70, old), (16, watched), (0, done)], 70 + 20), ([(70, old), (44, watched), (0, done)], 70 + 44),
                                 ([(70, old), (10, new), (3, None), (0, new)], 70 + 60),
                                 ([(70, old), (10, new), (12, None), (0, new)], 70 + 22 + 60),  # Away for that long, it starts again.
                                 ([(235, old), (0, new)], 235 + 60)):  # The limit is for the old version.
            self.follow(*periods)
            self.assertEqual(self.time, minutes * 60, periods)
        self.assertEqual(len(self.follow((70, old), (3, None), (0, new))), 2, "said once per change")
        for minutes in (9, 30, 55):
            self.fails("又退回了", (70, old), (minutes, watched), (0, old))
        self.fails("还没有说盯完", (70, old), (0, watched), before=70 + 77)
        self.fails("没有收拾完", (70, old), (3, watched), (0, ("b" * 12, "error", None, "b" * 12)), before=70 + 20)
        self.fails("既不是旧版", (5, ("c" * 12,)))
        self.fails("没有正常回答", (70, old), (4, new), (0, None), before=95)
        self.fails("线上还是", (0, old))

    def test_a_server_that_waits_for_a_person_is_said_early(self):
        for reason, words in offer.STUCK.items():
            answer = {"error": ("error", None), "stale": ("stale", "current", "c" * 12), "handover": ("paused", "handover")}.get(reason, ("blocked", reason))
            self.fails(words, (60, ("a" * 12, *answer)), before=20)
        self.fails("原因代号 something", (60, ("a" * 12, "blocked", "something")), before=20)
        waits = [(5, ("a" * 12, "blocked", reason)) for reason in offer.PATIENT]
        self.follow((40, ("a" * 12, "blocked", "failed", "c" * 12)), *waits, (30, ("a" * 12, "blocked", "retry", "b" * 12)), (0, ("b" * 12,)))
        self.follow((10, ("a" * 12, "blocked", "paused")), (30, ("a" * 12, "waiting", None)), (10, ("a" * 12, "blocked", "disk")), (0, ("b" * 12,)))

    def test_an_updater_that_died_at_work_is_said_early(self):
        old, new = "a" * 12, "b" * 12
        self.fails("没有动静", (10, (old,)), (0, (old, "installing", None, new, 10)), before=10 + 30 + 17)
        self.follow((90, (old, "installing", None, new, None)), (15, (new, "observing", None, new, None)), (0, (new, "idle", "current", None, None)))  # Slow, but it speaks.

    def test_whatever_the_public_site_answers_is_an_answer_or_none(self):
        good = {"ok": True, "release": "b" * 12, "update": None}
        for body, expected in ((json.dumps(good), good), ("[]", None), ("7", None), ('{"ok": true, "release": 7}', None), ("<html>", None), (json.dumps({**good, "ok": 1}), None)):
            with mock.patch.object(offer, "ask", lambda *_, **__: (200, {}, body.encode())):
                self.assertEqual(offer.live_release(tries=1), expected)
        for error in (offer.http.client.IncompleteRead(b""), ConnectionResetError(), TimeoutError(), offer.urllib.error.URLError("x")):
            with mock.patch.object(offer, "ask", mock.Mock(side_effect=error)):
                self.assertIsNone(offer.live_release(tries=2, pause=0))


if __name__ == "__main__":
    unittest.main()
