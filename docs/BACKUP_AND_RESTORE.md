# Backup and restore

Configure BACKUP_DIR outside releases, MYSQL_CNF to a chmod 600 client option file, MYSQL_DATABASE, STORAGE_PATH and RETENTION_DAYS (default 14). Run bash scripts/backup.sh under a restricted service account. Optionally set ENCRYPTED_CONFIG_RECOVERY to a separately encrypted recovery file. The script creates a transaction-consistent database dump, compressed storage archive and checksum manifest, then atomically publishes the backup directory.

Use a maintenance window or coordinated snapshots where exact database/file point-in-time alignment is required. Copy verified encrypted backups to a separately owned computer or storage using SSH. Keep keys separately secured. Restore only to a new schema and empty directory during rehearsals. Verify SHA256SUMS, import the SQL with protected MySQL credentials, extract storage, check file permissions, start a test API and verify records and downloads.

## Local rehearsal

The actual backup script ran inside the isolated MySQL 8.4 container against the final three-migration schema and benchmark dataset. Both archives passed checksum verification. The database restored into a separate schema, and the restored private files matched all original hashes. Source and restored counts matched for 1,013 products, 4,019 variants, 17 orders and 22 invoices. Repeat on the production Ubuntu VPS and record recovery time before go-live.

