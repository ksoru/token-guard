<#
 token-guard: closes the LEAD claude process after a finished handover. OFF unless env TOKEN_GUARD_CLOSE_LEAD=1.
 Usage: powershell -File close-lead.ps1 -Mailbox <dir> [-StateDir <dir>] [-ExpectedName claude.exe] [-WaitSeconds 10]
 Safety: closes ONLY the one process recorded in lead-session.json, and only if
   - the mailbox has a `handover` line AND lead-stopped.flag,
   - the pid still exists with the recorded image name AND the recorded start time (never kill by pid alone),
   - it is not the successor's recorded process.
 Closing: `taskkill /PID <pid>` (no /F, no /T: the tree and the terminal window are not touched), wait.
 A console process has no window, so this polite request is often ignored; then it is forced ONLY if
 TOKEN_GUARD_FORCE=1 (taskkill /F, still that single pid). Without it the script reports the lead still runs.
 The lead's tab closes by itself if its shell was started by wt with closeOnExit; otherwise the tab stays and shows
 the finished prompt. Exit codes: 0 closed, 1 refused or not closed (reason printed).
#>
param([Parameter(Mandatory)][string]$Mailbox, [string]$StateDir, [string]$ExpectedName = 'claude.exe', [int]$WaitSeconds = 10)
$ErrorActionPreference = 'Stop'
function Refuse($m) { Write-Output "token-guard: not closing lead - $m"; exit 1 }
if ($env:TOKEN_GUARD_CLOSE_LEAD -ne '1') { Refuse 'TOKEN_GUARD_CLOSE_LEAD is not 1' }
if (-not $StateDir) { $StateDir = if ($env:TOKEN_GUARD_STATE_DIR) { $env:TOKEN_GUARD_STATE_DIR } elseif ($env:CLAUDE_PLUGIN_DATA) { $env:CLAUDE_PLUGIN_DATA } else { Join-Path $HOME '.claude\token-guard-state' } }
$rec = Join-Path $StateDir 'lead-session.json'
if (-not (Test-Path -LiteralPath $rec)) { Refuse 'no lead-session.json (SessionStart hook has not recorded the lead)' }
$j = Get-Content -LiteralPath $rec -Raw | ConvertFrom-Json
# handover must be complete: a handover line AND the flag
$mf = Join-Path $Mailbox 'lead-to-successor.jsonl'
if (-not (Test-Path -LiteralPath (Join-Path $Mailbox 'lead-stopped.flag'))) { Refuse 'lead-stopped.flag missing (run handover.js first)' }
if (-not ((Test-Path -LiteralPath $mf) -and (Select-String -LiteralPath $mf -Pattern '"type":"handover"' -Quiet))) { Refuse 'no handover line in the mailbox' }
$procId = [int]$j.pid
$sf = Join-Path $StateDir 'successor-session.json'
if (Test-Path -LiteralPath $sf) { if ([int](Get-Content -LiteralPath $sf -Raw | ConvertFrom-Json).pid -eq $procId) { Refuse 'recorded lead pid is the successor' } }
function Get-Proc { Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue }
$p = Get-Proc
if (-not $p) { Refuse "process $procId does not exist (already closed?)" }
if ($p.Name -ne $ExpectedName -or $j.name -ne $ExpectedName) { Refuse "process $procId is '$($p.Name)', expected '$ExpectedName'" }
# start time must match the record within 2 s (same value from the same API, tolerance for rounding)
$delta = [math]::Abs(([datetime]$j.start).ToUniversalTime().Subtract($p.CreationDate.ToUniversalTime()).TotalSeconds)
if ($delta -gt 2) { Refuse "start time differs (pid $procId was reused by another process)" }
& taskkill /PID $procId *> $null   # polite request, single process
for ($i = 0; $i -lt $WaitSeconds -and (Get-Proc); $i++) { Start-Sleep -Seconds 1 }
if (Get-Proc) {
  if ($env:TOKEN_GUARD_FORCE -ne '1') { Refuse "lead $procId still running after $WaitSeconds s; set TOKEN_GUARD_FORCE=1 to force" }
  & taskkill /F /PID $procId *> $null; Start-Sleep -Milliseconds 500
  if (Get-Proc) { Refuse "lead $procId could not be stopped" }
}
Write-Output "token-guard: lead process $procId closed"
