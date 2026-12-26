#!/usr/bin/env bash
# Starts a private Postgres in .pgdata on port 5433 (needs the Postgres binaries installed).
set -euo pipefail
cd "$(dirname "$0")/.."
BIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1); BIN=${BIN:-$(dirname "$(command -v initdb)")}
[ -d .pgdata ] || "$BIN/initdb" -D .pgdata -U twiggy -A trust -E UTF8 >/dev/null
"$BIN/pg_ctl" -D .pgdata status >/dev/null || "$BIN/pg_ctl" -D .pgdata -w -l .pgdata/server.log -o "-p 5433 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start
for d in twiggy twiggy_test; do "$BIN/createdb" -h 127.0.0.1 -p 5433 -U twiggy "$d" 2>/dev/null || true; done
echo "DATABASE_URL=postgres://twiggy@127.0.0.1:5433/twiggy"
