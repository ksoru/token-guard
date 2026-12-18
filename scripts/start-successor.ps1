<#
 token-guard successor starter. Starts ONE successor session EARLY, while the lead still waits for agents.
 Usage: powershell -File start-successor.ps1 -WorkDir <project-folder> -JobsFile <jobs.md> [-Mailbox <dir>] [-Headless] [-Resume] [-LeadCwd <dir>]
 The context hook calls this itself (config autoStart); a person or the lead may call it by hand too.
 DEFAULT = visible: a new tab in the current Windows Terminal window (wt.exe -w 0 new-tab ...) running the normal
 INTERACTIVE claude via successor-tab.ps1; if wt.exe is missing, a new PowerShell window instead.
 -Headless = old behaviour: hidden `claude -p`, log in the state dir. -Resume = branch/work already exist, a
 replacement successor continues from where the previous one stopped (prompt says so).
 Env TOKEN_GUARD_WT overrides the wt.exe path (tests).
 Refused if config enabled:false or env TOKEN_GUARD_RESTART=0 (config visible:false = headless). Guards: lock file (one at a time), 30 min cooldown, max 3 starts/day
 (TOKEN_GUARD_MAX_PER_DAY), log file in the state dir (it holds only claude's output, never env or secrets).
 The long prompt is written to <Mailbox>\successor-prompt.md and the session gets a one-line prompt pointing at it,
 so no quoting problems. Flags used (verified in `claude --help`): -p, --permission-mode, --output-format.
 Exit codes: 0 started, 1 refused (reason printed).
#>
param([Parameter(Mandatory)][string]$WorkDir, [Parameter(Mandatory)][string]$JobsFile, [string]$Mailbox, [switch]$Headless, [switch]$Resume, [string]$LeadCwd = (Get-Location).Path)
$ErrorActionPreference = 'Stop'
function Refuse($m) { Write-Output "token-guard: not starting successor - $m"; exit 1 }
if (-not (Test-Path -LiteralPath $WorkDir -PathType Container)) { Refuse "WorkDir not found: $WorkDir" }
if (-not (Test-Path -LiteralPath $JobsFile -PathType Leaf)) { Refuse "JobsFile not found: $JobsFile" }
$WorkDir = (Resolve-Path -LiteralPath $WorkDir).Path; $JobsFile = (Resolve-Path -LiteralPath $JobsFile).Path
if (-not $Mailbox) { $Mailbox = Join-Path $WorkDir '.token-guard\mailbox' }
$dir = if ($env:TOKEN_GUARD_STATE_DIR) { $env:TOKEN_GUARD_STATE_DIR } elseif ($env:CLAUDE_PLUGIN_DATA) { $env:CLAUDE_PLUGIN_DATA } else { Join-Path $HOME '.claude\token-guard-state' }
New-Item -ItemType Directory -Force $dir, $Mailbox | Out-Null
$env:TOKEN_GUARD_STATE_DIR = $dir   # lib.js reads the same state dir / config.json
$cfg = (& node (Join-Path $PSScriptRoot 'lib.js') config | Out-String) | ConvertFrom-Json
if (-not $cfg.enabled -or $env:TOKEN_GUARD_RESTART -eq '0') { Refuse 'disabled (config enabled:false or TOKEN_GUARD_RESTART=0)' }
if (-not $cfg.visible) { $Headless = [switch]$true }
$lock = Join-Path $dir 'successor.lock'; $stf = Join-Path $dir 'successor-state.json'
# lock: stale after 6h so a crash cannot block forever
if (Test-Path $lock) { if (((Get-Date) - (Get-Item $lock).LastWriteTime).TotalHours -lt 6) { Refuse 'a successor is running (lock)' } else { Remove-Item $lock -Force } }
$st = @{ day = ''; count = 0; last = '2000-01-01T00:00:00' }
if (Test-Path $stf) { $j = Get-Content $stf -Raw | ConvertFrom-Json; $st = @{ day = $j.day; count = [int]$j.count; last = $j.last } }
$today = (Get-Date).ToString('yyyy-MM-dd'); if ($st.day -ne $today) { $st.day = $today; $st.count = 0 }
$max = if ($env:TOKEN_GUARD_MAX_PER_DAY) { [int]$env:TOKEN_GUARD_MAX_PER_DAY } else { 3 }
if ($st.count -ge $max) { Refuse "daily limit $max reached" }
if (((Get-Date) - [datetime]$st.last).TotalMinutes -lt 30) { Refuse 'cooldown: last start under 30 minutes ago' }
$mb = Join-Path $PSScriptRoot 'mailbox.js'
# The prompt the successor reads. Keep in sync with README "Successor sessions".
$resumeText = if ($Resume) { "THIS IS A REPLACEMENT SUCCESSOR: a previous successor already worked here, so the branch successor/<topic> and some work exist. BEFORE anything else read the mailbox (both files, node `"$mb`" tail `"$Mailbox`" 20), the handoff file, git status and git log, and continue from where the previous one stopped; do not redo finished jobs.`n" } else { '' }
$sleepText = if ($cfg.sleepRule) { "6. If the user does not answer a question for about a minute they are asleep: write the open question into the handoff file and continue with jobs that need no decision.`n" } else { '' }
$p = @"
$($resumeText)You are the SUCCESSOR session. A LEAD session is still running in the same folder, waiting for its subagents; its context is large, so you start early and take the new jobs now.
Work folder: $WorkDir
Job list (read it first): $JobsFile
Mailbox directory: $Mailbox
 - lead-to-successor.jsonl : lines the lead wrote to you. successor-to-lead.jsonl : lines you write.
 - Each line is one JSON object {ts, from, type, text}; type is info|question|done|handover.
 - At the START of EVERY work step run: node "$mb" read-new "$Mailbox" successor   (prints only new lines; cheap).
 - When you finish a job or need a decision run: node "$mb" append "$Mailbox" successor <done|question|info> "<text>"
RULES
0. FIRST ACTION, before anything else: node "$mb" append "$Mailbox" successor info "successor online"   (the lead is only closed after it sees this line)
1. Two sessions never edit the same files. This folder is YOURS: the lead moves to its own git worktree (../<repo>-lead, branch lead/<topic>). You work on your own git branch: git switch -c successor/<topic>. Never commit to main; the lead merges to main after you send a done line. If you start subagents with worktree isolation, the folder must be trusted.
2. The handoff file is edited by one session at a time: the lead until it sends a handover line, you after that.
3. If the file $Mailbox\lead-stopped.flag exists, the lead is gone: read the summary file named in its handover line, you now own everything (you may merge your branch yourself then).
4. If you need a decision and get no answer, write a question line, note the assumption you took in the handoff file, and continue with other jobs.
5. At 300k tokens of context: save progress to the handoff file, append a handover line to the lead (or, if the lead is gone, just stop) and stop.
$($sleepText)Start now: read the job list, check the mailbox, then work.
"@
Set-Content -LiteralPath (Join-Path $Mailbox 'successor-prompt.md') -Value $p -Encoding UTF8
if (Test-Path (Join-Path $Mailbox 'lead-stopped.flag')) { Remove-Item (Join-Path $Mailbox 'lead-stopped.flag') -Force } # new run: stale flag would mislead
# autoTrust: only a folder equal to / inside / the parent of the LEAD's own folder (which the user already trusted)
function Norm($x) { try { (Resolve-Path -LiteralPath $x -ErrorAction Stop).Path.TrimEnd('\','/').ToLower() } catch { '' } }
$w = Norm $WorkDir; $l = Norm $LeadCwd
if ($cfg.autoTrust -and $w -and $l -and ($w -eq $l -or $w.StartsWith($l + '\') -or $l.StartsWith($w + '\'))) {
  $tr = (& node (Join-Path $PSScriptRoot 'trust-folder.js') $WorkDir | Out-String).Trim()
  Write-Output "token-guard: autoTrust: $tr"
}
New-Item -ItemType File -Force $lock | Out-Null
$st.count++; $st.last = (Get-Date).ToString('s'); ($st | ConvertTo-Json) | Set-Content $stf
$pf = Join-Path $Mailbox 'successor-prompt.md'
if ($Headless) {
$log = Join-Path $dir ("successor-{0}.log" -f (Get-Date).ToString('yyyyMMdd-HHmmss'))
$short = "You are the successor session. Read $pf and follow it."
# The lock is removed when the child exits.
$cmd = "try { Set-Location -LiteralPath '$($WorkDir -replace "'","''")'; claude -p '$($short -replace "'","''")' --permission-mode auto --output-format text *> '$log' } finally { Remove-Item '$lock' -Force -ErrorAction SilentlyContinue }"
Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-Command',$cmd
Write-Output "token-guard: started headless successor session, log: $log, mailbox: $Mailbox"
exit 0
}
# Visible: all values go as quoted -File parameters (a wt tab does not inherit this shell's env).
$tab = Join-Path $PSScriptRoot 'successor-tab.ps1'
$tabArgs = "-NoProfile -NoExit -File `"$tab`" -WorkDir `"$WorkDir`" -PromptFile `"$pf`" -Lock `"$lock`" -StateDir `"$dir`""
$wt = if ($env:TOKEN_GUARD_WT) { $env:TOKEN_GUARD_WT } else { (Get-Command wt.exe -ErrorAction SilentlyContinue).Source }
if ($wt) {
  Start-Process $wt -ArgumentList "-w 0 new-tab --title successor -d `"$WorkDir`" powershell $tabArgs"
  Write-Output "token-guard: started VISIBLE successor in a new Windows Terminal tab, mailbox: $Mailbox"
} else {
  Start-Process powershell -ArgumentList $tabArgs
  Write-Output "token-guard: wt.exe not found; started successor in a new PowerShell window, mailbox: $Mailbox"
}
