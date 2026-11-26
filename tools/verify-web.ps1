param(
  [Parameter(Mandatory = $true)][string]$HostInputs,
  [Parameter(Mandatory = $true)][string]$BrowserInputs,
  [ValidateSet('all','open','matrix','startup','close','tests')][string]$Mode = 'all'
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $project
try {
  $env:COMBOLAB_TEST_HOST_INPUTS = $HostInputs
  $tests = @('stage2/protocol.test.mjs', 'stage4/reduce.test.mjs', 'stage4/process-ownership.test.mjs', 'stage5/test/reports.test.mjs', 'stage5/test/routes.test.mjs', 'stage5/test/runs.test.mjs')
  $checks = [ordered]@{ open = @('--open', '--verify-open-close'); matrix = @('--verify'); startup = @('--verify-startup-failure'); close = @('--verify-close-during-run') }
  $failed = $false
  if ($Mode -in @('tests','all')) {
    & node --test --test-isolation=none @tests
    $code = $LASTEXITCODE
    Write-Output "regression-exit=$code"
    $failed = $failed -or ($code -ne 0)
  }
  foreach ($key in $checks.Keys) {
    if ($Mode -ne 'all' -and $Mode -ne $key) { continue }
    $flags = $checks[$key]
    & node .\stage5\viewer.mjs @flags --host-inputs $HostInputs --browser-inputs $BrowserInputs
    $code = $LASTEXITCODE
    Write-Output "$key-exit=$code"
    $failed = $failed -or ($code -ne 0)
  }
  if ($failed) { exit 2 }
  exit 0
} finally {
  Remove-Item Env:COMBOLAB_TEST_HOST_INPUTS -ErrorAction SilentlyContinue
  Pop-Location
}
