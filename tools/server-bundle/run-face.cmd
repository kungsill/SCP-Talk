@echo off
rem Runs the SCP Talk face service (started by the "SCP Talk Face" scheduled task).
rem It listens on 127.0.0.1 only and reads SCP_FACE_URL / SCP_FACE_TOKEN from config\scptalk.env.
cd /d "%~dp0"
if not exist logs mkdir logs
for %%F in (logs\face.log) do if %%~zF GTR 52428800 move /y logs\face.log logs\face.old.log >nul
set PYTHONUTF8=1
face\python\python.exe -I face\face_service.py --env config\scptalk.env >> logs\face.log 2>&1
