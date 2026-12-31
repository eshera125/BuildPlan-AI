#Requires -Version 5.1
param([switch]$Prod)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$priorHost = $env:APP_HOST
$priorPort = $env:APP_PORT
$priorRoot = $env:APP_ROOT_DIR
$rootDefaulted = $false

Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
try {
    if (-not (Test-Path -LiteralPath 'node_modules' -PathType Container)) {
        throw 'Зависимости не установлены. Сначала выполните .\scripts\setup.ps1.'
    }
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $npm) { throw 'npm не найден в PATH. Для исходников нужен Node.js 22.14.0+ с npm.' }
    if (-not $env:APP_HOST) { $env:APP_HOST = '127.0.0.1' }
    if (-not $env:APP_PORT) { $env:APP_PORT = '3000' }
    $url = "http://$($env:APP_HOST):$($env:APP_PORT)"

    if ($Prod) {
        Write-Host 'Сборка production-клиента и автономного сервера...' -ForegroundColor Cyan
        & $npm.Source run build:prod
        if ($LASTEXITCODE -ne 0) { throw "npm run build:prod: код $LASTEXITCODE. Сервер не запущен." }

        Write-Host "Запуск автономного сервера ($url)..." -ForegroundColor Cyan
        # The standalone entry point needs the source root to find the project .env.
        if ([string]::IsNullOrWhiteSpace($priorRoot)) {
            $env:APP_ROOT_DIR = (Get-Location).ProviderPath
            $rootDefaulted = $true
        }
        & $npm.Source run start:prod
        if ($LASTEXITCODE -ne 0) { throw "npm run start:prod: код $LASTEXITCODE." }
    }
    else {
        Write-Host "Запуск в режиме разработки ($url)..." -ForegroundColor Cyan
        & $npm.Source run dev
        if ($LASTEXITCODE -ne 0) { throw "npm run dev: код $LASTEXITCODE." }
    }
}
finally {
    if ($rootDefaulted) { $env:APP_ROOT_DIR = $priorRoot }
    $env:APP_HOST = $priorHost
    $env:APP_PORT = $priorPort
    Pop-Location
}
