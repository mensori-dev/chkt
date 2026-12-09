$ErrorActionPreference = "Stop"
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $src "function.zip"
$tmp = Join-Path $env:TEMP "chkt-yandex-zip"

if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Path $tmp | Out-Null
Copy-Item (Join-Path $src "handler.py") $tmp
Copy-Item (Join-Path $src "requirements.txt") $tmp
Copy-Item (Join-Path $src "..\build.py") $tmp
Copy-Item (Join-Path $src "..\parser.py") $tmp
Copy-Item (Join-Path $src "..\exams.py") $tmp

if (Test-Path $out) { Remove-Item $out -Force }
Compress-Archive -Path (Join-Path $tmp "*") -DestinationPath $out -Force
$kb = [math]::Round((Get-Item $out).Length / 1KB)
Write-Output "packed: $out ($kb KB)"
