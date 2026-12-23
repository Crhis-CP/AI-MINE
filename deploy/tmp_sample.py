"""Temporary (this branch only): one sample signed for real, read back from the registry and taken away again."""
import base64
import json
import os
from pathlib import Path
import sys
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
import auto_update
import release_offer as offer

sha = os.environ["GITHUB_SHA"]
file = "0" * 64
record = {**offer.run_identity("release", sha, 7 * 86400), "basis": "0" * 40,
          "image": {"digest": "sha256:" + file, "config": "sha256:" + file, "compressed_bytes": 1, "unpacked_bytes": 1},
          "host": {"docker-compose.yml": file, "deploy/Caddyfile": file}, "tools": {name: file for name in auto_update.TOOLS}, "updater": 1,
          "selection": None, "migrations": [], "irreversible": [], "pages": ["/hot"], "review": auto_update.REPOSITORY + "/issues/348#issuecomment-1"}
auto_update.parse_record(json.dumps(record).encode(), "release")
raw, bundle = offer.sign(record)
given = json.dumps({name: base64.b64encode(value).decode() for name, value in
                    (("record", raw), ("bundle", bundle), ("root", (offer.HERE / "sigstore-root.json").read_bytes()))})
done = offer.subprocess.run(["node", str(offer.HERE / "verify-release.ts")], input=given, capture_output=True, text=True, timeout=120)
print(done.stdout, done.stderr[-2000:])
answer = json.loads(done.stdout.strip().splitlines()[-1])
assert answer["ok"] is True
print("media type in the bundle:", json.loads(bundle)["mediaType"], "| ours:", auto_update.BUNDLE_TYPE)
try:
    auto_update.check_claims(answer, raw, auto_update.parse_record(raw, "release"))
    raise SystemExit("a sample signed by another workflow was accepted")
except auto_update.Problem as error:
    print("refused as it should be:", error.code, error)
Path("signed.json").write_text(json.dumps({"record": base64.b64encode(raw).decode(), "bundle": base64.b64encode(bundle).decode()}, indent=1) + "\n")

# The registry takes a manifest that carries its files inside, and the server's own reader gets them back.
tag = "server-sample"
user, secret = os.environ["GITHUB_ACTOR"], os.environ["GITHUB_TOKEN"]
offer.push(tag, raw, bundle, user, secret)
found = auto_update.Updater(root="/nonexistent").fetch(tag)
print("read back the same:", found == (raw, bundle))
base = "https://api.github.com/users/Crhis-CP/packages/container/ai-mine/versions"
headers = {"Accept": "application/vnd.github+json"}
status, _, body = offer.ask(base + "?per_page=20", f"Bearer {secret}", headers=headers)
mine = [item["id"] for item in json.loads(body) if item["metadata"]["container"]["tags"] == [tag]] if status == 200 else []
print("list:", status, "sample versions:", mine)
for number in mine:
    print("deleted:", offer.ask(f"{base}/{number}", f"Bearer {secret}", "DELETE", headers=headers)[0])
assert found == (raw, bundle)

# The review comment can be read with the token a release job has.
print("comment readable:", offer.ask(f"{offer.API}/issues/comments/7973804416", f"Bearer {secret}", headers=headers)[0])
