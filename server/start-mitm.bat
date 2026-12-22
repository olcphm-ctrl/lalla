@echo off
rem start-mitm.bat — starts the lalla MITM proxy on all interfaces, port 8443.
rem While this window is open, phones with the Lalla Proxy profile route through this PC.
rem Closing this window (or turning the PC off) stops the proxy for every phone.
node "%~dp0mitm.js" --host 0.0.0.0 --port 8443
echo.
echo proxy stopped (exit %errorlevel%)
pause
