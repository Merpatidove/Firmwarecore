# Inspect the rig UI without flashing: build firmware, run the sim,
# open the previews folder. Usage: .\ui.ps1  (from hardware\sim)
$ErrorActionPreference = 'Stop'
$env:PATH += ';C:\Users\ThinkPad\.platformio\penv\Scripts'

Write-Host '== building firmware...' -ForegroundColor Cyan
Set-Location $PSScriptRoot\..\pico_sim
pio run | Select-String 'SUCCESS|FAILED|error'
if ($LASTEXITCODE -ne 0) { Write-Host 'build failed' -ForegroundColor Red; exit 1 }

Write-Host '== running rig sim (takes ~60s)...' -ForegroundColor Cyan
Set-Location $PSScriptRoot
Remove-Item previews\*.png -ErrorAction SilentlyContinue
# via cmd: rp2040js logs a harmless teardown warning on stderr at shutdown;
# cmd's 2>nul swallows it cleanly (PS Stop-preference would paint it red)
cmd /c "npx tsx rig-sim.ts ../pico_sim/.pio/build/pico/firmware.uf2 2>nul"
$sim = $LASTEXITCODE

Write-Host '== opening previews...' -ForegroundColor Cyan
Invoke-Item previews
if ($sim -ne 0) { Write-Host "sim exited $sim (see assertions above)" -ForegroundColor Yellow; exit $sim }
