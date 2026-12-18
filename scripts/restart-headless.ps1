<#
 token-guard restart helper. Starts ONE new headless session:  claude -p "<prompt>"
 Usage:  pwsh/powershell -File restart-headless.ps1 [-Prompt "resume handoff"] [-WorkDir <your-project-folder>] [-Manual]
 Allowed unless config enabled:false or env TOKEN_GUARD_RESTART=0. Guards: lock file (one at a time), 30 min cooldown,
 max 3 starts/day (TOKEN_GUARD_MAX_PER_DAY). Needs restart-request.json (written by the 300k hook)
 unless -Manual. Default prompt = config promptDefault (env TOKEN_GUARD_PROMPT overrides). Output goes to restart-<time>.log.
 Exit codes: 0 started, 1 refused (reason printed).
#>
param([string]$Prompt, [string]$WorkDir = (Get-Location).Path, [switch]$Manual)
$ErrorActionPreference = 'Stop'
function Refuse($m) { Write-Output "token-guard: not restarting - $m"; exit 1 }
$dir = if ($env:TOKEN_GUARD_STATE_DIR) { $env:TOKEN_GUARD_STATE_DIR } elseif ($env:CLAUDE_PLUGIN_DATA) { $env:CLAUDE_PLUGIN_DATA } else { Join-Path $HOME '.claude\token-guard-state' }
New-Item -ItemType Directory -Force $dir | Out-Null
$env:TOKEN_GUARD_STATE_DIR = $dir   # lib.js reads the same state dir / config.json
$cfg = (& node (Join-Path $PSScriptRoot 'lib.js') config | Out-String) | ConvertFrom-Json
if (-not $cfg.enabled -or $env:TOKEN_GUARD_RESTART -eq '0') { Refuse 'disabled (config enabled:false or TOKEN_GUARD_RESTART=0)' }
if (-not $Prompt) { $Prompt = $cfg.promptDefault }
$req = Join-Path $dir 'restart-request.json'; $lock = Join-Path $dir 'restart.lock'; $stf = Join-Path $dir 'restart-state.json'
if (-not $Manual -and -not (Test-Path $req)) { Refuse 'no restart-request.json (hook has not asked)' }
# lock: stale after 6h so a crash cannot block forever
if (Test-Path $lock) { if (((Get-Date) - (Get-Item $lock).LastWriteTime).TotalHours -lt 6) { Refuse 'another restart is running (lock)' } else { Remove-Item $lock -Force } }
$st = @{ day = ''; count = 0; last = '2000-01-01T00:00:00' }
if (Test-Path $stf) { $j = Get-Content $stf -Raw | ConvertFrom-Json; $st = @{ day = $j.day; count = [int]$j.count; last = $j.last } }
$today = (Get-Date).ToString('yyyy-MM-dd'); if ($st.day -ne $today) { $st.day = $today; $st.count = 0 }
$max = if ($env:TOKEN_GUARD_MAX_PER_DAY) { [int]$env:TOKEN_GUARD_MAX_PER_DAY } else { 3 }
if ($st.count -ge $max) { Refuse "daily limit $max reached" }
if (((Get-Date) - [datetime]$st.last).TotalMinutes -lt 30) { Refuse 'cooldown: last restart under 30 minutes ago' }
New-Item -ItemType File -Force $lock | Out-Null
$st.count++; $st.last = (Get-Date).ToString('s'); ($st | ConvertTo-Json) | Set-Content $stf
if (Test-Path $req) { Remove-Item $req -Force }
$log = Join-Path $dir ("restart-{0}.log" -f (Get-Date).ToString('yyyyMMdd-HHmmss'))
# Flags verified from `claude --help`: -p, --permission-mode (auto = classifier, no prompts), --output-format.
# The lock is removed when the child exits.
$cmd = "try { Set-Location -LiteralPath '$WorkDir'; claude -p '$($Prompt -replace "'","''")' --permission-mode auto --output-format text *> '$log' } finally { Remove-Item '$lock' -Force -ErrorAction SilentlyContinue }"
Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-Command',$cmd
Write-Output "token-guard: started headless session, log: $log"
