param(
    [switch]$Prod
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path "node_modules")) {
    Write-Error "Зависимости не установлены. Сначала выполните: .\scripts\setup.ps1"
}

if (-not $env:APP_HOST) { $env:APP_HOST = "127.0.0.1" }
if (-not $env:APP_PORT) { $env:APP_PORT = "3000" }

if ($Prod) {
    Write-Host "Сборка и запуск BuildPlan AI (MVP production) на http://$($env:APP_HOST):$($env:APP_PORT) ..." -ForegroundColor Cyan
    npm run build
    npm start
} else {
    Write-Host "Запуск BuildPlan AI (MVP) на http://$($env:APP_HOST):$($env:APP_PORT) ..." -ForegroundColor Cyan
    npm run dev
}
