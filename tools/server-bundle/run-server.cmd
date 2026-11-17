@echo off
rem Runs the SCP Talk server (started by the "SCP Talk Server" scheduled task).
cd /d "%~dp0"
if not exist logs mkdir logs
rem Start a new log when the old one passes 50 MB.
for %%F in (logs\server.log) do if %%~zF GTR 52428800 move /y logs\server.log logs\server.old.log >nul
bin\scptalk-server.exe -env config\scptalk.env serve >> logs\server.log 2>&1
