$ErrorActionPreference = "Stop"
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $src "function.zip"
$tmp = Join-Path $env:TEMP "chkt-yandex-zip"

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $tmp | Out-Null
Copy-Item (Join-Path $src "handler.py") $tmp
Copy-Item (Join-Path $src "requirements.txt") $tmp
Copy-Item (Join-Path $src "..\build.py") $tmp
Copy-Item (Join-Path $src "..\parser.py") $tmp

Compress-Archive -Path (Join-Path $tmp "*") -DestinationPath $out -Force
"собрано: $out ($([math]::Round((Get-Item $out).Length / 1KB)) КБ)"
