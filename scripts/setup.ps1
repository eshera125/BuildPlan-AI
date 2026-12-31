#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
# В PS 7.3+ тоже обрабатываем нативные ошибки ниже, с именем команды и кодом.
$PSNativeCommandUseErrorActionPreference = $false

Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
try {
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node -or -not $npm) { throw 'Для запуска из исходников нужны Node.js 22.14.0+ и npm в PATH.' }
    if (-not (Test-Path -LiteralPath 'package-lock.json' -PathType Leaf)) {
        throw 'Не найден package-lock.json. Установка без зафиксированных версий отменена.'
    }

    $nodeVersion = & $node.Source --version
    if ($LASTEXITCODE -ne 0) { throw "node --version: код $LASTEXITCODE." }
    $nodeVersion = ([string]$nodeVersion).Trim()
    if ($nodeVersion -notmatch '^v\d+\.\d+\.\d+$' -or [version]($nodeVersion.Substring(1)) -lt [version]'22.14.0') {
        throw "Обнаружен Node.js '$nodeVersion'; требуется стабильная версия 22.14.0 или новее со встроенным node:sqlite."
    }

    # Недостаточно сравнить номер версии: SQLite должен реально открыть БД и выполнить запрос.
    & $node.Source --no-warnings -e "const {DatabaseSync} = require('node:sqlite'); const db = new DatabaseSync(':memory:'); try { if (db.prepare('SELECT 1 AS ok').get().ok !== 1) process.exitCode = 1; } finally { db.close(); }"
    if ($LASTEXITCODE -ne 0) { throw "Проверка node:sqlite не пройдена: код $LASTEXITCODE." }

    $npmVersion = & $npm.Source --version
    if ($LASTEXITCODE -ne 0) { throw "npm --version: код $LASTEXITCODE." }
    Write-Host "Node.js $nodeVersion; npm $npmVersion; тестовая БД SQLite в памяти проверена."

    Write-Host 'Установка зависимостей по package-lock.json...'
    & $npm.Source ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci: код $LASTEXITCODE. Автотесты не запускались." }

    Write-Host 'Запуск автотестов...'
    # Каждая тестовая БД использует собственную папку backups. Не направлять
    # тестовые резервные копии в общий рабочий каталог, заданный пользователем.
    $priorBackupsDir = $env:APP_BACKUPS_DIR
    try {
        $env:APP_BACKUPS_DIR = $null
        & $npm.Source test
        if ($LASTEXITCODE -ne 0) { throw "npm test: код $LASTEXITCODE." }
    }
    finally {
        $env:APP_BACKUPS_DIR = $priorBackupsDir
    }

    Write-Host 'Готово. Для запуска: .\scripts\start.ps1 (разработка) или .\scripts\start.ps1 -Prod (production).' -ForegroundColor Green
}
finally {
    Pop-Location
}
