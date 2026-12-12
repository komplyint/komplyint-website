#!/usr/bin/env bash
# Only use the upstream synthetic Compose fixture on a fresh hosted CI runner.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ && "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]]
root="$(realpath "$1")"
here="$(cd "$(dirname "$0")" && pwd)"
mode="${2:-password}"
[[ "$mode" == password || "$mode" == oidc || "$mode" == customer || "$mode" == google ]]
candidate_sha="$GITHUB_SHA"
if [[ -n "${KOMP_FIXTURE_EXACT_GOOGLE_IMAGE_SHA:-}" ]]; then
  [[ ( "$mode" == customer || "$mode" == google ) && "$KOMP_FIXTURE_EXACT_GOOGLE_IMAGE_SHA" == 2e87948cf18aaa64fad7b175412e6c1da3d72aaf ]]
  candidate_sha="$KOMP_FIXTURE_EXACT_GOOGLE_IMAGE_SHA"
  [[ "$(docker image inspect "komplyint-login-v2:$candidate_sha" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" == "$candidate_sha" ]]
fi
export KOMP_FIXTURE_MODE="$mode"
export KOMP_FIXTURE_REPO="$(realpath "$here/../../..")"
[[ "$(git -C "$root" rev-parse HEAD)" == f880ef0fb5d9036863b7ff8215fbf01ee90db53f ]]
cd "$root/deploy/compose"
for pair in 'docker-compose.yml:c1d836c2b519614e73b67e0ec48c0b158f2060c9' \
            'docker-compose.test.yml:c4acb8bf2ea991463cd1bc5f6cb24a463d12b844' \
            '.env.test:d26de7d29c3d51782975b7d0d11d70ad51ea419c' \
            'tests/smoke.spec.ts:70735c202d38a85a96309946d4c949567ffb6afa'; do
  file="${pair%:*}"; want="${pair##*:}"
  [[ "$(git hash-object "$file")" == "$want" ]]
done
tmp="$(mktemp -d "$RUNNER_TEMP/komplyint-provider.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
project="komp-login-ci-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}-$mode"
# The upstream Compose test file supplies the bootstrap PAT and fixture-only
# administrator. Replace known bootstrap secrets with random disposable values.
export SMOKE_TEST_ADMIN_PASSWORD="Komp!$(openssl rand -hex 18)"
master="$(openssl rand -hex 16)"
session="$(openssl rand -hex 32)"
db="$(openssl rand -hex 24)"
for s in "$SMOKE_TEST_ADMIN_PASSWORD" "$master" "$session" "$db"; do printf '::add-mask::%s\n' "$s"; done
sed -e 's/^PROXY_HTTP_PUBLISHED_PORT=.*/PROXY_HTTP_PUBLISHED_PORT=127.0.0.1:8888/' \
    -e "s/^ZITADEL_MASTERKEY=.*/ZITADEL_MASTERKEY=$master/" \
    -e "s/^LOGIN_SESSION_COOKIE_SECRET=.*/LOGIN_SESSION_COOKIE_SECRET=$session/" \
    -e "s/^POSTGRES_ADMIN_PASSWORD=.*/POSTGRES_ADMIN_PASSWORD=$db/" \
    -e "s|^ZITADEL_DATABASE_POSTGRES_DSN=.*|ZITADEL_DATABASE_POSTGRES_DSN=postgresql://postgres:$db@postgres:5432/zitadel?sslmode=disable|" \
    -e "s/^SMOKE_TEST_ADMIN_PASSWORD=.*/SMOKE_TEST_ADMIN_PASSWORD=$SMOKE_TEST_ADMIN_PASSWORD/" \
    .env.test > "$tmp/fixture.env"
if [[ "$mode" != password ]]; then
  # The same public hostname strings are required by the unmodified Insights
  # code. In this disposable runner alone they resolve to loopback, with a
  # temporary private CA. Never send fixture credentials to the live issuer.
  sed -i -e 's/^ZITADEL_DOMAIN=.*/ZITADEL_DOMAIN=auth.komplyint.fi/' \
    -e 's/^ZITADEL_EXTERNALPORT=.*/ZITADEL_EXTERNALPORT=443/' \
    -e 's/^ZITADEL_EXTERNALSECURE=.*/ZITADEL_EXTERNALSECURE=true/' \
    -e 's/^ZITADEL_PUBLIC_SCHEME=.*/ZITADEL_PUBLIC_SCHEME=https/' "$tmp/fixture.env"
fi
# Exact released API digest observed in qualification 48886793214.
api=ghcr.io/zitadel/zitadel@sha256:03f2e7d52ca60eee277cc8938b2fe65c4d72c19fe86fa9bfc43710e92939d322
docker pull "$api"
docker image inspect "$api" >/dev/null
docker image inspect "komplyint-login-v2:$candidate_sha" >/dev/null
# Retain the official same-origin Traefik routes and separate fresh DB.
# Disable self-registration only within this ephemeral administrator fixture.
cat > "$tmp/komp.yml" <<YAML
services:
  zitadel-api:
    image: $api
    extra_hosts:
      - "auth.komplyint.fi:127.0.0.1"
      - "admin.komplyint.fi:127.0.0.1"
      - "account.komplyint.fi:127.0.0.1"
      - "host.docker.internal:host-gateway"
    environment:
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_ALLOWREGISTER: "false"
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_ALLOWUSERNAMEPASSWORD: "true"
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_FORCEMFA: "false"
  zitadel-login:
    image: komplyint-login-v2:$candidate_sha
    pull_policy: never
    user: nextjs
    extra_hosts:
      - "auth.komplyint.fi:127.0.0.1"
      - "admin.komplyint.fi:127.0.0.1"
      - "account.komplyint.fi:127.0.0.1"
      - "host.docker.internal:host-gateway"
    environment:
      OTEL_SDK_DISABLED: "true"
      EMAIL_VERIFICATION: "$([[ "$mode" == customer || "$mode" == google ]] && echo true || echo false)"
YAML
files=(-f "$root/deploy/compose/docker-compose.yml" -f "$root/deploy/compose/docker-compose.test.yml")
if [[ "$mode" == customer ]]; then
  # The exact v4.22.0 provider rejects private HTTP notification targets.
  # Keep the denylist intact. Mailpit is CI-only, no relay or public SMTP.
  # Digest observed in the previous actual CI, never resolve the tag again.
  mail_image=docker.io/axllent/mailpit@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d
  docker pull "$mail_image"
  cat > "$tmp/mail.yml" <<YAML
services:
  zitadel-api:
    networks: [zitadel, customer-mail]
  mailpit:
    image: $mail_image
    pull_policy: never
    environment:
      MP_DISABLE_VERSION_CHECK: "true"
      MP_MAX_MESSAGES: "20"
    networks: [customer-mail]
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    mem_limit: 128m
networks:
  customer-mail:
    internal: true
YAML
  files+=(-f "$tmp/mail.yml")
fi
if [[ "$mode" != password ]]; then
  [[ "$(git hash-object docker-compose.mode-local-tls.yml)" == 32c51dfd38e2f3b0116b95dbb2570f2cf15d58ef ]]
  [[ "$(git hash-object traefik-local-tls.yml)" == 2dfb690af70e507c8ed1703d664dc177c5b0539c ]]
  files+=(-f "$root/deploy/compose/docker-compose.mode-local-tls.yml")
  mkdir -p "$tmp/certs"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -subj '/CN=Komplyint isolated CI CA' -addext 'basicConstraints=critical,CA:TRUE' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$tmp/ca.key" -out "$tmp/ca.crt" >/dev/null 2>&1
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=auth.komplyint.fi' \
    -keyout "$tmp/certs/local.key" -out "$tmp/tls.csr" >/dev/null 2>&1
  printf '%s\n' 'subjectAltName=DNS:auth.komplyint.fi,DNS:admin.komplyint.fi,DNS:account.komplyint.fi' 'extendedKeyUsage=serverAuth' 'basicConstraints=critical,CA:FALSE' > "$tmp/tls.ext"
  openssl x509 -req -in "$tmp/tls.csr" -CA "$tmp/ca.crt" -CAkey "$tmp/ca.key" \
    -CAcreateserial -days 1 -extfile "$tmp/tls.ext" -out "$tmp/certs/local.crt" >/dev/null 2>&1
  rm -f "$tmp/ca.key"
  # Reuse the donor TLS config, adding the RP's exact host route only.
  cp traefik-local-tls.yml "$tmp/traefik.yml"
  cat >> "$tmp/traefik.yml" <<'YAML'
http:
  routers:
    insights-fixture:
      rule: Host(`admin.komplyint.fi`)
      entryPoints: [websecure]
      tls: {}
      service: insights-fixture
  services:
    insights-fixture:
      loadBalancer:
        servers:
          - url: http://host.docker.internal:18106
YAML
  if [[ "$mode" == customer || "$mode" == google ]]; then
    # The same isolated TLS route now terminates the real customer RP,
    # never the administrative relying party. Admin host remains unmapped.
    sed -i 's/admin\.komplyint\.fi/account.komplyint.fi/g' "$tmp/traefik.yml"
  fi
  cat >> "$tmp/komp.yml" <<YAML
  proxy:
    ports: !override
      - "127.0.0.1:443:443"
    volumes:
      - "$tmp/certs:/certs:ro"
      - "$tmp/traefik.yml:/etc/traefik/dynamic/local-tls.yml:ro"
    extra_hosts:
      - "host.docker.internal:host-gateway"
YAML
fi
compose=(docker compose --env-file "$tmp/fixture.env" "${files[@]}" -f "$tmp/komp.yml" -p "$project")
cleanup() {
  rc=$?
  trap - EXIT
  if ! "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1; then
    echo "Fixture cleanup failed" >&2
    rc=1
  fi
  if [[ -f "$tmp/hosts.original" ]]; then
    sudo cp "$tmp/hosts.original" /etc/hosts || rc=1
  fi
  if [[ -f "$tmp/nss.imported" ]]; then
    certutil -D -d "sql:$HOME/.pki/nssdb" -n "komplyint-ci-$GITHUB_RUN_ID" >/dev/null 2>&1 || rc=1
  fi
  rm -rf "$tmp"
  exit "$rc"
}
trap cleanup EXIT
"${compose[@]}" config --quiet
# Start the API first; transfer only the disposable Login Client token's
# ownership to the image's existing nonroot user. The bootstrap mount on the
# Login container remains read-only. Never adjust a production volume.
"${compose[@]}" up -d --wait --wait-timeout 240 postgres zitadel-api
bootstrap="${project}_zitadel-bootstrap"
[[ "$(docker volume inspect "$bootstrap" --format '{{index .Labels "com.docker.compose.project"}}')" == "$project" ]]
docker run --rm --network none --user 0:0 --entrypoint /bin/sh \
  --mount "type=volume,source=$bootstrap,target=/zitadel/bootstrap" \
  "komplyint-login-v2:$candidate_sha" -ec 'test -s /zitadel/bootstrap/login-client.pat; chown 1001 /zitadel/bootstrap/login-client.pat; chmod 0400 /zitadel/bootstrap/login-client.pat'
"${compose[@]}" up -d --wait --wait-timeout 240
if [[ "$mode" == customer ]]; then
  # No published ports at all: inspect and read the API inside the actual
  # disposable mail container instead of relying on Docker's internal-network
  # port-publishing behavior.
  mail_container="$("${compose[@]}" ps -q mailpit)"
  [[ "$mail_container" =~ ^[0-9a-f]{64}$ ]] || { echo 'Missing fixture mailbox container ID' >&2; exit 1; }
  [[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$mail_container")" == "$project" ]] || { echo 'Mailbox project mismatch' >&2; exit 1; }
  [[ "$(docker network inspect "${project}_customer-mail" --format '{{.Internal}}')" == true ]] || { echo 'Mailbox network is not internal' >&2; exit 1; }
  [[ "$(docker inspect --format '{{len .NetworkSettings.Networks}}' "$mail_container")" == 1 ]] || { echo 'Mailbox has additional network' >&2; exit 1; }
  [[ "$(docker inspect --format '{{range $p,$b := .NetworkSettings.Ports}}{{if $b}}{{$p}}{{end}}{{end}}' "$mail_container")" == "" ]] || { echo 'Mailbox has a published port' >&2; exit 1; }
  [[ "$(docker inspect --format '{{.State.Health.Status}}' "$mail_container")" == healthy ]] || { echo 'Mailbox unhealthy' >&2; exit 1; }
  docker exec "$mail_container" /bin/busybox wget -qO /dev/null http://127.0.0.1:8025/api/v1/messages
  export KOMP_FIXTURE_MAIL_CONTAINER="$mail_container"
  echo 'PASS: disposable internal SMTP catcher; no published ports; in-container REST probe'
fi
[[ "$("${compose[@]}" exec -T zitadel-login id -u)" == 1001 ]]
"${compose[@]}" exec -T zitadel-login sh -ec 'test -r /zitadel/bootstrap/login-client.pat; test -s /app/apps/login/public/komplyint/logo.svg; test -s /app/apps/login/public/komplyint/google-continue.png'

# Real upstream startup credentials must remain mandatory. Test healthy/ready,
# invalid auth request and exact original assets through the running backend.
base=http://localhost:8888/ui/v2/login
curlopts=(--noproxy '*' --silent --show-error --max-time 30)
if [[ "$mode" != password ]]; then
  base=https://auth.komplyint.fi/ui/v2/login
  curlopts+=(--resolve auth.komplyint.fi:443:127.0.0.1 --cacert "$tmp/ca.crt")
fi
# Report the exact failing path/status; retain strict assertions on every path.
probe() {
  local path="$1" want="$2" output="$3" actual
  actual="$(curl "${curlopts[@]}" -o "$output" -w '%{http_code}' "$base/$path")"
  printf 'Fixture GET /ui/v2/login/%s -> %s (expected %s)\n' "$path" "$actual" "$want"
  [[ "$actual" == "$want" ]]
}
probe healthy 200 /dev/null
probe ready 200 /dev/null
probe login 400 /dev/null
probe komplyint/logo.svg 200 "$tmp/logo.svg"
probe komplyint/google-continue.png 200 "$tmp/google-continue.png"
(cd "$tmp"; printf '%s\n' \
  '6cd1ec1c575c050a90717f031599581b953dcda712da0b90bf97d0f9db70794c  logo.svg' \
  '5fbc34ec74f1c13ce098fcb2f1702e039609564d65082ca79aaea4447e3af35e  google-continue.png' | sha256sum -c -)
echo 'PASS: actual backend readiness, malformed authentication request refusal, exact original assets'
# Never print credentials or save traces containing passwords or tokens.
# The official API image need not contain shell utilities. Read the admin PAT
# with the existing candidate's shell, no network and read-only fixture mount.
export KOMP_FIXTURE_ADMIN_PAT="$(docker run --rm --network none --user 0:0 --entrypoint /bin/cat \
  --mount "type=volume,source=$bootstrap,target=/zitadel/bootstrap,readonly" \
  "komplyint-login-v2:$candidate_sha" /zitadel/bootstrap/admin.pat)"
[[ -n "$KOMP_FIXTURE_ADMIN_PAT" ]]
printf '::add-mask::%s\n' "$KOMP_FIXTURE_ADMIN_PAT"
cd "$root"
pnpm --filter @zitadel/login exec playwright install --with-deps chromium
# Adapt the donor browser harness with no credential-bearing debug captures
# and no blanket TLS bypass. Keep the upstream test IDs and actual UI actions.
cat > "$root/apps/login/acceptance/komplyint.playwright.config.ts" <<'TS'
import {defineConfig,devices} from "@playwright/test";
export default defineConfig({
  testDir:"./tests", retries:0, workers:1, forbidOnly:true,
  reporter:"line", timeout:360000, globalTimeout:720000,
  use:{...devices["Desktop Chrome"], baseURL:process.env.LOGIN_BASE_URL,
    trace:"off", screenshot:"off", video:"off", ignoreHTTPSErrors:false,
    locale:"en-US", serviceWorkers:"block"}
});
TS
if [[ "$mode" == password ]]; then
  export PLAYWRIGHT_BASE_URL=http://localhost:8888
  # The exact upstream admin smoke spec remains unmodified.
  pnpm --filter @zitadel/compose exec playwright test tests/smoke.spec.ts --config playwright.config.ts --retries=0 --trace=off --reporter=line --workers=1
  cp "$here/komplyint-provider.spec.ts" "$root/apps/login/acceptance/tests/komplyint-provider.spec.ts"
  export LOGIN_BASE_URL=http://localhost:8888/ui/v2/login/
  pnpm --filter @zitadel/login exec playwright test komplyint-provider.spec.ts --config acceptance/komplyint.playwright.config.ts
else
  # Same Insights dependency installation and audit path as its own CI.
  npm install --prefix "$KOMP_FIXTURE_REPO/services/insights" --package-lock-only --ignore-scripts --no-audit --no-fund
  npm audit --prefix "$KOMP_FIXTURE_REPO/services/insights" --omit=dev --audit-level=high
  npm ci --prefix "$KOMP_FIXTURE_REPO/services/insights" --ignore-scripts --no-audit --no-fund
  # Only this disposable hosted runner is mapped to the fixture. The app
  # itself uses the actual issuer constants, real TLS, PKCE and JWT signatures.
  if ! command -v certutil >/dev/null; then sudo apt-get update -qq && sudo apt-get install -y -qq libnss3-tools; fi
  mkdir -p "$HOME/.pki/nssdb"
  if [[ ! -f "$HOME/.pki/nssdb/cert9.db" ]]; then certutil -N -d "sql:$HOME/.pki/nssdb" --empty-password; fi
  certutil -A -d "sql:$HOME/.pki/nssdb" -n "komplyint-ci-$GITHUB_RUN_ID" -t 'C,,' -i "$tmp/ca.crt"
  touch "$tmp/nss.imported"
  cp /etc/hosts "$tmp/hosts.original"
  printf '%s\n' '127.0.0.1 auth.komplyint.fi admin.komplyint.fi account.komplyint.fi' | sudo tee -a /etc/hosts >/dev/null
  export NODE_EXTRA_CA_CERTS="$tmp/ca.crt"
  unset NODE_TLS_REJECT_UNAUTHORIZED HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
  export NO_PROXY='localhost,127.0.0.1,auth.komplyint.fi,admin.komplyint.fi,account.komplyint.fi'
  # Traefik connects to the host-gateway address. Bind Insights only to
  # that private Docker bridge address, not the public runner interface.
  export KOMP_FIXTURE_GATEWAY="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')"
  [[ "$KOMP_FIXTURE_GATEWAY" =~ ^172\. ]]
  node -e 'const d=require("node:dns").promises;Promise.all(["auth.komplyint.fi","admin.komplyint.fi","account.komplyint.fi"].map(async x=>{const a=await d.lookup(x,{all:true});if(!a.length||a.some(y=>y.address!=="127.0.0.1"))throw Error("Nonloopback fixture DNS")})).catch(e=>{console.error(e.message);process.exit(1)})'
  if [[ "$mode" == customer ]]; then
    spec=customer-oidc.spec.ts
    cp "$here/customer-smtp-fixture.ts" "$root/apps/login/acceptance/tests/customer-smtp-fixture.ts"
  elif [[ "$mode" == google ]]; then
    spec=google-oidc.spec.ts
  else
    spec=insights-oidc.spec.ts
  fi
  cp "$here/$spec" "$root/apps/login/acceptance/tests/$spec"
  export LOGIN_BASE_URL=https://auth.komplyint.fi/ui/v2/login/
  pnpm --filter @zitadel/login exec playwright test "$spec" --config acceptance/komplyint.playwright.config.ts
fi
unset KOMP_FIXTURE_ADMIN_PAT
mkdir -p "$here/../fixture-evidence"
printf '%s\n' "$api" > "$here/../fixture-evidence/api-image.txt"
docker image inspect "komplyint-login-v2:$candidate_sha" --format '{{.Id}}' > "$here/../fixture-evidence/login-image-id.txt"
if [[ "$mode" == password ]]; then
  printf '%s\n' 'PASS: matched-provider health, readiness, malformed request, exact assets, administrator smoke and custom password/TOTP/branding browser tests' > "$here/../fixture-evidence/result.txt"
elif [[ "$mode" == oidc ]]; then
  printf '%s\n' 'PASS: actual TLS Insights OIDC code/PKCE, owner MFA, password-only and outsider denial, replay and logout' > "$here/../fixture-evidence/oidc-result.txt"
elif [[ "$mode" == customer ]]; then
  printf '%s\n' "$mail_image" > "$here/../fixture-evidence/mail-image.txt"
  printf '%s\n' 'PASS: real isolated customer registration, email verification, password recovery, account authorization, replay and logout; administrator registration remains denied' > "$here/../fixture-evidence/customer-result.txt"
else
  printf '%s\n' 'PASS: actual customer Google provider policy and redirect initiation, exact callback, cancellation and authorization separation; Google account completion NOT VERIFIED' > "$here/../fixture-evidence/google-result.txt"
fi
