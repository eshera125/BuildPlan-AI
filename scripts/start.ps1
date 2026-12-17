$ErrorActionPreference = "Stop"

Write-Host "Запуск BuildPlan AI (P0 Foundation) на http://127.0.0.1:3000 ..." -ForegroundColor Cyan

if (-not (Test-Path "node_modules")) {
    Write-Error "Зависимости не установлены. Сначала выполните: .\scripts\setup.ps1"
}

if (-not $env:APP_HOST) { $env:APP_HOST = "127.0.0.1" }
if (-not $env:APP_PORT) { $env:APP_PORT = "3000" }

npm run dev
