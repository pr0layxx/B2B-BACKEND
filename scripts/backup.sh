#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${BACKUP_DIR:?Set BACKUP_DIR}"
: "${MYSQL_CNF:?Set private MySQL client option file}"
: "${MYSQL_DATABASE:?Set schema}"
: "${STORAGE_PATH:?Set persistent storage}"
mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
tmp="$(mktemp -d "$BACKUP_DIR/.backup.XXXXXX")"
trap 'rm -rf -- "$tmp"' EXIT
mysqldump --defaults-extra-file="$MYSQL_CNF" --single-transaction --no-tablespaces "$MYSQL_DATABASE" | gzip > "$tmp/database.sql.gz"
tar -czf "$tmp/storage.tar.gz" -C "$STORAGE_PATH" .
if [[ -n "${ENCRYPTED_CONFIG_RECOVERY:-}" ]]; then
 [[ -f "$ENCRYPTED_CONFIG_RECOVERY" ]]
 install -m 600 "$ENCRYPTED_CONFIG_RECOVERY" "$tmp/config-recovery.encrypted"
 (cd "$tmp" && sha256sum database.sql.gz storage.tar.gz config-recovery.encrypted > SHA256SUMS)
else
 (cd "$tmp" && sha256sum database.sql.gz storage.tar.gz > SHA256SUMS)
fi
mv "$tmp" "$BACKUP_DIR/$stamp"
trap - EXIT
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime "+${RETENTION_DAYS:-14}" -exec rm -rf -- {} +

