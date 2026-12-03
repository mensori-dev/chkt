$ErrorActionPreference = "Continue"
Set-Location "C:\dev\chkt"
$log = Join-Path $env:TEMP "chkt-refresh.log"

function Log($m) {
  "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m" | Out-File $log -Append -Encoding utf8
}

$out = & py tools/build.py 2>&1
$out | Out-File $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) {
  Log "build exit $LASTEXITCODE"
  exit 1
}

& git add schedule.json
if ($LASTEXITCODE -ne 0) {
  Log "git add failed"
  exit 1
}

& git diff --cached --quiet
if ($LASTEXITCODE -eq 0) {
  Log "no changes"
  exit 0
}

& git -c user.name="chkt-bot" -c user.email="chkt-bot@local" commit -m "schedule auto update" *> $null
if ($LASTEXITCODE -ne 0) {
  Log "commit failed"
  exit 1
}

$push = & git push 2>&1
$push | Out-File $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) {
  Log "push failed"
  exit 1
}
Log "published"
