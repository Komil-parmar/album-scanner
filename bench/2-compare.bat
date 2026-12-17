@echo off
cd /d "%~dp0"
echo Running every detector on the photos you marked. Offline: nothing leaves this laptop.
echo The first run takes about 1 minute per photo (the big models are slow); re-runs are quick.
.venv\Scripts\python compare.py %*
if exist results\report.html start "" "results\report.html"
if exist results\disagree.html start "" "results\disagree.html"
pause
