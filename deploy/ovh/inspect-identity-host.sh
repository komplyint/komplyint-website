#!/usr/bin/env bash
# Read-only: never print container environment, credentials, or config contents.
set -euo pipefail
printf '%s\n' '=== IDENTITY RUNTIME INVENTORY ==='
mapfile -t names < <(docker ps -a --format '{{.Names}} {{.Image}}' | awk 'tolower($0) ~ /zitadel|identity|komplyint-insights/ {print $1}')
if ((${#names[@]} == 0)); then
  echo 'No matching containers found; verify the identity host.'
  exit 1
fi
for name in "${names[@]}"; do
  docker inspect --format 'Container: {{.Name}} | Image: {{.Config.Image}} | Status: {{.State.Status}}' "$name"
  image=$(docker inspect --format '{{.Image}}' "$name")
  docker image inspect --format 'Image ID: {{.Id}} | Version: {{index .Config.Labels "org.opencontainers.image.version"}} | Revision: {{index .Config.Labels "org.opencontainers.image.revision"}} | Digests: {{json .RepoDigests}}' "$image"
done
printf '%s\n' '=== CURRENT ADMIN CANDIDATE ==='
if curl -fsS --max-time 10 http://127.0.0.1:18105/healthz >/dev/null; then
  echo 'ID-002C loopback health: PASS'
else
  echo 'ID-002C loopback health: NOT VERIFIED'
fi
printf '%s\n' 'Read-only inventory complete. No provider, DNS, container or Caddy changes.'
