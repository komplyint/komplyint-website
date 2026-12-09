#!/usr/bin/env bash
# Stage only; no DNS, Caddy, existing service or secret changes.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")"
fail(){ printf 'OVH stage blocked: %s\n' "$1" >&2; exit 1; }
for cmd in docker curl sha256sum ss flock awk; do command -v "$cmd" >/dev/null || fail "missing $cmd"; done
[[ "$(id -u)" -eq 0 ]] || fail 'run with sudo bash stage-image.sh'
exec 9>/run/lock/komplyint-website-stage.lock
flock -n 9 || fail 'another website stage is active'
sha256sum --check SHA256SUMS
sha="$(cat source-sha.txt)"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid source revision'
image="komplyint-website:$sha"
name="komplyint-web-stage-${sha:0:12}"
port=18098
docker info >/dev/null
if docker container inspect "$name" >/dev/null 2>&1; then fail "candidate container already exists: $name"; fi
[[ -z "$(ss -H -ltn "sport = :$port")" ]] || fail "port $port is already occupied; no existing service will be modified"
docker load --input website-image.tar.gz >/dev/null
[[ "$(docker image inspect "$image" --format '{{.Id}}')" == "$(cat image-id.txt)" ]] || fail 'image identity mismatch'
[[ "$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" == "$sha" ]] || fail 'image source mismatch'
docker run -d --name "$name" --label komplyint.role=website-stage --publish "127.0.0.1:$port:3000" --cap-drop ALL --security-opt no-new-privileges --memory 1g --cpus 1 --pids-limit 256 --log-opt max-size=10m --log-opt max-file=3 -e KOMPLYINT_RUNTIME_ENV=staging "$image" >/dev/null
ok=0
for i in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$port/api/release" | grep -Fq "\"commit\":\"$sha\""; then ok=1;break;fi
  sleep 2
done
if [[ "$ok" != 1 ]]; then
  docker rm -f "$name" >/dev/null
  fail 'candidate failed health check and was removed; existing services untouched'
fi
printf 'STAGED (loopback only): %s\nContainer: %s\nCommit: %s\n' "http://127.0.0.1:$port" "$name" "$sha"
printf 'No production switch, secret transfer or Caddy reload has occurred. Verify complete browser journey and SMTP separately.\n'
