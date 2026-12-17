@echo off
cd /d "%~dp0"
echo Running every detector on the photos in the photos folder.
echo The first run takes about 1 minute per photo (the big models are slow); re-runs are quick.
.venv\Scripts\python compare.py %*
if exist results\report.html start "" "results\report.html"
pause
