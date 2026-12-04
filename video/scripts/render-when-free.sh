#!/usr/bin/env bash
# 空きメモリを確かめてから、研修動画を1本ずつ書き出す（林さんのPC向け）
# 使い方: bash scripts/render-when-free.sh "<教材ID> --policy=<規定ID>" ["..." ...]
# - 1本ごとに、空きメモリが MIN_FREE_GB（既定 2GB）以上になってから始める。CHECK_SEC（既定5分）ごとに確かめ、
#   WAIT_SEC（既定1時間）待っても足りなければ止める（終了コード 4）
# - 途中で止まったら、書き終わった区間を残したまま、続きの区間から自動で再開する（最大 MAX_RESUME 回、既定3回）
# - 書き出し中のメモリ使用量の最大値を out/<動画ID>.render.json の memory に記録する
cd "$(dirname "$0")/.."
MIN_FREE_GB=${MIN_FREE_GB:-2}
CHECK_SEC=${CHECK_SEC:-300}
WAIT_SEC=${WAIT_SEC:-3600}
MAX_RESUME=${MAX_RESUME:-3}
free_gb() { powershell -NoProfile -Command '[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB,2)' | tr -d '\r'; }
wait_free() {
  local name=$1 deadline=$(( $(date +%s) + WAIT_SEC ))
  while :; do
    local f; f=$(free_gb)
    echo "$(date +%H:%M:%S) [$name] 空きメモリ ${f}GB（条件 ${MIN_FREE_GB}GB 以上）"
    awk "BEGIN{exit !($f >= $MIN_FREE_GB)}" && return 0
    [ "$(date +%s)" -ge "$deadline" ] && return 1
    sleep "$CHECK_SEC"
  done
}
for lesson in "$@"; do
  name=${lesson%% *}
  policy=$(echo "$lesson" | grep -o -- '--policy=[^ ]*' | cut -d= -f2)
  id=$name${policy:+--$policy}
  mkdir -p work/logs
  stop="work/logs/$id.mem.stop"; memf="work/logs/$id.mem.json"
  rm -f "$stop" "$memf"
  attempt=0; code=1
  while [ $attempt -le "$MAX_RESUME" ]; do
    attempt=$((attempt+1))
    if ! wait_free "$name"; then
      echo "[$name] $((WAIT_SEC/60))分待っても ${MIN_FREE_GB}GB に届かないため、ここで止めます"; exit 4
    fi
    echo "$(date +%H:%M:%S) [$name] 書き出し $attempt 回目を始めます（ポート 3001）"
    rm -f "$stop"
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/mem-sampler.ps1 -StopFile "$stop" -OutFile "$memf" &
    npm run -s render -- $lesson >> "work/logs/render-$id.log" 2>&1
    code=$?
    touch "$stop"; wait
    echo "$(date +%H:%M:%S) [$name] $attempt 回目 終了コード $code（メモリ $(cat "$memf" 2>/dev/null)）"
    [ $code -eq 0 ] && break
    [ $attempt -le "$MAX_RESUME" ] && echo "[$name] 止まったので、書き終わった区間を残して続きから再開します（再開 $attempt/$MAX_RESUME 回目）"
  done
  [ $code -ne 0 ] && { echo "[$name] ${MAX_RESUME}回再開しても止まりました。ここで終わります"; exit $code; }
  node -e "
const fs=require('fs');const r='out/$id.render.json';const j=JSON.parse(fs.readFileSync(r,'utf8'));
const m=JSON.parse(fs.readFileSync('$memf','utf8').replace(/^\uFEFF/,''));
j.memory={...m,attempts:$attempt,resumes:$((attempt-1)),min_free_condition_gb:$MIN_FREE_GB,note:'peak_video_mb は video/ の処理（node・書き出し用ブラウザ・ffmpeg）の合計の最大値。min_free_gb は書き出し中のPC全体の空きメモリの最小値'};
fs.writeFileSync(r,JSON.stringify(j,null,2)+'\n')"
done
echo "すべて完了"
