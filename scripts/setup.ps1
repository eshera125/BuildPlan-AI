$ErrorActionPreference = "Stop"

Write-Host "BuildPlan AI — локальная настройка (P0 Foundation)" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js не найден. Установите Node.js 20+ (рекомендуется 22 LTS) и повторите запуск."
}

$nodeVersion = node -v
$npmVersion = npm -v
Write-Host "Обнаружен Node.js $nodeVersion, npm $npmVersion"

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "Создан локальный файл .env из .env.example (секреты не требуются для P0)."
}

Write-Host "Установка зависимостей npm..."
npm install

Write-Host "Запуск автотестов расчётного ядра и API..."
npm test

Write-Host "Готово. Запустите приложение командой: .\scripts\start.ps1" -ForegroundColor Green
