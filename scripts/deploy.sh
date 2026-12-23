#!/usr/bin/env bash
set -euo pipefail
umask 027
release_id="${1:?Release ID required}"
bundle="${2:?Release tarball path required}"
[[ "$release_id" =~ ^[0-9a-f]{40}$ ]]
root=/opt/cozzon
release="$root/releases/$release_id"
mkdir -p "$release"
tar -xzf "$bundle" -C "$release"
ln -s "$root/shared/.env" "$release/.env"
cd "$release"
npm ci
npm run db:generate
npm run build
# Deploy migrations before switching the application. Use a separate migration
# URL through the protected shell environment if configured.
if [[ -n "${MIGRATION_DATABASE_URL:-}" ]]; then
 DATABASE_URL="$MIGRATION_DATABASE_URL" npm run db:migrate
else
 npm run db:migrate
fi
npm run preflight
old="$(readlink -f "$root/current" || true)"
ln -s "$release" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
pm2 startOrReload deployment/ecosystem.cjs --update-env
for attempt in {1..20}; do
 if curl --fail --silent --max-time 3 http://127.0.0.1:3000/health/ready >/dev/null; then
  pm2 save
  exit 0
 fi
 sleep 2
done
if [[ -n "$old" && -d "$old" ]]; then
 ln -s "$old" "$root/current.next"
 mv -Tf "$root/current.next" "$root/current"
 pm2 startOrReload "$root/current/deployment/ecosystem.cjs" --update-env
fi
echo "Health check failed; review migration compatibility and deployment logs" >&2
exit 1

