@echo off
rem Runs whisper-cli.mjs, the stand-in for whisper-cli in the checks.
node "%~dp0whisper-cli.mjs" %*
