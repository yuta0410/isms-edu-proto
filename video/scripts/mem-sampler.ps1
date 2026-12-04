# 書き出し中のメモリ使用量を記録する（3秒ごと）。stop ファイルができたら終わる
# 記録：video/ の処理（node・書き出し用ブラウザ・ffmpeg）の合計の最大値と、PC全体の空きメモリの最小値
param([string]$StopFile, [string]$OutFile)
$maxMb = 0; $minFree = 99999; $n = 0
# 再開したときは、前回までの記録を引き継ぐ
if (Test-Path $OutFile) { $p = Get-Content $OutFile -Raw | ConvertFrom-Json; $maxMb = $p.peak_video_mb; $minFree = $p.min_free_gb; $n = $p.samples }
while (-not (Test-Path $StopFile)) {
  $sum = (Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*isms-edu-proto\video*' } | Measure-Object WorkingSetSize -Sum).Sum
  $mb = [int]($sum / 1MB)
  $free = [math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 2)
  if ($mb -gt $maxMb) { $maxMb = $mb }
  if ($free -lt $minFree) { $minFree = $free }
  $n++
  "{""peak_video_mb"":$maxMb,""min_free_gb"":$minFree,""samples"":$n}" | Set-Content -Encoding utf8 $OutFile
  Start-Sleep -Seconds 3
}
