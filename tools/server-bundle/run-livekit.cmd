@echo off
rem Runs LiveKit for calls and meetings (started by the "SCP Talk LiveKit" scheduled task).
cd /d "%~dp0"
if not exist logs mkdir logs
for %%F in (logs\livekit.log) do if %%~zF GTR 52428800 move /y logs\livekit.log logs\livekit.old.log >nul
bin\livekit-server.exe --config config\livekit.yaml >> logs\livekit.log 2>&1
