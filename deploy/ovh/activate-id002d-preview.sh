#!/usr/bin/env bash
# ID-002D: exact CI-qualified image, isolated OVH preview only. Never production.
set -euo pipefail
umask 077
project=komp-login-id002d-preview
stage=/srv/komplyint/id002d-preview
port=18107
head=21ce317f940dc5c8e058a29d09627a3d2faf7aa1
source_sha=2e87948cf18aaa64fad7b175412e6c1da3d72aaf
upstream=f880ef0fb5d9036863b7ff8215fbf01ee90db53f
archive_sha=466dc95f11736830c7d418b7f21a11f61948e32903da033463fe806cb8b1ec54
image_index=sha256:ebb845c855aaec6f68aa9a8ac79441bbdb317e08ba09b745086d62e691f16114
image_manifest=sha256:ea96e9a3486fe965ed8ea723c82857e0378c4f8f154243f2d312b7e4f48ea997
image_config=sha256:0190bd198638b441590cff9e056e6da7d5be0407a877a972e0a80be392a15fdb
api=ghcr.io/zitadel/zitadel@sha256:03f2e7d52ca60eee277cc8938b2fe65c4d72c19fe86fa9bfc43710e92939d322
tag=komplyint-login-v2:$source_sha
logo=6cd1ec1c575c050a90717f031599581b953dcda712da0b90bf97d0f9db70794c
google=5fbc34ec74f1c13ce098fcb2f1702e039609564d65082ca79aaea4447e3af35e
fail(){ printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }
d(){ docker --host unix:///var/run/docker.sock "$@"; }
compose(){ env -i PATH="$PATH" HOME=/root docker --host unix:///var/run/docker.sock compose --project-name "$project" --project-directory "$stage" --env-file "$stage/preview.env" -f "$stage/compose.yml" "$@"; }
image_ok(){
  local id; id="$(d image inspect "$tag" --format '{{.Id}}')"
  [[ "$id" == "$image_index" || "$id" == "$image_manifest" || "$id" == "$image_config" ]] || fail 'Image identity mismatch'
  [[ "$(d image inspect "$tag" --format '{{.Architecture}}/{{.Os}}/{{.Config.User}}')" == amd64/linux/nextjs ]] || fail 'Image platform/user mismatch'
  [[ "$(d image inspect "$tag" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}/{{index .Config.Labels "komplyint.upstream"}}')" == "$source_sha/$upstream" ]] || fail 'Image source mismatch'
}
owned(){
  [[ -d "$stage" && ! -L "$stage" && -f "$stage/owner.marker" && ! -L "$stage/owner.marker" && "$(stat -c '%u:%a' "$stage")" == 0:700 && "$(cat "$stage/owner.marker")" == "$project $source_sha" ]] || fail 'No owned preview found'
}
mode="${1:---verify}"
case "$mode" in --verify|--activate|--status|--remove) ;; *) fail 'Usage: --verify ZIP | --activate ZIP | --status | --remove';; esac
if [[ "$mode" != --verify ]]; then
  [[ $EUID == 0 ]] || fail 'Use sudo for host operations'
  [[ -S /var/run/docker.sock ]] || fail 'Local Docker unavailable'
  exec 9>/run/lock/komp-login-id002d-preview.lock
  flock -n 9 || fail 'Another preview operation is active'
  d compose version >/dev/null
  docker_major="$(d version --format '{{.Server.Version}}' | cut -d. -f1)"
  [[ "$docker_major" =~ ^[0-9]+$ && "$docker_major" -ge 28 ]] || fail 'Docker Engine 28+ required for loopback port isolation'
fi
if [[ "$mode" == --status || "$mode" == --remove ]]; then
  owned
  if [[ "$mode" == --status ]]; then compose ps; exit 0; fi
  compose down --volumes --remove-orphans
  rm -rf -- "$stage"
  echo 'Preview containers and synthetic data removed. Production untouched.'
  exit 0
fi
[[ $# == 2 && -f "$2" ]] || fail 'Supply the qualified ZIP as argument 2'
work="$(mktemp -d)"
created=0
success=0
cleanup(){
  local rc=$?; trap - EXIT
  if (( created && ! success )); then
    # Preserve bounded, secret-free diagnostic evidence BEFORE removing the
    # disposable project. Never dump env, auth-service logs, or token files.
    echo '=== Isolated preview failure diagnostics ===' >&2
    compose ps -a >&2 || true
    local proxy_id
    proxy_id="$(compose ps -aq proxy 2>/dev/null || true)"
    if [[ -n "$proxy_id" && "$(d inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$proxy_id" 2>/dev/null)" == "$project" ]]; then
      d inspect --format '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{range .State.Health.Log}}{{println .ExitCode .Output}}{{end}}{{end}}' "$proxy_id" >&2 || true
    fi
    if compose down --volumes --remove-orphans >/dev/null 2>&1; then rm -rf -- "$stage"; else echo 'Preview cleanup incomplete; use --remove after inspection' >&2; fi
  fi
  rm -rf -- "$work"
  exit "$rc"
}
trap cleanup EXIT
cp -- "$2" "$work/candidate.zip"
printf '%s  %s\n' "$archive_sha" "$work/candidate.zip" | sha256sum -c -
mkdir "$work/release"
unzip -q "$work/candidate.zip" -d "$work/release"
(cd "$work/release"; sha256sum --strict -c SHA256SUMS)
[[ "$(cat "$work/release/source-sha.txt")" == "$source_sha" && "$(cat "$work/release/upstream-sha.txt")" == "$upstream" && "$(cat "$work/release/image-id.txt")" == "$image_index" && "$(cat "$work/release/api-image.txt")" == "$api" ]] || fail 'Release receipt mismatch'
grep -Fxq 'PASS: actual TLS Insights OIDC code/PKCE, owner MFA, password-only and outsider denial, replay and logout' "$work/release/oidc-result.txt"
echo "PASS: exact CI archive 48889896021 / $head"
[[ "$mode" != --verify ]] || exit 0
[[ "$(uname -m)" == x86_64 ]] || fail 'This qualified archive is linux/amd64'
[[ ! -e "$stage" && ! -L "$stage" ]] || fail 'Preview directory already exists; use --status or --remove'
[[ ! -L /srv/komplyint ]] || fail 'Unexpected preview parent symlink'
if [[ -d /srv/komplyint ]]; then
  [[ "$(stat -c %u /srv/komplyint)" == 0 && $(( 8#$(stat -c %a /srv/komplyint) & 022 )) == 0 ]] || fail 'Preview parent must be root-owned and not group/world writable'
fi
[[ -z "$(ss -H -ltn "sport = :$port")" ]] || fail 'Preview port already in use'
[[ -z "$(d ps -aq --filter "label=com.docker.compose.project=$project")" && -z "$(d volume ls -q --filter "label=com.docker.compose.project=$project")" && -z "$(d network ls -q --filter "label=com.docker.compose.project=$project")" ]] || fail 'Preview project already exists'
for name in "${project}_backend" "${project}_ingress"; do if d network inspect "$name" >/dev/null 2>&1; then fail 'Preview network name exists'; fi; done
for name in "${project}_postgres-data" "${project}_zitadel-bootstrap"; do if d volume inspect "$name" >/dev/null 2>&1; then fail 'Preview volume name exists'; fi; done
[[ "$(awk '/^MemAvailable:/{print $2}' /proc/meminfo)" -ge 3145728 ]] || fail 'Need at least 3 GiB available RAM for isolated stack'
root="$(d info --format '{{.DockerRootDir}}')"
[[ "$(df -Pk "$root" | awk 'END{print $4}')" -ge 4194304 ]] || fail 'Need 4 GiB free Docker storage'
# Do not replace an existing tag. Load exactly the CI image, never rebuild.
if d image inspect "$tag" >/dev/null 2>&1; then image_ok; else d load -i "$work/release/login-image.tar.gz"; image_ok; fi
d pull "$api"
# Reuse existing support images without changing any shared local tag.
for ref in postgres:17.10-alpine traefik:v3.7.7; do
  if ! d image inspect "$ref" >/dev/null 2>&1; then d pull "$ref"; fi
done
pg="$(d image inspect postgres:17.10-alpine --format '{{index .RepoDigests 0}}')"
proxy="$(d image inspect traefik:v3.7.7 --format '{{index .RepoDigests 0}}')"
[[ "$pg" =~ ^(docker.io/library/)?postgres@sha256:[0-9a-f]{64}$ && "$proxy" =~ ^(docker.io/library/)?traefik@sha256:[0-9a-f]{64}$ ]] || fail 'Dependency image digest resolution failed'
# Record preexisting identity/container IDs without reading any secrets.
production(){ d ps -a --format '{{.Names}} {{.ID}} {{.Image}}' | awk '$1 !~ /^komp-login-id002d-preview-/ && tolower($0) ~ /zitadel|identity|komplyint-insights/' | sort; }
production > "$work/before"
install -d -m 700 -o root -g root "$stage"
printf '%s %s\n' "$project" "$source_sha" > "$stage/owner.marker"
created=1
password="Komp!$(openssl rand -hex 18)"
master="$(openssl rand -hex 16)"
session="$(openssl rand -hex 32)"
db="$(openssl rand -hex 24)"
cat > "$stage/preview.env" <<ENV
PREVIEW_PASSWORD=$password
MASTERKEY=$master
SESSION_SECRET=$session
POSTGRES_PASSWORD=$db
PAT_EXPIRY=$(date -u -d '+7 days' +%FT%TZ)
LOGIN_IMAGE=$tag
API_IMAGE=$api
POSTGRES_IMAGE=$pg
PROXY_IMAGE=$proxy
ENV
chmod 600 "$stage/preview.env"
cat > "$stage/compose.yml" <<'YAML'
services:
  postgres:
    image: ${POSTGRES_IMAGE}
    pull_policy: never
    environment:
      POSTGRES_DB: zitadel
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes: [postgres-data:/var/lib/postgresql/data:rw]
    networks: [backend]
    mem_limit: 512m
    healthcheck:
      test: [CMD-SHELL, pg_isready -d zitadel -U postgres]
      interval: 10s
      timeout: 10s
      retries: 12
  zitadel-api:
    image: ${API_IMAGE}
    pull_policy: never
    user: "0"
    command: [start-from-init, --masterkey, "${MASTERKEY}"]
    environment:
      ZITADEL_PORT: 8080
      ZITADEL_EXTERNALDOMAIN: localhost
      ZITADEL_EXTERNALPORT: 18107
      ZITADEL_EXTERNALSECURE: "false"
      ZITADEL_TLS_ENABLED: "false"
      ZITADEL_DATABASE_POSTGRES_DSN: postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/zitadel?sslmode=disable
      ZITADEL_FIRSTINSTANCE_ORG_HUMAN_PASSWORD: ${PREVIEW_PASSWORD}
      ZITADEL_FIRSTINSTANCE_ORG_HUMAN_PASSWORDCHANGEREQUIRED: "false"
      ZITADEL_FIRSTINSTANCE_LOGINCLIENTPATPATH: /zitadel/bootstrap/login-client.pat
      ZITADEL_FIRSTINSTANCE_ORG_LOGINCLIENT_MACHINE_USERNAME: login-client
      ZITADEL_FIRSTINSTANCE_ORG_LOGINCLIENT_MACHINE_NAME: Preview IAM_LOGIN_CLIENT
      ZITADEL_FIRSTINSTANCE_ORG_LOGINCLIENT_PAT_EXPIRATIONDATE: ${PAT_EXPIRY}
      ZITADEL_DEFAULTINSTANCE_FEATURES_LOGINV2_REQUIRED: "true"
      ZITADEL_DEFAULTINSTANCE_FEATURES_LOGINV2_BASEURI: http://localhost:18107/ui/v2/login/
      ZITADEL_OIDC_DEFAULTLOGINURLV2: http://localhost:18107/ui/v2/login/login?authRequest=
      ZITADEL_OIDC_DEFAULTLOGOUTURLV2: http://localhost:18107/ui/v2/login/logout?post_logout_redirect=
      ZITADEL_SAML_DEFAULTLOGINURLV2: http://localhost:18107/ui/v2/login/login?samlRequest=
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_ALLOWREGISTER: "false"
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_ALLOWUSERNAMEPASSWORD: "true"
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_FORCEMFA: "false"
      ZITADEL_LOGSTORE_ACCESS_STDOUT_ENABLED: "false"
      ZITADEL_INSTRUMENTATION_TRACE_EXPORTER_TYPE: none
    volumes: [zitadel-bootstrap:/zitadel/bootstrap:rw]
    networks: [backend]
    mem_limit: 1536m
    depends_on:
      postgres: {condition: service_healthy}
    healthcheck:
      test: [CMD, /app/zitadel, ready]
      interval: 10s
      timeout: 30s
      retries: 12
      start_period: 20s
  zitadel-login:
    image: ${LOGIN_IMAGE}
    pull_policy: never
    user: nextjs
    environment:
      ZITADEL_API_URL: http://zitadel-api:8080
      NEXT_PUBLIC_BASE_PATH: /ui/v2/login
      ZITADEL_SERVICE_USER_TOKEN_FILE: /zitadel/bootstrap/login-client.pat
      ZITADEL_SESSION_COOKIE_SECRET: ${SESSION_SECRET}
      CUSTOM_REQUEST_HEADERS: Host:localhost,X-Forwarded-Proto:http
      OTEL_SDK_DISABLED: "true"
    volumes: [zitadel-bootstrap:/zitadel/bootstrap:ro]
    networks: [backend]
    mem_limit: 512m
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    depends_on:
      zitadel-api: {condition: service_healthy}
    healthcheck:
      test: [CMD, node, /app/healthcheck.mjs, 'http://localhost:3000/ui/v2/login/ready']
      interval: 10s
      timeout: 15s
      retries: 12
      start_period: 10s
  proxy:
    image: ${PROXY_IMAGE}
    pull_policy: never
    command: [--providers.file.filename=/etc/traefik/preview.yml, --entrypoints.web.address=:80, --ping=true, --ping.entrypoint=web, --api.dashboard=false, --api.insecure=false, --accesslog=false, --log.level=ERROR]
    ports: ['127.0.0.1:18107:80']
    volumes: ['./routes.yml:/etc/traefik/preview.yml:ro']
    networks: [backend, ingress]
    mem_limit: 128m
    depends_on:
      zitadel-login: {condition: service_healthy}
      zitadel-api: {condition: service_healthy}
    healthcheck:
      # The healthcheck is a separate CLI invocation, so repeat the server's
      # explicit ping entrypoint. Bare --ping probes the default :8080.
      test: [CMD, traefik, healthcheck, --ping=true, --ping.entrypoint=web, '--entrypoints.web.address=:80']
      interval: 10s
      timeout: 10s
      retries: 8
networks:
  backend: {internal: true}
  ingress: {}
volumes:
  postgres-data: {}
  zitadel-bootstrap: {}
YAML
cat > "$stage/routes.yml" <<'YAML'
http:
  routers:
    root:
      rule: 'Host(`localhost`) && Path(`/`)'
      entryPoints: [web]
      priority: 400
      middlewares: [root-path]
      service: login
    login:
      rule: 'Host(`localhost`) && PathPrefix(`/ui/v2/login`)'
      entryPoints: [web]
      priority: 250
      service: login
    api-alias:
      rule: 'Host(`localhost`) && PathPrefix(`/api`)'
      entryPoints: [web]
      priority: 200
      middlewares: [strip-api]
      service: api
    api:
      rule: 'Host(`localhost`) && !PathPrefix(`/ui/v2/login`) && !PathPrefix(`/api`) && !Path(`/`)'
      entryPoints: [web]
      priority: 100
      service: api
  middlewares:
    root-path:
      replacePath: {path: /ui/v2/login/}
    strip-api:
      stripPrefix: {prefixes: [/api]}
  services:
    api:
      loadBalancer:
        servers: [{url: 'h2c://zitadel-api:8080'}]
    login:
      loadBalancer:
        servers: [{url: 'http://zitadel-login:3000'}]
YAML
compose config --quiet
compose up -d --wait --wait-timeout 240 postgres zitadel-api
bootstrap="${project}_zitadel-bootstrap"
[[ "$(d volume inspect "$bootstrap" --format '{{index .Labels "com.docker.compose.project"}}')" == "$project" ]] || fail 'Bootstrap volume ownership'
d run --rm --network none --user 0:0 --entrypoint /bin/sh --mount "type=volume,source=$bootstrap,target=/zitadel/bootstrap" "$tag" -ec 'test -s /zitadel/bootstrap/login-client.pat; chown 1001 /zitadel/bootstrap/login-client.pat; chmod 0400 /zitadel/bootstrap/login-client.pat'
compose up -d --wait --wait-timeout 240
# Both the configured CLI probe and actual restricted ingress must work.
compose exec -T proxy traefik healthcheck --ping=true --ping.entrypoint=web --entrypoints.web.address=:80
[[ "$(curl --noproxy '*' -fsS --max-time 10 "http://127.0.0.1:$port/ping")" == OK ]] || fail 'Proxy ping failed through restricted ingress'
[[ "$(compose exec -T zitadel-login id -u)" == 1001 ]] || fail 'Login not running as nonroot'
[[ "$(compose port proxy 80)" == "127.0.0.1:$port" ]] || fail 'Unexpected published port'
[[ "$(d inspect --format '{{range $p,$b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}}:{{.HostPort}}{{end}}{{end}}' "$(compose ps -q proxy)")" == "127.0.0.1:$port" ]] || fail 'Unexpected ingress binding'
for s in postgres zitadel-api zitadel-login; do [[ -z "$(d inspect --format '{{range $p,$b := .NetworkSettings.Ports}}{{if $b}}{{$p}}{{end}}{{end}}' "$(compose ps -q "$s")")" ]] || fail "Unexpected published port: $s"; done
[[ "$(d network inspect "${project}_backend" --format '{{.Internal}}')" == true ]] || fail 'Backend network is not internal'
base="http://localhost:$port/ui/v2/login"
probe(){ local got; got="$(curl --noproxy '*' -sS --max-time 25 -o "$3" -w '%{http_code}' "$base/$1")"; printf '%s -> %s (expected %s)\n' "$1" "$got" "$2"; [[ "$got" == "$2" ]] || fail "HTTP $1"; }
probe healthy 200 /dev/null
probe ready 200 /dev/null
probe login 400 /dev/null
probe komplyint/logo.svg 200 "$work/logo.svg"
probe komplyint/google-continue.png 200 "$work/google.png"
printf '%s  %s\n' "$logo" "$work/logo.svg" "$google" "$work/google.png" | sha256sum -c -
curl --noproxy '*' -fsS --max-time 25 "http://localhost:$port/.well-known/openid-configuration" > "$work/discovery.json"
python3 - "$work/discovery.json" "$port" <<'PY'
import json,sys
with open(sys.argv[1]) as f: d=json.load(f)
issuer='http://localhost:'+sys.argv[2]
assert d['issuer']==issuer and d['authorization_endpoint']==issuer+'/oauth/v2/authorize'
assert 'S256' in d['code_challenge_methods_supported']
PY
production > "$work/after"
cmp "$work/before" "$work/after" || fail 'Existing identity/container inventory changed; inspect separately'
mkdir "$stage/evidence"
for f in SHA256SUMS source-sha.txt upstream-sha.txt image-id.txt api-image.txt runtime-base.txt result.txt oidc-result.txt overlay-receipt.json security-lock-receipt.json LICENSE-login.txt LICENSE-upstream.txt pnpm-lock.yaml pnpm-workspace.yaml insights-package-lock.json; do cp "$work/release/$f" "$stage/evidence/"; done
printf 'api=%s\npostgres=%s\nproxy=%s\n' "$api" "$pg" "$proxy" > "$stage/evidence/runtime-digests.txt"
printf 'PASS: isolated nonroot preview, assets, readiness, discovery, loopback and existing identity inventory unchanged\n' > "$stage/evidence/host-result.txt"
success=1
compose ps
echo 'STAGED: isolated preview only; not live Insights, no production data, no Google linking.'
echo 'From desktop: ssh -N -L 18107:127.0.0.1:18107 ubuntu@51.75.61.214'
echo 'Open http://localhost:18107/ui/v2/login/loginname'
echo 'Synthetic account: zitadel-admin@zitadel.localhost'
echo "Read only the disposable password locally: sudo sed -n 's/^PREVIEW_PASSWORD=//p' $stage/preview.env"
echo 'Never use your real Komplyint credentials here. Remove preview when review finishes.'
