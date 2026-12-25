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
signin() { # <label> [list]
  node check/live.mjs 8140 "$@" & P=$!; sleep 1; VERO_APP_URL=http://127.0.0.1:8140 "$EXE" > app.log 2>&1 &
  sleep 9; mkdir -p shots; powershell -Command "Add-Type -A System.Windows.Forms,System.Drawing; \$b=New-Object Drawing.Bitmap 1024,768; [Drawing.Graphics]::FromImage(\$b).CopyFromScreen(0,0,0,0,\$b.Size); \$b.Save('shots/$1.png')" || true
  wait $P; taskkill //IM "$(basename "$EXE")" //F >/dev/null 2>&1; sleep 2
}
[ "$L" = old ] && signin "$L-site-as-it-is"
signin "$L-site-with-the-fix" list
true
