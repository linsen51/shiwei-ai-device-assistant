@echo off
setlocal
pushd "%~dp0"
where py.exe >nul 2>nul
if not errorlevel 1 (
  py -3 -c "import sys; exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
  if not errorlevel 1 (
    py -3 server.py --open
    goto server_stopped
  )
)
where python.exe >nul 2>nul
if not errorlevel 1 (
  python -c "import sys; exit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
  if not errorlevel 1 (
    python server.py --open
    goto server_stopped
  )
)
echo Python 3.9 or newer is required for the full version.
echo You can open the standalone HTML demo without Python.
pause
goto done

:server_stopped
if errorlevel 1 pause
:done
popd
endlocal
