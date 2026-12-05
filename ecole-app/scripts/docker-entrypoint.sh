#!/bin/sh
set -eu

DB_FILE="${DB_PATH:-/app/data/ecole-saas.db}"
UP_DIR="${UPLOAD_DIR:-/app/uploads}"

if [ "$(id -u)" -eq 0 ]; then
  if [ "$DB_FILE" != ":memory:" ]; then
    DB_DIR="$(dirname "$DB_FILE")"
    mkdir -p "$DB_DIR"
    chown -R node:node "$DB_DIR"
  fi
  mkdir -p "$UP_DIR"
  chown -R node:node "$UP_DIR"
  export HOME=/home/node
  exec su-exec node "$@"
fi

exec "$@"
