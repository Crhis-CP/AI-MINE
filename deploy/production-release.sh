#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
RELEASE_MODE=release
RELEASE_SELECTION_CONFIRMED_VERSION=
RELEASE_SELECTION_BEFORE=
RELEASE_RECOVERY_DIR=
if [[ ${1:-} == --recover ]]; then
  [[ $# == 3 ]] || exit 2
  RELEASE_MODE=recover
  RELEASE_SHA=${2:?exact running candidate SHA required}
  RELEASE_RECOVERY_DIR=${3:?matching recovery directory required}
else
  RELEASE_SHA=${1:?exact verified SHA required}
  RELEASE_ARCHIVE=${2:?archive path required}
  RELEASE_ARCHIVE_HASH=${3:?archive hash required}
  RELEASE_BUNDLE=${4:?verified artifact directory required}
  RELEASE_MANIFEST_HASH=${5:?independently checked manifest hash required}
  RELEASE_TREE=${6:?verified source tree required}
  [[ $RELEASE_ARCHIVE_HASH =~ ^[0-9a-f]{64}$ && $RELEASE_MANIFEST_HASH =~ ^[0-9a-f]{64}$ && $RELEASE_TREE =~ ^[0-9a-f]{40}$ ]] || exit 1
  if [[ $# != 6 ]]; then
    [[ $# == 8 && $7 == --selection-confirmed-version ]] || exit 2
    RELEASE_SELECTION_CONFIRMED_VERSION=$8
    [[ $8 =~ ^selection-score(-global)?(-shared(-standard)?)?@[0-9a-f]{10,64}\+weights@[0-9a-f]{10,64}$ ]] || exit 2
  fi
fi
[[ $RELEASE_SHA =~ ^[0-9a-f]{40}$ ]] || exit 1
RELEASE_TOOLS=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
RELEASE_ID=${RELEASE_SHA:0:12}
RELEASE_ATTEMPT=$(date -u +%Y%m%dT%H%M%S%N)
# Deployment locations and the public host (DEC-78 open-source deployability). The defaults are the
# reference production values; another deployment sets these in the release environment.
AIMINE_ROOT=${AIMINE_ROOT:-/opt/aimine}
AIMINE_BACKUP_ROOT=${AIMINE_BACKUP_ROOT:-/opt/aimine-backup}
AIMINE_STAGE_ROOT=${AIMINE_STAGE_ROOT:-/opt/aimine-release-stage}
AIMINE_HOST=${AIMINE_HOST:-aiminingpolicy.com}
RELEASE_ROOT=$AIMINE_ROOT
RELEASE_BACKUP=$AIMINE_BACKUP_ROOT/release-$RELEASE_ID-$RELEASE_ATTEMPT
RELEASE_STAGE=$AIMINE_STAGE_ROOT/$RELEASE_ID-$RELEASE_ATTEMPT
RELEASE_JOURNAL=$RELEASE_ROOT/.ops/release-$RELEASE_ID-$RELEASE_ATTEMPT.json
RELEASE_PREVIOUS_HEALTH=$RELEASE_ROOT/.ops/previous-health-$RELEASE_ID-$RELEASE_ATTEMPT.json
RELEASE_IMAGE=amp-release:$RELEASE_ID
RELEASE_OLD_IMAGE=
RELEASE_OLD_TAG=
RELEASE_OLD_VERSION=
RELEASE_STOPPED=0
RELEASE_SWITCHED=0
RELEASE_CADDY_CHANGED=0
RELEASE_MONITOR=
RELEASE_QUALITY_GATE=$RELEASE_ROOT/.ops/release-quality-gate.json
RELEASE_CURRENT_APIS=()
RELEASE_OLD_APIS=()
RELEASE_PHASE=preflight
if [[ $RELEASE_MODE == recover ]]; then
  RELEASE_BACKUP=$RELEASE_RECOVERY_DIR
  RELEASE_JOURNAL=$RELEASE_ROOT/.ops/recovery-$RELEASE_ID-$RELEASE_ATTEMPT.json
fi
[[ -f $RELEASE_ROOT/.ops/release.lock && ! -L $RELEASE_ROOT/.ops/release.lock ]]
exec 9>>"$RELEASE_ROOT/.ops/release.lock"
flock -w 5 9
cd "$RELEASE_ROOT"
persistent_bytes() {
  docker exec amp-worker-1 node --input-type=module -e '
    import {lstat,readdir} from "node:fs/promises";
    import path from "node:path";
    async function size(file) {
      const item=await lstat(file);
      if(item.isDirectory()) { let n=1024; for(const name of await readdir(file))n+=await size(path.join(file,name)); return n; }
      return item.size+1024;
    }
    let n=0;
    for(const file of ["/data/uploads","/data/site/release-notes.json","/data/site/release-notes.json.announcements.json"]) {
      try { n+=await size(file); } catch(error) { if(error.code!=="ENOENT")throw error; }
    }
    console.log(n);
  '
}
phase() {
  RELEASE_PHASE=$1
  python3 - "$RELEASE_JOURNAL" "$RELEASE_SHA" "$RELEASE_PHASE" "$RELEASE_IMAGE" "$RELEASE_BACKUP" <<'PYJ'
import json,os,sys,datetime
p,sha,phase,image,backup=sys.argv[1:]
x={'sha':sha,'phase':phase,'image':image,'backup':backup,'at':datetime.datetime.now(datetime.timezone.utc).isoformat()}
with open(p+'.tmp','w') as f:json.dump(x,f)
os.replace(p+'.tmp',p)
with open(p+'.jsonl','a') as f:f.write(json.dumps(x)+'\n')
print(json.dumps(x),flush=True)
PYJ
}
dc() { docker compose --project-name amp --env-file "$RELEASE_ROOT/.env" -f "$RELEASE_ROOT/docker-compose.yml" "$@"; }
require_monitor() {
  for attempt in $(seq 1 20); do
    kill -0 "$RELEASE_MONITOR" 2>/dev/null || return 1
    [[ -s $RELEASE_BACKUP/resource-samples.jsonl ]] && return 0
    sleep 0.1
  done
  printf '%s\n' 'Release resource sampling did not start' >&2
  return 1
}
reuse_identical_program() {
  local first=$1 archive=$2
  if [[ $first != "$archive" ]] && cmp -s "$first" "$archive"; then
    # Keep every role path; only a newly created, byte-identical duplicate becomes a hard link.
    ln "$first" "$archive.link"
    mv "$archive.link" "$archive"
  fi
}
# Read names only; never render interpolated Compose configuration or secrets.
read_api_topology() {
  local configured service single=0 public=0 private=0
  configured=$(dc config --services) || return 1
  while IFS= read -r service; do
    case "$service" in
      api) single=1 ;;
      public-api) public=1 ;;
      private-api) private=1 ;;
    esac
  done <<< "$configured"
  if [[ $single == 1 && $public == 0 && $private == 0 ]]; then
    RELEASE_CURRENT_APIS=(api)
  elif [[ $single == 0 && $public == 1 && $private == 1 ]]; then
    RELEASE_CURRENT_APIS=(public-api private-api)
  else
    printf '%s\n' 'Incomplete or mixed API topology; release stopped' >&2
    return 1
  fi
}
stop_api_containers() {
  local role containers
  containers=$(docker ps -a --format '{{.Names}}') || return 1
  for role in api public-api private-api web; do
    if [[ $'\n'"$containers"$'\n' == *$'\n'"amp-$role-1"$'\n'* ]]; then
      docker stop -t 15 "amp-$role-1" >/dev/null || return 1
    fi
  done
}
set_value() {
  python3 - "$RELEASE_ROOT/.env" "$1" "$2" <<'PYE'
import os,re,sys
from pathlib import Path
p=Path(sys.argv[1]); key,value=sys.argv[2:]
assert key in {'APP_IMAGE','AMP_RELEASE','DB_BACKUP_LOCAL_ENABLED','SELECTION_CONFIRMED_VERSION'}
stat=p.stat(); lines=p.read_text().splitlines()
if key=='SELECTION_CONFIRMED_VERSION':
    pattern=re.compile(r'^\s*(?:export\s+)?SELECTION_CONFIRMED_VERSION\b')
    assert sum(bool(pattern.match(line)) for line in lines)<=1, 'Ambiguous selection confirmation'
    lines=[line for line in lines if not pattern.match(line)]
else:lines=[line for line in lines if not line.startswith(key+'=')]
t=p.with_name(p.name+'.release-tmp');t.write_text('\n'.join([*lines,key+'='+value])+'\n')
os.chmod(t,stat.st_mode & 0o777);os.chown(t,stat.st_uid,stat.st_gid);os.replace(t,p)
PYE
}
# Only this nonsecret setting is inspected; keep its snapshot inside existing recovery metadata.
selection_state() {
  python3 -B - "$1" "$RELEASE_ROOT" "$RELEASE_BACKUP" "${RELEASE_SELECTION_CONFIRMED_VERSION:-}" "${RELEASE_CURRENT_APIS[@]}" <<'PYS'
import hashlib,json,re,subprocess,sys
from pathlib import Path
action,root,backup,version,*roles=sys.argv[1:]; root=Path(root); backup=Path(backup)
literal=r'selection-score(?:-global)?(?:-shared(?:-standard)?)?@[0-9a-f]{10,64}\+weights@[0-9a-f]{10,64}'
def field(path):
    found=[line for line in path.read_text().splitlines() if re.match(r'^\s*(?:export\s+)?SELECTION_CONFIRMED_VERSION\b',line)]
    assert len(found)<=1, 'Ambiguous selection confirmation'
    if found:
        match=re.fullmatch(r'\s*(?:export\s+)?SELECTION_CONFIRMED_VERSION\s*=(.*)',found[0]); assert match, 'Unsupported selection definition'
        value=match[1].strip(); assert not value.endswith(chr(92)), 'Multiline selection definition'
        if value[:1] in ["'",'"']:assert re.fullmatch(r"(['\"]).*\1\s*(?:#.*)?",value), 'Multiline selection definition'
        match=re.fullmatch(r'''[ \t]*(?:"('''+literal+r'''|)"|'('''+literal+r'''|)'|('''+literal+r'''|))(?:(?:[ \t]+#.*)?[ \t]*)''',match[1])
        assert match, 'Selection confirmation must be a supported literal or empty'
        value=next(value for value in match.groups() if value is not None)
    return {'present':bool(found),'value':value if found else None,'definition_sha256':hashlib.sha256(found[0].encode()).hexdigest() if found else None}
def runtime(names):
    assert set(names) in [{'api','worker'},{'public-api','private-api','worker'}]
    code='const k="SELECTION_CONFIRMED_VERSION";console.log(JSON.stringify({present:Object.hasOwn(process.env,k),value:process.env[k]??null}))'
    return {name:json.loads(subprocess.check_output(['docker','exec','amp-'+name+'-1','node','-e',code],text=True)) for name in names}
if action=='capture':
    saved=field(backup/'environment'); assert field(root/'.env')==saved, 'Selection definition changed after backup'
    compose='\n'.join(line for line in (root/'docker-compose.yml').read_text().splitlines() if not line.lstrip().startswith('#'))
    assert re.findall(r'^\s*env_file:\s*(\S+)\s*$',compose,re.M)==['.env'] and all(re.search(r'^  '+name+r':\n    <<: \*app(?:\n|$)',compose,re.M) for name in [*roles,'worker']), 'Unsupported application environment inheritance'
    assert 'SELECTION_CONFIRMED_VERSION' not in compose and not re.search(r'^\s*(?:include|extends):',compose,re.M), 'Unsupported selection override'
    running=runtime([*roles,'worker']); defaults={}
    for name,actual in running.items():
        expected={'present':saved['present'],'value':saved['value']}
        if not saved['present']:
            image=subprocess.check_output(['docker','inspect','--format','{{.Image}}','amp-'+name+'-1'],text=True).strip()
            assert re.fullmatch(r'sha256:[0-9a-f]{64}',image), 'Invalid current application image'
            template='{{range .Config.Env}}{{if eq (index (split . "=") 0) "SELECTION_CONFIRMED_VERSION"}}{{json .}}{{println}}{{end}}{{end}}'
            values=[line for line in subprocess.check_output(['docker','image','inspect','--format',template,image],text=True).splitlines() if line.strip()]
            assert len(values)<=1, 'Ambiguous image selection default'
            value=json.loads(values[0]).removeprefix('SELECTION_CONFIRMED_VERSION=') if values else None
            assert value is None or value=='' or re.fullmatch(literal,value), 'Unsupported image selection default'
            expected={'present':bool(values),'value':value}; defaults[name]={'image':image,**expected}
        assert actual==expected, 'Original selection definition does not match running roles'
    print(json.dumps({'file':saved,'runtime':running,'image_defaults':defaults,'requested':version}))
else:
    old=json.loads((backup/'recovery-point.json').read_text())['selection_confirmation']
    if action in ['backup','file']:assert field((backup/'environment') if action=='backup' else root/'.env')==old['file'], 'Original selection definition differs'
    elif action=='old':assert runtime(list(old['runtime']))==old['runtime'], 'Restored selection value differs'
    elif action=='new':assert all(value=={'present':True,'value':version or old['requested']} for value in runtime([*roles,'worker']).values()), 'Candidate selection value differs'
    else:raise AssertionError('Unsupported selection check')
    print('SELECTION_CONFIRMED_VERSION '+action+' verified')
PYS
}
# Probe only the loaded immutable image; planned layout/ruleset are read-only inputs, not editable settings.
candidate_selection() {
  local settings layout ruleset actual probe=amp-score-probe-$RELEASE_ID-$RELEASE_ATTEMPT
  local -a probe_env=(-e MODEL_CALLS_ENABLED=false -e AMP_CREDENTIALS_DIR= -e DATABASE_URL=postgres://127.0.0.1:1/score_probe -e "SELECTION_CONFIRMED_VERSION=$RELEASE_SELECTION_CONFIRMED_VERSION")
  settings=$(python3 - "$RELEASE_ROOT/.env" "$RELEASE_STAGE/docker-compose.yml" <<'PYL'
import re,sys
from pathlib import Path
compose=Path(sys.argv[2]).read_text(); compose='\n'.join(line for line in compose.splitlines() if not line.lstrip().startswith('#'))
assert re.findall(r'^\s*env_file:\s*(\S+)\s*$',compose,re.M)==['.env'] and re.search(r'^  worker:\n    <<: \*app(?:\n|$)',compose,re.M), 'Unsupported worker environment inheritance'
assert not any(key in compose for key in ['ANALYSIS_PROMPT_LAYOUT','SELECTION_RULESET']) and not re.search(r'^\s*(?:include|extends):',compose,re.M), 'Unsupported layout/ruleset override'
lines=Path(sys.argv[1]).read_text().splitlines(); settings=[]
for key,choices in [('ANALYSIS_PROMPT_LAYOUT','shared|separate'),('SELECTION_RULESET','classic|global')]:
    found=[line for line in lines if re.match(r'^\s*(?:export\s+)?'+key+r'\b',line)]
    assert len(found)<=1, 'Ambiguous '+key
    if not found:settings.append('__image_default__');continue
    match=re.fullmatch(r"""\s*(?:export\s+)?"""+key+r"""\s*=[ \t]*(?:"("""+choices+r"""|)"|'("""+choices+r"""|)'|("""+choices+r"""|))(?:(?:[ \t]+#.*)?[ \t]*)""",found[0])
    assert match, key+' must be a supported literal or default'
    settings.append(next(value for value in match.groups() if value is not None))
print('|'.join(settings))
PYL
  ) || return 1
  IFS='|' read -r layout ruleset <<< "$settings"
  if [[ $layout != __image_default__ ]]; then probe_env+=(-e "ANALYSIS_PROMPT_LAYOUT=$layout"); fi
  if [[ $ruleset != __image_default__ ]]; then probe_env+=(-e "SELECTION_RULESET=$ruleset"); fi
  if ! actual=$(timeout 30s docker run --rm --pull never --name "$probe" --network none --read-only --cap-drop ALL --security-opt no-new-privileges --memory 256m --cpus 1 "${probe_env[@]}" --entrypoint node "$RELEASE_CANDIDATE_IMAGE" --input-type=module -e 'import {scoreConfirmationVersion,scoringConfirmed} from "@amp/backend/editorial/analyze";import {analysisPromptLayout,selectionRuleset} from "@amp/backend/config";import {DEFAULT_SELECTION_RULESET} from "@amp/industry/selection";const layout=analysisPromptLayout(),ruleset=selectionRuleset();console.log(JSON.stringify({layout,ruleset,defaultRuleset:DEFAULT_SELECTION_RULESET,confirmation:scoreConfirmationVersion(layout,ruleset),confirmed:scoringConfirmed(true,process.env.SELECTION_CONFIRMED_VERSION)}));process.exit(0)'); then
    timeout 10s docker rm -f -v "$probe" >/dev/null 2>&1 || true
    return 1
  fi
  python3 - "$actual" "$RELEASE_SELECTION_CONFIRMED_VERSION" "$layout" "$ruleset" <<'PYV'
import json,sys
actual=json.loads(sys.argv[1]); layout,ruleset=sys.argv[3:]
assert actual['layout'] in ['shared','separate'] and actual['layout']==('shared' if layout=='__image_default__' else layout or 'shared'), 'Candidate layout differs'
assert actual['defaultRuleset'] in ['classic','global'] and actual['ruleset']==(actual['defaultRuleset'] if ruleset in ['__image_default__',''] else ruleset), 'Candidate ruleset differs'
assert actual['confirmation']==sys.argv[2], 'Candidate scoring recipe differs; current version retained'
assert actual.get('confirmed') is True, 'Candidate production scoring gate is not confirmed'
print('Candidate scoring standard, layout, ruleset and production gate verified')
PYV
}
web_origin() {
  local address port
  address=$(dc port web 3000) || return 1
  [[ $address =~ ^127\.0\.0\.1:([0-9]{1,5})$ ]] || { echo 'Invalid local web endpoint' >&2; return 1; }
  port=$((10#${BASH_REMATCH[1]}))
  [[ $port -ge 1 && $port -le 65535 ]] || return 1
  printf 'http://127.0.0.1:%s\n' "$port"
}
health() {
  local expected=$1 origin
  for attempt in $(seq 1 60); do
    if origin=$(web_origin) && curl -fsS --noproxy '*' --max-time 3 -H "Host: $AIMINE_HOST" "$origin/api/health" > "$RELEASE_BACKUP/health.json"; then
      if python3 - "$RELEASE_BACKUP/health.json" "$expected" <<'PYH'
import json,sys
x=json.load(open(sys.argv[1]));assert x.get('ok') is True and x.get('db')=='ok' and x.get('release')==sys.argv[2]
PYH
      then return 0; fi
    fi
    sleep 2
  done
  return 1
}
restore() {
  phase rollback
  dc stop -t 480 worker || return 1
  stop_api_containers || return 1
  cp -p "$RELEASE_BACKUP/environment" "$RELEASE_ROOT/.env" || return 1
  if [[ -n ${RELEASE_SELECTION_CONFIRMED_VERSION:-} || ${RELEASE_MODE:-release} == recover ]]; then selection_state file || return 1; fi
  mkdir -p "$RELEASE_BACKUP/restore-source"
  tar -xzf "$RELEASE_BACKUP/host-program.tar.gz" -C "$RELEASE_BACKUP/restore-source" || return 1
  rsync -a --delete --exclude='.env*' --exclude=.ops --exclude=.data --exclude=.git --exclude=.credentials --exclude=node_modules "$RELEASE_BACKUP/restore-source/" "$RELEASE_ROOT/" || return 1
  set_value APP_IMAGE "$RELEASE_OLD_TAG" || return 1
  set_value AMP_RELEASE "$RELEASE_OLD_VERSION" || return 1
  export APP_IMAGE=$RELEASE_OLD_TAG AMP_RELEASE=$RELEASE_OLD_VERSION
  dc up --no-start --no-deps --no-build --pull never --force-recreate "${RELEASE_OLD_APIS[@]}" web worker || return 1
  if [[ -n ${RELEASE_SELECTION_CONFIRMED_VERSION:-} || ${RELEASE_MODE:-release} == recover ]]; then
    for role in "${RELEASE_OLD_APIS[@]}" web worker; do
      [[ $(docker inspect --format '{{.Image}}' "amp-$role-1") == "$RELEASE_OLD_IMAGE" ]] || return 1
    done
  fi
  for role in "${RELEASE_OLD_APIS[@]}" web worker; do
    gzip -dc "$RELEASE_BACKUP/$role-program.tar.gz" | docker cp -a - "amp-$role-1:/app/" || return 1
  done
  for role in "${RELEASE_OLD_APIS[@]}" web; do docker start "amp-$role-1" || return 1; done
  health "$RELEASE_OLD_VERSION" || return 1
  docker start amp-worker-1 || return 1
  if [[ $RELEASE_CADDY_CHANGED == 1 ]]; then dc --profile https up -d --no-deps --no-build --pull never --force-recreate caddy || return 1; fi
  if [[ -n ${RELEASE_SELECTION_CONFIRMED_VERSION:-} || ${RELEASE_MODE:-release} == recover ]]; then selection_state old || return 1; fi
  phase recovered_previous_version
}
on_exit() {
  local result=$?
  trap - EXIT
  if [[ $result != 0 ]]; then
    set +e
    if [[ $RELEASE_SWITCHED == 1 ]]; then
      restore || phase recovery_failed
    elif [[ $RELEASE_STOPPED == 1 ]]; then
      if docker start amp-worker-1 && health "$RELEASE_OLD_VERSION"; then
        phase failed_previous_running
      else phase recovery_failed
      fi
    elif [[ $RELEASE_PHASE != layer_import_failed ]]; then phase failed_before_switch
    fi
    if [[ $RELEASE_PHASE != recovery_failed && -f "$RELEASE_BACKUP/previous-quality-gate.json" ]]; then
      cp -p "$RELEASE_BACKUP/previous-quality-gate.json" "$RELEASE_QUALITY_GATE"
    fi
  fi
  if [[ -n $RELEASE_MONITOR ]]; then kill "$RELEASE_MONITOR" 2>/dev/null || true; wait "$RELEASE_MONITOR" 2>/dev/null || true; fi
  exit "$result"
}
explicit_recovery() {
  local binding value
  local -a values=()
  read_api_topology || return 1
  binding=$(python3 -B - "$RELEASE_TOOLS" "$RELEASE_BACKUP" "$AIMINE_BACKUP_ROOT" "$RELEASE_SHA" "${RELEASE_CURRENT_APIS[@]}" web worker <<'PYR'
import json,runpy,sys,tarfile
from pathlib import Path
tools,directory,backup_root,sha,*roles=sys.argv[1:]; directory=Path(directory)
assert not directory.is_symlink() and directory.resolve().parent==Path(backup_root).resolve(), 'Recovery directory outside backup root'
sys.path.insert(0,tools); retention=runpy.run_path(str(Path(tools)/'release-retention.py'))
point=retention['completed_recovery'](directory); recorded=json.loads(point['metadata']['recovery-point.json'])
assert recorded['attempted_release']==sha and 'selection_confirmation' in recorded, 'Recovery is not this confirmed candidate'
old_roles=point['metadata']['previous-api-services.txt'].splitlines()
assert old_roles in [['api'],['public-api','private-api']], 'Invalid predecessor topology'
assert {name for name in point['files'] if name.endswith('-program.tar.gz')}=={name+'-program.tar.gz' for name in [*old_roles,'web','worker','host']}
for role in roles:assert retention['docker']('inspect','--format','{{.Image}}','amp-'+role+'-1')==point['candidate_image'], 'Running candidate differs'
with tarfile.open(directory/'host-program.tar.gz') as archive:prior_caddy=archive.extractfile('./deploy/Caddyfile').read()
print(json.loads(point['metadata']['previous-health.json'])['release']); print(point['resolved_previous_image']); print(' '.join(old_roles)); print(int(prior_caddy!=(Path.cwd()/'deploy/Caddyfile').read_bytes()))
PYR
  ) || return 1
  while IFS= read -r value; do values+=("$value"); done <<< "$binding"
  [[ ${#values[@]} == 4 ]] || return 1
  RELEASE_OLD_VERSION=${values[0]}; RELEASE_OLD_IMAGE=${values[1]}; RELEASE_CADDY_CHANGED=${values[3]}
  read -r -a RELEASE_OLD_APIS <<< "${values[2]}"
  RELEASE_OLD_TAG=amp-retained:${RELEASE_OLD_IMAGE:7:12}
  [[ $(docker image inspect --format '{{.Id}}' "$RELEASE_OLD_TAG") == "$RELEASE_OLD_IMAGE" ]] || return 1
  selection_state backup || return 1
  selection_state new || return 1
  curl -fsS --noproxy '*' --max-time 5 -H "Host: $AIMINE_HOST" "$(web_origin)/api/health" | python3 -c 'import json,sys; x=json.load(sys.stdin); assert x.get("ok") is True and x.get("db")=="ok" and x.get("release")==sys.argv[1]' "$RELEASE_ID" || return 1
  python3 - "$RELEASE_ROOT" "$RELEASE_BACKUP" "$RELEASE_SHA" <<'PYI' || return 1
import datetime,json,os,sys
from pathlib import Path
root,backup,sha=sys.argv[1:]; backup=Path(backup)
with os.fdopen(os.open(Path(root)/'.ops'/('score-recovery-'+sha[:12]+'.intent.json'),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),'w') as f:json.dump({'sha':sha,'backup':str(backup),'at':datetime.datetime.now(datetime.timezone.utc).isoformat()},f)
p=backup/'recovery-point.json'; point=json.loads(p.read_text()); assert 'selection_recovery' not in point
point['selection_recovery']={'forward_health_utf8':(backup/'health.json').read_text()}
t=p.with_suffix('.tmp')
with os.fdopen(os.open(t,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'w') as f:json.dump(point,f,indent=2); f.write('\n'); f.flush(); os.fsync(f.fileno())
os.replace(t,p)
PYI
  restore || { phase recovery_failed; return 1; }
  if [[ -f $RELEASE_BACKUP/previous-quality-gate.json ]]; then cp -p "$RELEASE_BACKUP/previous-quality-gate.json" "$RELEASE_QUALITY_GATE" || { phase recovery_failed; return 1; }; fi
}
if [[ $RELEASE_MODE == recover ]]; then explicit_recovery; exit; fi
[[ ! -e $RELEASE_BACKUP && ! -e $RELEASE_STAGE ]]
printf '%s  %s\n' "$RELEASE_ARCHIVE_HASH" "$RELEASE_ARCHIVE" | sha256sum -c -
# The image comes from the bundle's image.tar.gz, or, without one, from the server's layer cache (TASK-0764).
# A layer-cache problem exits 75: here before any journal, at import_verified_image as layer_import_failed. Nothing
# live is touched either way, and the operator falls back to the bundle at once.
RELEASE_LAYERS=(--files "$RELEASE_BUNDLE" --blobs "$AIMINE_STAGE_ROOT/blobs")
if [[ -e $RELEASE_BUNDLE/image.tar.gz ]]; then
  RELEASE_FORM=bundle
  python3 -B "$RELEASE_TOOLS/release_artifact.py" verify --directory "$RELEASE_BUNDLE" --sha "$RELEASE_SHA" --tree "$RELEASE_TREE" --manifest-sha256 "$RELEASE_MANIFEST_HASH"
else
  RELEASE_FORM=layers
  python3 -B "$RELEASE_TOOLS/oci_cache.py" check "$RELEASE_SHA" "$RELEASE_TREE" "$RELEASE_MANIFEST_HASH" "${RELEASE_LAYERS[@]}" || exit 75
fi
cmp "$RELEASE_ARCHIVE" "$RELEASE_BUNDLE/source.tar.gz"
python3 -B "$RELEASE_TOOLS/prepare_capacity.py" --root "$RELEASE_ROOT" --backup-root "$AIMINE_BACKUP_ROOT" --lock-fd 9 --apply \
  --record "$RELEASE_ROOT/.ops/capacity-preparation-$RELEASE_ID-$RELEASE_ATTEMPT.json"
RELEASE_PERSISTENT_BYTES=$(persistent_bytes)
[[ $RELEASE_PERSISTENT_BYTES =~ ^[0-9]+$ ]]
# Resource checks run while the old worker is still running. Failure only leaves the evidence receipt.
python3 -B "$RELEASE_TOOLS/release_capacity.py" preflight --root "$RELEASE_ROOT" --backup-root "$AIMINE_BACKUP_ROOT" --manifest "$RELEASE_BUNDLE/release-manifest.json" --persistent-bytes "$RELEASE_PERSISTENT_BYTES" --record "$RELEASE_ROOT/.ops/preflight-$RELEASE_ID-before-import-$RELEASE_ATTEMPT.json"
trap on_exit EXIT
phase observe_previous
read_api_topology
RELEASE_OLD_APIS=("${RELEASE_CURRENT_APIS[@]}")
RELEASE_PREVIOUS_ORIGIN=$(web_origin)
curl -fsS --noproxy '*' --max-time 5 -H "Host: $AIMINE_HOST" "$RELEASE_PREVIOUS_ORIGIN/api/health" > "$RELEASE_PREVIOUS_HEALTH"
RELEASE_OLD_VERSION=$(python3 - "$RELEASE_PREVIOUS_HEALTH" <<'PYP'
import json,sys,re
x=json.load(open(sys.argv[1]));assert x.get('ok') is True and x.get('db')=='ok' and re.fullmatch('[a-f0-9]{7,40}',x.get('release',''));print(x['release'])
PYP
)
RELEASE_OLD_IMAGE=$(docker image inspect --format '{{.Id}}' "$(docker inspect --format '{{.Image}}' amp-web-1)")
[[ $RELEASE_OLD_IMAGE =~ ^sha256:[0-9a-f]{64}$ ]]
for role in "${RELEASE_OLD_APIS[@]}" web worker; do
  [[ $(docker inspect --format '{{.State.Running}}' "amp-$role-1") == true ]]
  [[ $(docker image inspect --format '{{.Id}}' "$(docker inspect --format '{{.Image}}' "amp-$role-1")") == "$RELEASE_OLD_IMAGE" ]]
done
# Keep the actual healthy predecessor even when its quality gate is still pending.
# This runs under release.lock before any candidate import, including rapid consecutive releases.
python3 -B - "$RELEASE_TOOLS" "$RELEASE_OLD_IMAGE" "$RELEASE_OLD_VERSION" <<'PYOBSERVE'
import runpy,sys
from pathlib import Path
sys.path.insert(0,sys.argv[1])
retention=runpy.run_path(str(Path(sys.argv[1])/'release-retention.py'))
retention['observe_current'](Path('/var/lib/aimine-maintenance/state.json'),apply=True,
    expected_image=sys.argv[2],expected_release=sys.argv[3])
PYOBSERVE
# Record the verified predecessor before importing a candidate. Each attempt keeps
# its own evidence, so a failed import neither loses references nor prevents a retry.
mkdir -p "$RELEASE_BACKUP" "$RELEASE_STAGE"
printf '%s\n' "$RELEASE_OLD_IMAGE" > "$RELEASE_BACKUP/previous-image.txt"
printf '%s\n' "${RELEASE_OLD_APIS[@]}" > "$RELEASE_BACKUP/previous-api-services.txt"
cp -p "$RELEASE_PREVIOUS_HEALTH" "$RELEASE_BACKUP/previous-health.json"
python3 -B "$RELEASE_TOOLS/release_capacity.py" monitor --root "$RELEASE_ROOT" --output "$RELEASE_BACKUP/resource-samples.jsonl" --parent "$$" 9>&- &
RELEASE_MONITOR=$!
require_monitor
phase import_verified_image
tar -xzf "$RELEASE_ARCHIVE" -C "$RELEASE_STAGE" --strip-components=1
RELEASE_IMPORT_START=$SECONDS
if [[ $RELEASE_FORM == bundle ]]; then
  docker image load --input "$RELEASE_BUNDLE/image.tar.gz"
  RELEASE_CANDIDATE_IMAGE=$(python3 -B "$RELEASE_TOOLS/release_artifact.py" loaded --directory "$RELEASE_BUNDLE" --manifest-sha256 "$RELEASE_MANIFEST_HASH")
elif ! { python3 -B "$RELEASE_TOOLS/oci_cache.py" archive "$RELEASE_SHA" "$RELEASE_TREE" "$RELEASE_MANIFEST_HASH" "${RELEASE_LAYERS[@]}" | docker image load &&
    RELEASE_CANDIDATE_IMAGE=$(python3 -B "$RELEASE_TOOLS/release_artifact.py" loaded --directory "$RELEASE_BUNDLE" --manifest-sha256 "$RELEASE_MANIFEST_HASH"); }; then
  # Nothing live changed; release-one.sh retries this release with the bundle, which this phase alone permits.
  phase layer_import_failed
  exit 75
fi
RELEASE_IMPORT_SECONDS=$((SECONDS - RELEASE_IMPORT_START))
printf '{"form":"%s","seconds":%s,"image":"%s"}\n' "$RELEASE_FORM" "$RELEASE_IMPORT_SECONDS" "$RELEASE_CANDIDATE_IMAGE" > "$RELEASE_ROOT/.ops/import-$RELEASE_ID-$RELEASE_ATTEMPT.json"
docker image tag "$RELEASE_CANDIDATE_IMAGE" "$RELEASE_IMAGE"
printf '%s\n' "$RELEASE_CANDIDATE_IMAGE" > "$RELEASE_BACKUP/candidate-image.txt"
# Loading and unpacking are complete before the database recovery point and worker pause.
if [[ -n $RELEASE_SELECTION_CONFIRMED_VERSION ]]; then candidate_selection || exit 1; fi
phase backup
for role in "${RELEASE_OLD_APIS[@]}" web worker; do
  [[ $(docker inspect --format '{{.State.Running}}' "amp-$role-1") == true ]]
  [[ $(docker image inspect --format '{{.Id}}' "$(docker inspect --format '{{.Image}}' "amp-$role-1")") == "$RELEASE_OLD_IMAGE" ]]
  docker exec "amp-$role-1" sh -c '
    set -- apps packages industry scripts assets reference database deploy node_modules package.json
    for extra in site modules package-lock.json .npmrc pnpm-lock.yaml pnpm-workspace.yaml; do
      if [ -e "/app/$extra" ]; then set -- "$@" "$extra"; fi
    done
    exec tar -czf - -C /app "$@"
  ' > "$RELEASE_BACKUP/$role-program.tar.gz"
  tar -tzf "$RELEASE_BACKUP/$role-program.tar.gz" >/dev/null
  reuse_identical_program "$RELEASE_BACKUP/${RELEASE_OLD_APIS[0]}-program.tar.gz" "$RELEASE_BACKUP/$role-program.tar.gz"
 done
RELEASE_OLD_TAG=amp-retained:${RELEASE_OLD_IMAGE:7:12}
docker image inspect --format '{{.Id}}' "$RELEASE_OLD_IMAGE" >/dev/null
docker image tag "$RELEASE_OLD_IMAGE" "$RELEASE_OLD_TAG"
cp -p .env "$RELEASE_BACKUP/environment"
if [[ -n $RELEASE_SELECTION_CONFIRMED_VERSION ]]; then RELEASE_SELECTION_BEFORE=$(selection_state capture) || exit 1; fi
tar --exclude='.env*' --exclude=.ops --exclude=.data --exclude=.git --exclude=.credentials --exclude=node_modules -czf "$RELEASE_BACKUP/host-program.tar.gz" -C "$RELEASE_ROOT" .
tar -tzf "$RELEASE_BACKUP/host-program.tar.gz" >/dev/null
if [[ -f $RELEASE_QUALITY_GATE ]]; then cp -p "$RELEASE_QUALITY_GATE" "$RELEASE_BACKUP/previous-quality-gate.json"; fi
python3 - "$RELEASE_QUALITY_GATE" "$RELEASE_SHA" <<'PYQ'
import datetime,json,os,sys
p,sha=sys.argv[1:]
with open(p+'.tmp','w') as f:json.dump({'sha':sha,'status':'pending','at':datetime.datetime.now(datetime.timezone.utc).isoformat()},f)
os.replace(p+'.tmp',p)
PYQ
# Install the quality-aware guard before any failure can leave a new release
# running under the old timer's health-only cleanup rules. Business rollback
# deliberately keeps this conservative guard.
install -m 0644 "$RELEASE_STAGE/deploy/recovery_bindings.py" /usr/local/lib/aimine-maintenance/recovery_bindings.py
install -m 0644 "$RELEASE_STAGE/deploy/release_changelog.py" /usr/local/lib/aimine-maintenance/release_changelog.py
install -m 0755 "$RELEASE_STAGE/deploy/release-retention.py" /usr/local/lib/aimine-maintenance/release-retention.py
RELEASE_UNITS_CHANGED=0
for unit in aimine-release-retention.service aimine-release-retention.timer; do
  if ! cmp -s "$RELEASE_STAGE/deploy/$unit" "/etc/systemd/system/$unit"; then
    install -m 0644 "$RELEASE_STAGE/deploy/$unit" "/etc/systemd/system/$unit"
    RELEASE_UNITS_CHANGED=1
  fi
done
if [[ $RELEASE_UNITS_CHANGED == 1 ]]; then systemctl daemon-reload; fi
# Finish any older healthy version's note before changing its running code.
if [[ -f "$RELEASE_ROOT/.ops/changelog-pending.json" ]]; then
  python3 - "$RELEASE_ROOT" "$RELEASE_OLD_VERSION" <<'PYN'
import sys
sys.path.insert(0, sys.argv[1] + '/deploy')
from release_changelog import retry_pending
assert retry_pending(sys.argv[1],sys.argv[2]), 'Pending note must be resolved before switching'
PYN
fi
require_monitor
RELEASE_PERSISTENT_BYTES=$(persistent_bytes)
[[ $RELEASE_PERSISTENT_BYTES =~ ^[0-9]+$ ]]
python3 -B "$RELEASE_TOOLS/release_capacity.py" preflight --phase before_backup --root "$RELEASE_ROOT" --backup-root "$AIMINE_BACKUP_ROOT" --manifest "$RELEASE_BUNDLE/release-manifest.json" --persistent-bytes "$RELEASE_PERSISTENT_BYTES" --record "$RELEASE_ROOT/.ops/preflight-$RELEASE_ID-before-backup-$RELEASE_ATTEMPT.json"
phase drain_worker
RELEASE_STOPPED=1
dc stop -t 480 worker
phase database_backup
docker exec amp-db-1 pg_dump -U amp -d amp -Fc > "$RELEASE_BACKUP/database.dump"
docker exec -i amp-db-1 pg_restore --list < "$RELEASE_BACKUP/database.dump" > "$RELEASE_BACKUP/database-restore-list.txt"
# Durable files are separate from programs and the database. Screenshots remain outside backups.
[[ $(docker inspect --format '{{.State.Running}}' amp-worker-1) == false ]]
RELEASE_DATA_VOLUME=$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' amp-worker-1)
[[ $RELEASE_DATA_VOLUME =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]
docker run --rm --pull never --network none --read-only --memory 128m --cpus 1 --mount "type=volume,source=$RELEASE_DATA_VOLUME,target=/data,readonly" --entrypoint sh "$RELEASE_OLD_IMAGE" -c '
  set --
  for item in uploads site/release-notes.json site/release-notes.json.announcements.json; do
    if [ -e "/data/$item" ]; then set -- "$@" "$item"; fi
  done
  if [ "$#" -eq 0 ]; then exec tar -czf - -T /dev/null; fi
  exec tar -czf - -C /data "$@"
' > "$RELEASE_BACKUP/persistent-files.tar.gz"
tar -tzf "$RELEASE_BACKUP/persistent-files.tar.gz" > "$RELEASE_BACKUP/persistent-files-list.txt"
sha256sum "$RELEASE_BACKUP/"*-program.tar.gz "$RELEASE_BACKUP/database.dump" "$RELEASE_BACKUP/persistent-files.tar.gz" > "$RELEASE_BACKUP/backup-sha256.txt"
# This manifest identifies the predecessor recovery point; the directory name identifies the attempted successor.
python3 - "$RELEASE_BACKUP" "$RELEASE_OLD_VERSION" "$RELEASE_OLD_IMAGE" "$RELEASE_SHA" "$RELEASE_SELECTION_BEFORE" <<'PYB'
import datetime,json,sys
from pathlib import Path
p=Path(sys.argv[1]);files=[]
hashes={Path(name).name:h for h,name in (line.split('  ',1) for line in (p/'backup-sha256.txt').read_text().splitlines())}
for f in sorted([*p.glob('*-program.tar.gz'),p/'database.dump',p/'persistent-files.tar.gz']):
    s=f.stat();files.append({'file':f.name,'sha256':hashes[f.name],'bytes':s.st_size,'allocated_bytes':s.st_blocks*512,'inode':s.st_ino,'links':s.st_nlink})
point={'version':1,'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'previous_release':sys.argv[2],'previous_image':sys.argv[3],'attempted_release':sys.argv[4],'isolated_restore':'pending','files':files}
if sys.argv[5]:point['selection_confirmation']=json.loads(sys.argv[5])
(p/'recovery-point.json').write_text(json.dumps(point,indent=2)+'\n')
PYB
phase prepare_switch
RELEASE_SWITCHED=1
cmp -s "$RELEASE_ROOT/deploy/Caddyfile" "$RELEASE_STAGE/deploy/Caddyfile" || RELEASE_CADDY_CHANGED=1
rsync -a --delete --exclude='.env*' --exclude=.ops --exclude=.data --exclude=.git --exclude=.credentials --exclude=node_modules "$RELEASE_STAGE/" "$RELEASE_ROOT/"
read_api_topology
set_value APP_IMAGE "$RELEASE_IMAGE"
set_value AMP_RELEASE "$RELEASE_ID"
if [[ -n $RELEASE_SELECTION_CONFIRMED_VERSION ]]; then set_value SELECTION_CONFIRMED_VERSION "$RELEASE_SELECTION_CONFIRMED_VERSION" || exit 1; fi
# This upgrade enables the requested daily local recovery point when no explicit Owner choice exists.
# Existing false/true values and any configured object store retain their meaning.
if ! grep -Eq '^[[:space:]]*(export[[:space:]]+)?DB_BACKUP_LOCAL_ENABLED[[:space:]]*=' "$RELEASE_ROOT/.env"; then set_value DB_BACKUP_LOCAL_ENABLED true; fi
export APP_IMAGE=$RELEASE_IMAGE AMP_RELEASE=$RELEASE_ID
phase migrate
# Existing source settings and permissions are retained; this run never executes seed or source repair.
dc run --rm --no-deps setup node scripts/migrate.ts
phase model_storage
# Stop previous API processes before changing credential storage or activating the new topology.
for role in "${RELEASE_OLD_APIS[@]}"; do docker stop -t 15 "amp-$role-1"; done
RELEASE_MODEL_CONNECTIONS=$(docker exec amp-db-1 psql -X -q -A -t -v ON_ERROR_STOP=1 -U amp -d amp -c 'SELECT count(*) FROM ai.model_connections')
cp -p "$RELEASE_BACKUP/environment" "$RELEASE_BACKUP/environment-before-model-vault"
AMP_RELEASE_LOCK_HELD=1 python3 deploy/ensure_model_vault.py "$RELEASE_ROOT/.env" "$RELEASE_BACKUP/environment" "$RELEASE_MODEL_CONNECTIONS"
# Apply the named Owner decision before any new worker can collect or call a model.
dc run --rm --no-deps -e AMP_RELEASE_LOCK_HELD=1 setup node scripts/apply-release-controls.ts
phase activate
dc up -d --no-deps --no-build --pull never --force-recreate "${RELEASE_CURRENT_APIS[@]}" web
health "$RELEASE_ID"
RELEASE_ACTIVE_ORIGIN=$(web_origin)
for page in / /all /policies /metals /feedback /privacy /api/site/content-version; do
  code=$(curl -sS --noproxy '*' -o /dev/null --max-time 15 -H "Host: $AIMINE_HOST" -w '%{http_code}' "$RELEASE_ACTIVE_ORIGIN$page")
  [[ $code == 200 ]]
done
if [[ $RELEASE_CADDY_CHANGED == 1 ]]; then dc --profile https up -d --no-deps --no-build --pull never --force-recreate caddy; fi
dc up -d --no-deps --no-build --pull never --force-recreate worker
for role in "${RELEASE_CURRENT_APIS[@]}" web worker; do
  [[ $(docker inspect --format '{{.State.Running}}' "amp-$role-1") == true ]]
done
if [[ -n $RELEASE_SELECTION_CONFIRMED_VERSION ]]; then selection_state new || exit 1; fi
health "$RELEASE_ID"
systemctl is-active aimine-release-retention.timer
df -B1 / > "$RELEASE_BACKUP/disk-after.txt"
phase deployed_origin_verified
# From this point, missing observations or note-registration failures must not
# roll back a healthy website. They still fail completion and keep quality pending.
trap - EXIT
RELEASE_SAMPLING_OK=1
require_monitor || RELEASE_SAMPLING_OK=0
kill "$RELEASE_MONITOR" 2>/dev/null || RELEASE_SAMPLING_OK=0
wait "$RELEASE_MONITOR" 2>/dev/null || RELEASE_SAMPLING_OK=0
RELEASE_MONITOR=
if [[ $RELEASE_SAMPLING_OK != 1 ]]; then
  phase deployed_capacity_evidence_missing
  exit 1
fi
python3 - "$RELEASE_ROOT" "$RELEASE_SHA" <<'PYN'
import sys,datetime
sys.path.insert(0, sys.argv[1] + '/deploy')
from release_changelog import save_pending,retry_pending
save_pending(sys.argv[1],sys.argv[2],datetime.datetime.now(datetime.timezone.utc).isoformat())
retry_pending(sys.argv[1],sys.argv[2][:12])
PYN
# The shared lock is released only on process exit. The installed timer waits for ten steady minutes.
