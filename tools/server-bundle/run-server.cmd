@echo off
rem Runs the SCP Talk server (started by the "SCP Talk Server" scheduled task).
cd /d "%~dp0"
if not exist logs mkdir logs
rem The server log: one file per day (logs\server-YYYY-MM-DD.log), older days
rem compressed (.gz), kept 365 days (the law asks for at least 90).
set SCP_LOG_DIR=logs
set SCP_LOG_KEEP_DAYS=365
rem Keep the old single log file under its own name.
if exist logs\server.log move /y logs\server.log logs\server-before-daily.log >nul
rem Anything printed before the log opens (start-up errors) goes here.
for %%F in (logs\console.log) do if %%~zF GTR 10485760 move /y logs\console.log logs\console.old.log >nul
bin\scptalk-server.exe -env config\scptalk.env serve >> logs\console.log 2>&1
