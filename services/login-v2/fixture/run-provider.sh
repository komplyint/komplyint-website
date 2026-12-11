#!/usr/bin/env bash
# Only use the upstream synthetic Compose fixture on a fresh hosted CI runner.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ && "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ ]]
root="$(realpath "$1")"
here="$(cd "$(dirname "$0")" && pwd)"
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
project="komp-login-ci-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}"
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
docker pull ghcr.io/zitadel/zitadel:v4.22.0
api="$(docker image inspect ghcr.io/zitadel/zitadel:v4.22.0 --format '{{index .RepoDigests 0}}')"
[[ "$api" =~ ^ghcr\.io/zitadel/zitadel@sha256:[0-9a-f]{64}$ ]]
docker image inspect "komplyint-login-v2:$GITHUB_SHA" >/dev/null
# Retain the official same-origin Traefik routes and separate fresh DB.
# Disable self-registration only within this ephemeral administrator fixture.
cat > "$tmp/komp.yml" <<YAML
services:
  zitadel-api:
    image: $api
    environment:
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_ALLOWREGISTER: "false"
      ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_ALLOWUSERNAMEPASSWORD: "true"
  zitadel-login:
    image: komplyint-login-v2:$GITHUB_SHA
    pull_policy: never
    environment:
      OTEL_SDK_DISABLED: "true"
YAML
compose=(docker compose --env-file "$tmp/fixture.env" -f "$root/deploy/compose/docker-compose.yml" -f "$root/deploy/compose/docker-compose.test.yml" -f "$tmp/komp.yml" -p "$project")
cleanup() {
  rc=$?
  trap - EXIT
  if ! "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1; then
    echo "Fixture cleanup failed" >&2
    rc=1
  fi
  rm -rf "$tmp"
  exit "$rc"
}
trap cleanup EXIT
"${compose[@]}" config --quiet
"${compose[@]}" up -d --wait --wait-timeout 240

# Real upstream startup credentials must remain mandatory. Test healthy/ready,
# invalid auth request and exact original assets through the running backend.
base=http://localhost:8888/ui/v2/login
curl --fail --silent --show-error --max-time 20 "$base/healthy" >/dev/null
curl --fail --silent --show-error --max-time 20 "$base/ready" >/dev/null
[[ "$(curl --silent --show-error --max-time 20 -o /dev/null -w '%{http_code}' "$base/login")" == 400 ]]
curl --fail --silent --show-error --max-time 20 "$base/komplyint/logo.svg" -o "$tmp/logo.svg"
curl --fail --silent --show-error --max-time 20 "$base/komplyint/google-continue.png" -o "$tmp/google-continue.png"
(cd "$tmp"; printf '%s\n' \
  '6cd1ec1c575c050a90717f031599581b953dcda712da0b90bf97d0f9db70794c  logo.svg' \
  '5fbc34ec74f1c13ce098fcb2f1702e039609564d65082ca79aaea4447e3af35e  google-continue.png' | sha256sum -c -)
echo 'PASS: actual backend readiness, malformed authentication request refusal, exact original assets'
# Never print credentials or save traces containing passwords or tokens.
export KOMP_FIXTURE_ADMIN_PAT="$("${compose[@]}" exec -T zitadel-api cat /zitadel/bootstrap/admin.pat)"
[[ -n "$KOMP_FIXTURE_ADMIN_PAT" ]]
printf '::add-mask::%s\n' "$KOMP_FIXTURE_ADMIN_PAT"
export PLAYWRIGHT_BASE_URL=http://localhost:8888
cd "$root"
pnpm --filter @zitadel/login exec playwright install --with-deps chromium
# The exact upstream admin smoke spec remains unmodified; no traces retained.
pnpm --filter @zitadel/compose exec playwright test tests/smoke.spec.ts --config playwright.config.ts --retries=0 --trace=off --reporter=line --workers=1
# Run added browser/factor cases with the already-installed Login V2 harness.
cp "$here/komplyint-provider.spec.ts" "$root/apps/login/acceptance/tests/komplyint-provider.spec.ts"
export LOGIN_BASE_URL=http://localhost:8888/ui/v2/login/
pnpm --filter @zitadel/login exec playwright test komplyint-provider.spec.ts --config acceptance/playwright.config.ts --retries=0 --trace=off --reporter=line --workers=1
unset KOMP_FIXTURE_ADMIN_PAT
mkdir -p "$here/../fixture-evidence"
printf '%s\n' "$api" > "$here/../fixture-evidence/api-image.txt"
docker image inspect "komplyint-login-v2:$GITHUB_SHA" --format '{{.Id}}' > "$here/../fixture-evidence/login-image-id.txt"
printf '%s\n' 'PASS: matched-provider health, readiness, malformed request, exact assets, administrator smoke and custom password/TOTP/branding browser tests' > "$here/../fixture-evidence/result.txt"
