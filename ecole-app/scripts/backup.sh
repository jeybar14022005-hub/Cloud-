#!/bin/sh
set -eu
DB="${DB_PATH:-./data/ecole-saas.db}"
UP="${UPLOAD_DIR:-./uploads}"
DEST="${BACKUP_DIR:-./backups}"
mkdir -p "$DEST"
STAMP=$(date +%Y%m%d-%H%M%S)
node -e 'const D=require("better-sqlite3");const d=new D(process.argv[1]);d.backup(process.argv[2]).then(()=>{d.close();process.exit(0);});' "$DB" "$DEST/ecole-$STAMP.db"
if [ -d "$UP" ]; then
  tar -czf "$DEST/uploads-$STAMP.tar.gz" "$UP"
fi
find "$DEST" -type f -mtime +30 -delete
echo "Sauvegarde: $DEST/ecole-$STAMP.db"
