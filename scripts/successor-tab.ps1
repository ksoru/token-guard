<#
 token-guard: runs INSIDE the new Windows Terminal tab (or fallback window) opened by start-successor.ps1.
 Sets the working folder, marks this shell as the successor (so the SessionStart hook records it as
 successor-session.json, never as the lead), then starts the INTERACTIVE claude with a one-line prompt that
 points at the prompt file (positional [prompt] argument, verified in `claude --help`; no -p = normal console view).
 The lock is removed when claude exits. The tab stays open afterwards (-NoExit in the caller).
#>
param([Parameter(Mandatory)][string]$WorkDir, [Parameter(Mandatory)][string]$PromptFile,
      [string]$Lock, [string]$StateDir)
$env:TOKEN_GUARD_ROLE = 'successor'
if ($StateDir) { $env:TOKEN_GUARD_STATE_DIR = $StateDir }  # a wt tab does not inherit the caller's env
try {
  Set-Location -LiteralPath $WorkDir
  claude --permission-mode auto "You are the successor session. Read $PromptFile and follow it."
} finally { if ($Lock) { Remove-Item -LiteralPath $Lock -Force -ErrorAction SilentlyContinue } }
