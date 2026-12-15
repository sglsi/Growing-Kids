@echo off
chcp 65001 >nul
echo ============================================
echo  GrowingKids dev: allow LAN inbound for
echo  WeChat DevTools real-device debugging
echo  (port 8001 is the debug WebSocket)
echo ============================================
echo.

net session >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Not running as administrator.
  echo Please right-click this file and choose
  echo "Run as administrator", then run again.
  echo.
  pause
  exit /b 1
)

echo Removing any previous rule (idempotent)...
netsh advfirewall firewall delete rule name="GrowingKids-DevTools-8001" >nul 2>&1

echo Adding inbound allow rule for TCP 8001 ...
netsh advfirewall firewall add rule name="GrowingKids-DevTools-8001" dir=in action=allow protocol=TCP localport=8001 profile=any
if errorlevel 1 (
  echo.
  echo [FAILED] Could not add the firewall rule.
  pause
  exit /b 1
)

echo.
echo Current WLAN profile (Public blocks inbound by default):
powershell -NoProfile -Command "Get-NetConnectionProfile | Select-Object Name,NetworkCategory | Format-Table -AutoSize"
echo.
echo [OK] TCP 8001 inbound is now allowed on all profiles.
echo Phone should reach http://192.168.3.242:8001 (expect HTTP 426).
echo Then regenerate the real-device debugging QR in DevTools.
echo.
pause
