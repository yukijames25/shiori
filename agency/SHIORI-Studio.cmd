@echo off
chcp 65001 >nul
setlocal
rem SHIORI Studio をダブルクリックで起動する（Windows）。
rem 既定は「AI を使わない」設定（SHIORI_STUDIO_NO_AI=1）。データはこの PC の agency\studio\data にだけ保存する。
cd /d "%~dp0"
title SHIORI Studio
where node >nul 2>nul
if errorlevel 1 goto nonode
for /f "tokens=1 delims=v." %%v in ('node -v') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 18 goto oldnode
if not defined SHIORI_STUDIO_NO_AI set SHIORI_STUDIO_NO_AI=1
echo.
echo SHIORI Studio を起動します。しばらくするとブラウザが開きます。
echo 開かないときは、下に出る http://127.0.0.1:... のアドレスをブラウザに貼り付けてください。
echo この黒い画面を閉じると SHIORI Studio も止まります。作業中は閉じないでください。
echo.
node studio\server.mjs --open
echo.
echo SHIORI Studio が止まりました。
pause
exit /b 0

:nonode
echo.
echo Node.js が見つかりません。
echo https://nodejs.org/ja から「LTS」と書かれた版を入れてから、もう一度このファイルをダブルクリックしてください。
echo （入れるのは最初の1回だけです。わからないときは、導入を担当した人に連絡してください。）
echo.
pause
exit /b 1

:oldnode
echo.
echo Node.js が古いです（18 以上が必要。いまは %NODEMAJOR%）。https://nodejs.org/ja から LTS 版を入れ直してください。
echo.
pause
exit /b 1
