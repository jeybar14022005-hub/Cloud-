#!/bin/sh
set -eu
DB="${DB_PATH:-./data/ecole.db}"
DEST="${BACKUP_DIR:-./backups}"
mkdir -p "$DEST"
STAMP=$(date +%Y%m%d-%H%M%S)
node -e "const D=require(\"better-sqlite3\");const d=new D(process.argv[1]);d.backup(process.argv[2]).then(()=>process.exit(0))" "$DB" "$DEST/ecole-$STAMP.db"
tar -czf "$DEST/uploads-$STAMP.tar.gz" "${UPLOAD_DIR:-./uploads}"
find "$DEST" -type f -mtime +30 -delete
echo "Sauvegarde: $DEST/ecole-$STAMP.db"
