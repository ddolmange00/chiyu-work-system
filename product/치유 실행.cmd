@echo off
chcp 65001 > nul
title 치유 업무 시스템
cd /d "%~dp0apps\desktop"

rem 빌드 산출물이 없거나 소스가 더 새로우면 먼저 만든다
if not exist "dist-main\main\index.js" goto build
if not exist "dist-renderer\index.html" goto build
goto run

:build
echo [1/2] 프로그램을 준비하는 중입니다. 처음 한 번은 1~2분 걸립니다.
call npm run build || goto fail
:run
echo [2/2] 치유 업무 시스템을 엽니다.
call npm start
exit /b 0

:fail
echo.
echo 준비하지 못했습니다. 위 오류 문구와 함께 설치 담당자에게 전달해 주세요.
pause
exit /b 1
