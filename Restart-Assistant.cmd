@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_browser_assistant.ps1" -Restart -NoBrowser -Overlay -Notify
