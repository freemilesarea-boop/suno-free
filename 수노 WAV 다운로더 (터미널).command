#!/bin/bash
# 더블클릭하면 터미널 창에서 실행되는 버전 (앱 버전이 느릴 때 사용)
cd "$(dirname "$0")" || exit 1
( git pull -q --ff-only >/dev/null 2>&1 & )
if [ ! -f node_modules/.installed ] || [ package.json -nt node_modules/.installed ]; then
  npm install --silent --no-audit --no-fund && touch node_modules/.installed
fi
mkdir -p logs
caffeinate -i node export-wav.js --app 2>&1 | tee logs/last-run.log
