#!/bin/bash
# 더블클릭하면 터미널 창에서 실행 (수노 WAV 다운로더 앱도 이걸 실행함)
cd "$(dirname "$0")" || exit 1
( git pull -q --ff-only >/dev/null 2>&1 & )
if [ ! -f node_modules/.installed ] || [ package.json -nt node_modules/.installed ]; then
  npm install --omit=dev --silent --no-audit --no-fund && touch node_modules/.installed
fi
mkdir -p logs
echo "수노 WAV 다운로더 실행 중... (이 창은 진행 상황 표시용 — 닫으면 멈춤)"
caffeinate -i node export-wav.js --app 2>&1 | tee logs/last-run.log
echo
echo "끝났습니다. 이 창은 닫아도 돼요."

