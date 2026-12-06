#!/usr/bin/env bash
# Run from the operator checkout only after Owner approval.
set -Eeuo pipefail
umask 077
export LC_ALL=C
here=$(cd -- "$(dirname -- "$0")" && pwd)
sha=${1:-}
[[ $sha =~ ^[a-f0-9]{40}$ && ( $# == 1 || $# == 3 ) ]] || { echo 'Usage: release-one.sh SHA [--selection-confirmed-version VERSION]' >&2; exit 2; }
selection=${3:-}
if [[ $# == 3 ]]; then
  [[ $2 == --selection-confirmed-version && $selection =~ ^selection-score(-global)?(-shared(-standard)?)?@[0-9a-f]{10,64}\+weights@[0-9a-f]{10,64}$ ]] || { echo 'Invalid selection confirmation option or version' >&2; exit 2; }
fi
host=${AIMINE_SSH:?set the production SSH alias}
[[ $host =~ ^[A-Za-z0-9][A-Za-z0-9_.@-]*$ ]] || { echo 'Invalid SSH target' >&2; exit 2; }
ssh_opts=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)
# ssh, scp and rsync get no fd 9: a lingering ssh master (ControlPersist) must not keep this release's lock.
remote() { ssh "${ssh_opts[@]}" -- "$host" "$@" 9>&-; }
rsync_bin=${AIMINE_RSYNC:-rsync}
limit=${AIMINE_BWLIMIT:-2000}
[[ $limit =~ ^[1-9][0-9]{0,3}$ ]] && (( limit <= 2000 )) || { echo 'Expected 1–2000 KiB/s' >&2; exit 2; }
base=${AIMINE_PUBLIC_URL:-https://aiminingpolicy.com}
[[ $base =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo 'Expected an HTTPS public origin' >&2; exit 2; }
root=/opt/aimine-release-stage
slot=$root/channel-$sha
cache_root=${AIMINE_RELEASE_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/aimine-release}
local_dir=$cache_root/$sha
# One release-one.sh at a time on this machine (TASK-0773): calls for one commit share layers.json, proof.json and
# files/, and a second call could swap the run the first one chose. Taken before any shared file or the server is
# touched. The lock belongs to the open file (fd 9), so it ends with this process however it ends; a second call
# stops here, and may simply be run again once the first has finished. The file sits beside the release folders,
# whose names are commits, so release-cache.py passes it by.
mkdir -p "$cache_root"
exec 9>> "$cache_root/.release-one.lock"
python3 -c '
import fcntl, sys
try:
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit("Another release-one.sh is running on this machine; run this again once it has finished")
' || exit 1
mkdir -p "$local_dir"
# layers (TASK-0764): download only the image layers the cache lacks and send only those the server lacks; any
# failure falls back to the bundle. AIMINE_RELEASE_ROUTE=bundle goes straight to the bundle.
route=${AIMINE_RELEASE_ROUTE:-layers}
[[ $route == layers || $route == bundle ]] || { echo 'AIMINE_RELEASE_ROUTE is layers or bundle' >&2; exit 2; }
# No arrays that can be empty: macOS's Bash 3.2 treats an empty "${a[@]}" as unbound under set -u.
basis_opt=
if [[ -n ${AIMINE_BASIS_DIR:-} ]]; then
  [[ $AIMINE_BASIS_DIR =~ ^/opt/[A-Za-z0-9_./-]+$ && $AIMINE_BASIS_DIR != *..* ]] || { echo 'Invalid active-bundle directory' >&2; exit 2; }
  basis_opt="--basis $AIMINE_BASIS_DIR"
fi
# Success is said only at the very end: an exit 0 from anywhere earlier (whatever the shell) is turned into 1.
finished=
trap '[[ $? != 0 || -n $finished ]] || exit 1' EXIT
# Every transfer of this run is counted, from the first: the layers, then the bundle if it takes over.
fallback=
fetched=
layers_sent=0 layers_lost=0 layers_seconds=0 bundle_sent=0 bundle_lost=0 bundle_seconds=0 bundle_bytes=0 bundle_fetch_seconds=0
start=$SECONDS
phase=preview
trap 'printf "Release stopped in %s (exit %s)\n" "$phase" "$?" >&2' ERR
remote 'set -eu; ids=$(docker ps -aq --filter label=com.docker.compose.project=amp-preview --filter label=com.docker.compose.service=reader); if [ -n "$ids" ]; then docker rm -f $ids; fi'
phase=fetch
if [[ $route == layers ]]; then
  if python3 -B "$here/oci_cache.py" fetch "$sha" "$local_dir/registry" --cache "$cache_root" > "$local_dir/layers.json" 2> "$local_dir/layers.log"; then
    fetched=1
    read -r tree manifest source bytes run_id run_attempt < <(python3 - "$local_dir/layers.json" <<'PY'
import json,sys
p=json.load(open(sys.argv[1])); print(p['tree'], p['manifest_sha256'], p['source_sha256'], p['blob_bytes']+p['small_bytes'], p['run_id'], p['run_attempt'])
PY
)
    [[ $run_id =~ ^[0-9]+$ && $run_attempt =~ ^[0-9]+$ ]] || { echo 'Layer route chose no run' >&2; exit 1; }
  else
    route=bundle
    fallback="发布机取层：$(tail -n 1 "$local_dir/layers.log")"
  fi
fi
phase=transfer
tools=$(remote "umask 077; mktemp -d $root/channel-tools.XXXXXXXX")
[[ $tools =~ ^/opt/aimine-release-stage/channel-tools\.[a-zA-Z0-9]+$ ]] || { echo 'Unexpected remote tools directory' >&2; exit 1; }
# This private mktemp directory contains only tools and the verified source unpacked by this invocation.
cleanup_tools() {
  code=$?
  trap - EXIT
  [[ $code != 0 || -n $finished ]] || code=1
  remote "flock -w 15 /opt/aimine/.ops/release-channel.lock flock -w 15 /opt/aimine/.ops/release.lock rm -rf -- $tools" || { echo 'Could not remove this attempt’s temporary tools' >&2; exit 1; }
  exit "$code"
}
trap cleanup_tools EXIT
scp -q "${ssh_opts[@]}" "$here"/{release-transfer.py,release_artifact.py,release_capacity.py,release-cache.py,selection_env.py,oci_cache.py} "$host:$tools/" 9>&-
rsync_to() {
  "$rsync_bin" --partial-dir=.rsync-partial --timeout=120 --bwlimit="$limit" --stats --rsync-path='flock -n /opt/aimine/.ops/release.lock rsync' \
    -e "ssh ${ssh_opts[*]}" "$@" 9>&-
}
# Each rsync's output begins with a "## rsync" line. An interrupted rsync may print no totals: such runs are counted
# apart, and the byte sum stays a lower bound. Prints "bytes runs-without-totals".
sent_by() {
  awk '/^## rsync/ {runs++} /^Total bytes sent:/ {gsub(",", "", $4); n += $4; seen++} END {print n + 0, runs - seen}' "$1"
}
# Before any transfer: the server proves the protected history and prunes its layer cache, and the operator's cache
# follows the same history; on every attempt, whichever route it takes. Failure here only skips the pruning.
if remote "python3 -B $tools/oci_cache.py protect $sha" > "$local_dir/protect.json"; then
  python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["history"]))' "$local_dir/protect.json" |
    python3 -B "$here/release-cache.py" "$cache_root" "$sha" || echo 'Operator layer cache not pruned this time' >&2
else
  echo 'Layer caches not pruned this time' >&2
fi
# Called as a condition, so errexit is off inside: every step returns on failure itself.
layers_transfer() {
  why=准备
  remote "python3 -B $tools/oci_cache.py prepare $sha $basis_opt" < "$local_dir/layers.json" > "$local_dir/prepare.json" || return 1
  why=传小文件
  layers_start=$SECONDS
  echo '## rsync' >> "$local_dir/layers.stats"
  rsync_to --checksum -- "$local_dir/registry/"{source.tar.gz,verify-receipt.json,release-manifest.json,registry.json} "$host:$slot/files/" >> "$local_dir/layers.stats" || return 1
  why=传层
  # A file is named by its digest, so a name the server has already holds these bytes; verify hashes them anyway.
  python3 -c 'import json,sys; print("\n".join(b["digest"][7:] for b in json.load(open(sys.argv[1]))["blobs"]))' "$local_dir/layers.json" |
    { echo '## rsync'; rsync_to --ignore-existing --files-from=- -- "$cache_root/blobs/sha256/" "$host:$root/blobs/sha256/"; } >> "$local_dir/layers.stats" || return 1
  layers_seconds=$((SECONDS - layers_start))
  why=服务器核对
  remote "python3 -B $tools/oci_cache.py verify $sha $tree $manifest" || return 1
}
bundle_transfer() {
  phase=fetch
  local fetch_start=$SECONDS transfer_start
  # Once the layer route chose a run, the bundle is that run's: the same image the server reserved room for and the
  # registry will tag (TASK-0773). Without a choice, fetch-release.py applies the same rule.
  local bind=
  [[ -z $fetched ]] || bind="--run $run_id --attempt $run_attempt"
  python3 -B "$here/fetch-release.py" "$sha" "$local_dir/files" $bind > "$local_dir/proof.json"
  read -r tree manifest source bytes < <(python3 - "$local_dir" <<'PY'
import json,sys
from pathlib import Path
p=Path(sys.argv[1]); proof=json.loads((p/'proof.json').read_text())
print(proof['tree'], proof['manifest_sha256'], proof['source_sha256'], sum(f.stat().st_size for f in (p/'files').iterdir()))
PY
)
  bundle_fetch_seconds=$((SECONDS - fetch_start)) bundle_bytes=$bytes
  phase=transfer
  args="$sha $tree $manifest $bytes $basis_opt"
  remote "python3 -B $tools/release-transfer.py prepare $args"
  transfer_start=$SECONDS
  { echo '## rsync'; rsync_to --checksum --no-whole-file --copy-dest="$slot/basis" \
    -- "$local_dir/files/"{image.tar.gz,source.tar.gz,verify-receipt.json,release-manifest.json} "$host:$slot/files/"; } | tee "$local_dir/transfer.stats"
  bundle_seconds=$((SECONDS - transfer_start))
  grep -q '^Total bytes sent:' "$local_dir/transfer.stats" || { echo 'Missing rsync transfer count' >&2; exit 1; }
  read -r bundle_sent bundle_lost < <(sent_by "$local_dir/transfer.stats")
  remote "python3 -B $tools/release-transfer.py verify $args"
}
if [[ $route == layers ]]; then
  : > "$local_dir/layers.stats"
  layers_start=
  layers_transfer && ok=1 || ok=
  read -r layers_sent layers_lost < <(sent_by "$local_dir/layers.stats")  # counts even when a later step failed
  if [[ -z $ok ]]; then
    [[ -z $layers_start ]] || (( layers_seconds )) || layers_seconds=$((SECONDS - layers_start))
    route=bundle
    fallback="层传输（$why）"
  fi
fi
if [[ $route == bundle ]]; then
  bundle_transfer
fi
phase=deployment
deploy() {
remote "bash -s -- $slot $sha $source $manifest $tree $tools $selection" <<'REMOTE'
set -Eeuo pipefail
slot=$1; sha=$2; source=$3; manifest=$4; tree=$5; tools=$6
exec 8>>/opt/aimine/.ops/release-channel.lock
flock -n 8
ids=$(docker ps -aq --filter label=com.docker.compose.project=amp-preview --filter label=com.docker.compose.service=reader)
if [[ -n $ids ]]; then docker rm -f $ids; fi
# Only a failed import from the layer cache (TASK-0764) may be retried, with the bundle, without inspection.
for journal in /opt/aimine/.ops/release-"${sha:0:12}"-*.json; do
  [[ -e $journal ]] || continue
  python3 -c 'import json,sys; sys.exit(json.load(open(sys.argv[1])).get("phase") != "layer_import_failed")' "$journal" || {
    echo 'A deployment journal for this SHA already exists; inspect it before another release' >&2
    exit 1
  }
done
printf '%s  %s\n' "$source" "$slot/files/source.tar.gz" | sha256sum --check --status
tar -xzf "$slot/files/source.tar.gz" -C "$tools" --strip-components=1
confirmation=${7:-}
if [[ -z $confirmation ]]; then
  confirmation=$(python3 -B "$tools/selection_env.py" /opt/aimine/.env)
fi
set -- "$sha" "$slot/files/source.tar.gz" "$source" "$slot/files" "$manifest" "$tree"
if [[ -n $confirmation ]]; then
  set -- "$@" --selection-confirmed-version "$confirmation"
else
  diff -qr /opt/aimine/industry/prompts "$tools/industry/prompts" >/dev/null &&
    cmp -s /opt/aimine/industry/selection.ts "$tools/industry/selection.ts" &&
    cmp -s /opt/aimine/packages/backend/src/editorial/analysis-layout.ts "$tools/packages/backend/src/editorial/analysis-layout.ts" ||
    { echo 'Changed or unreadable scoring inputs require --selection-confirmed-version' >&2; exit 1; }
fi
bash "$tools/deploy/production-release.sh" "$@"
REMOTE
}
if [[ $route == layers ]]; then
  # 75: the server could not import from its layer cache; nothing live changed (see production-release.sh).
  deploy && code=0 || code=$?
  if (( code == 75 )); then
    route=bundle
    fallback="服务器从层缓存导入"
    bundle_transfer
    phase=deployment
    deploy
  elif (( code != 0 )); then
    printf 'Release stopped in deployment (exit %s)\n' "$code" >&2
    exit "$code"
  fi
else
  deploy
fi
phase=public-check
version=$(curl -fsS --max-time 30 "$base/api/health" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["ok"] is True and d["db"]=="ok"; print(d["release"])')
[[ $version == "${sha:0:12}" ]] || { echo 'Public version differs from the release' >&2; exit 1; }
remote "docker exec amp-web-1 node scripts/smoke.ts --base $base --private-base http://127.0.0.1:3000"
if [[ -n ${AIMINE_RELEASE_CHECK:-} ]]; then "$AIMINE_RELEASE_CHECK" "$sha" "$base"; fi
free=$(remote "python3 -c 'import os; s=os.statvfs(\"/opt/aimine\"); print(s.f_bavail*s.f_frsize)'")
[[ $free =~ ^[0-9]+$ ]] && (( free >= 8053063680 )) || { echo 'Release disk below 7.5 GiB' >&2; exit 1; }
phase=cache
protected=$(remote "flock -w 900 /opt/aimine/.ops/release.lock python3 -B $tools/release-cache.py $root $sha --ops /opt/aimine/.ops")
python3 -B "$here/release-cache.py" "$(dirname -- "$local_dir")" "$sha" <<< "$protected"
# The report reads JSON through heredoc scripts: no quoting inside quoting.
imported=$(remote "python3 - /opt/aimine/.ops/import-${sha:0:12}-" <<'PY' || echo '?'
import glob,json,sys
print(json.load(open(sorted(glob.glob(sys.argv[1] + "*.json"))[-1]))["seconds"])
PY
)
layers_plan=
[[ -z $fetched ]] || layers_plan=$local_dir/layers.json
how=$(python3 - "$route" "$fallback" "$layers_plan" "$imported" "$layers_sent" "$layers_seconds" \
  "$bundle_bytes" "$bundle_fetch_seconds" "$bundle_sent" "$bundle_seconds" "$((layers_lost + bundle_lost))" <<'PY'
import json,sys
route, fallback, plan, imported = sys.argv[1:5]
layers_sent, layers_seconds, bundle_bytes, bundle_fetch, bundle_sent, bundle_seconds, lost = map(int, sys.argv[5:])
parts = []
if plan:
    p = json.load(open(plan))
    parts.append(f"发布机取层 {p['downloaded_bytes']} 字节（含小制品 {p['artifact_bytes']}；新下 {p['downloaded_blobs']} 层，"
                 f"已缓存 {p['cached_blobs']} 层）{p['seconds']} 秒，整包为 {p['bundle_bytes']} 字节")
if route == "bundle":
    parts.append(f"发布机取整包 {bundle_bytes} 字节 {bundle_fetch} 秒")
split = f"（层路线 {layers_sent}，整包 {bundle_sent}）" if layers_sent and bundle_sent else ""
lower = f"以上，另有 {lost} 次传输中断、没有统计" if lost else ""
parts.append(f"传给服务器共 {layers_sent + bundle_sent} 字节{lower}{split}，{layers_seconds + bundle_seconds} 秒；服务器导入 {imported} 秒")
head = "层缓存" if route == "layers" else "整包" + (f"（层缓存未用：{fallback}）" if fallback else "")
print(head + "：" + "；".join(parts))
PY
)
finished=1
printf '已发布 %s，公网版本与冒烟核对通过。\n%s\n%s。历时 %s 秒，发布后可用 %s 字节；下一步由 Owner 核对读者效果。\n' \
  "$version" "${AIMINE_READER_CHANGE:-读者变化见本次发布说明。}" "$how" "$((SECONDS - start))" "$free"
