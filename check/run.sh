#!/usr/bin/env bash
# run.sh <exe> <label>: the window's own rules, then a sign-in on the public site
EXE="$1"; L="$2"
cat > key.ps1 <<'P'
$w = New-Object -ComObject WScript.Shell; $null = $w.AppActivate((Get-Process vero-desktop | Where-Object MainWindowTitle | Select-Object -First 1).Id); Start-Sleep -Milliseconds 400; $w.SendKeys('{TAB}'); Start-Sleep -Milliseconds 200; $w.SendKeys('{F5}')
P
export KEYCMD="powershell -ExecutionPolicy Bypass -File key.ps1"
node check/probe.mjs 8123 > probe.txt 2>&1 & P=$!
sleep 1; VERO_APP_URL=http://127.0.0.1:8123 "$EXE" > app.log 2>&1 &
wait $P; cat probe.txt; tail -4 app.log; taskkill //IM "$(basename "$EXE")" //F >/dev/null 2>&1; sleep 2
[ "$L" = old ] && timeout 150 node check/signin.mjs "$EXE" "$L-site-as-it-is"
timeout 150 node check/signin.mjs "$EXE" "$L-site-with-the-fix" list
true
