#Requires -Version 5.1
<#
.SYNOPSIS
    Builds and packages the standalone BuildPlan-AI-Windows-x64-Portable.zip distribution.
.DESCRIPTION
    Assembles:
      - BuildPlan.exe (self-contained C#/.NET 10 WinForms launcher, win-x64)
      - runtime/node/node.exe (verified pinned Node.js 22 runtime with node:sqlite)
      - app/dist/ (Vite React production bundle)
      - app/dist-server/ (compiled standalone Express backend, zero Vite/tsx dependency)
      - app/node_modules/ (production runtime dependencies only via npm ci --omit=dev)
    Verifies zero confidential/user data leakage and runs a full live smoke test
    from a temporary directory containing spaces and Cyrillic characters.
#>
[CmdletBinding()]
param(
    [string]$ExpectedNodeVersion = "22.14.0",
    [string]$OutputDir = "release",
    [switch]$SkipSmokeTest
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $RepoRoot

try {
    Write-Host "=== 1. Verifying pinned Node.js 22 runtime with node:sqlite ===" -ForegroundColor Cyan
    $nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $nodeExeSource = $nodeCmd.Source
    $actualNodeVer = & $nodeExeSource -v
    if ($LASTEXITCODE -ne 0) { throw "node -v failed (exit $LASTEXITCODE)." }
    $actualNodeVer = ([string]$actualNodeVer).Trim()
    Write-Host "PowerShell version: $($PSVersionTable.PSVersion)"
    Write-Host "Found node: $nodeExeSource ($actualNodeVer)"

    if ($ExpectedNodeVersion -and ($actualNodeVer -ne "v$ExpectedNodeVersion")) {
        throw "Node.js version mismatch: expected v$ExpectedNodeVersion, got $actualNodeVer."
    }
    & $nodeExeSource --no-warnings -e "import('node:sqlite').then((m) => { if (!m.DatabaseSync) process.exit(1); console.log('node:sqlite verified'); })"
    if ($LASTEXITCODE -ne 0) {
        throw "Bundled Node.js runtime does not support node:sqlite."
    }

    Write-Host "=== 2. Building React client (dist) and standalone Express server (dist-server) ===" -ForegroundColor Cyan
    if (Test-Path "dist") { Remove-Item "dist" -Recurse -Force }
    if (Test-Path "dist-server") { Remove-Item "dist-server" -Recurse -Force }

    npm run build:prod
    if ($LASTEXITCODE -ne 0) { throw "npm run build:prod failed." }

    if (-not (Test-Path "dist/index.html")) { throw "dist/index.html missing after build." }
    if (-not (Test-Path "dist-server/server/prodServer.js")) { throw "dist-server/server/prodServer.js missing after build." }

    Write-Host "=== 3. Building self-contained BuildPlan.exe (.NET 10 win-x64) ===" -ForegroundColor Cyan
    $activeDotnetVer = dotnet --version
    if ($LASTEXITCODE -ne 0) { throw "dotnet --version failed (exit $LASTEXITCODE)." }
    $activeDotnetVer = ([string]$activeDotnetVer).Trim()
    Write-Host "Active .NET SDK (via global.json): $activeDotnetVer"
    if (-not $activeDotnetVer.StartsWith("10.0.")) {
        throw "Expected .NET 10.0.x SDK (via global.json), got $activeDotnetVer."
    }
    $launcherPublishDir = Join-Path $RepoRoot "release\_launcher_publish"
    if (Test-Path $launcherPublishDir) { Remove-Item $launcherPublishDir -Recurse -Force }

    dotnet publish "launcher/BuildPlan.Launcher.csproj" `
        -c Release `
        -r win-x64 `
        --self-contained true `
        -p:PublishSingleFile=true `
        -p:IncludeNativeLibrariesForSelfExtract=true `
        -p:EnableCompressionInSingleFile=true `
        -o $launcherPublishDir
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed." }

    $builtExe = Join-Path $launcherPublishDir "BuildPlan.exe"
    if (-not (Test-Path $builtExe)) { throw "BuildPlan.exe not produced at $builtExe." }

    Write-Host "=== 4. Staging clean portable distribution ===" -ForegroundColor Cyan
    $releaseRoot = Join-Path $RepoRoot $OutputDir
    $bundleName = "BuildPlan-AI-Windows-x64-Portable"
    $stageDir = Join-Path $releaseRoot $bundleName
    if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }

    $stageRuntimeNode = Join-Path $stageDir "runtime\node"
    $stageAppDir = Join-Path $stageDir "app"
    New-Item -ItemType Directory -Path $stageRuntimeNode -Force | Out-Null
    New-Item -ItemType Directory -Path $stageAppDir -Force | Out-Null

    # Copy launcher executable
    Copy-Item $builtExe (Join-Path $stageDir "BuildPlan.exe") -Force

    # Copy Node.js 22 runtime binary + license
    Copy-Item $nodeExeSource (Join-Path $stageRuntimeNode "node.exe") -Force
    $nodeLicense = Join-Path (Split-Path $nodeExeSource -Parent) "LICENSE"
    if (Test-Path $nodeLicense) {
        Copy-Item $nodeLicense (Join-Path $stageRuntimeNode "LICENSE") -Force
    }

    # Copy production client & server builds
    Copy-Item (Join-Path $RepoRoot "dist") (Join-Path $stageAppDir "dist") -Recurse -Force
    Copy-Item (Join-Path $RepoRoot "dist-server") (Join-Path $stageAppDir "dist-server") -Recurse -Force
    Copy-Item (Join-Path $RepoRoot "package.json") (Join-Path $stageAppDir "package.json") -Force
    Copy-Item (Join-Path $RepoRoot ".env.example") (Join-Path $stageAppDir ".env.example") -Force
    if (-not (Test-Path (Join-Path $RepoRoot "package-lock.json"))) {
        throw "package-lock.json is required for reproducible portable builds."
    }
    Copy-Item (Join-Path $RepoRoot "package-lock.json") (Join-Path $stageAppDir "package-lock.json") -Force

    # Verify copied bundled Node.js runtime directly from staged location
    $stagedNodeExe = Join-Path $stageRuntimeNode "node.exe"
    & $stagedNodeExe --no-warnings -e "import('node:sqlite').then((m) => { if (!m.DatabaseSync) process.exit(1); })"
    if ($LASTEXITCODE -ne 0) {
        throw "Staged runtime\node\node.exe failed node:sqlite verification."
    }

    # Install ONLY production runtime dependencies inside stage/app (zero vite/tsx/vitest/eslint/typescript)
    Push-Location $stageAppDir
    try {
        npm ci --omit=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "Failed to install production runtime dependencies via npm ci --omit=dev." }
    } finally {
        Pop-Location
    }
    Remove-Item (Join-Path $stageAppDir "package-lock.json") -Force -ErrorAction SilentlyContinue

    # Write concise Russian quick-start guide into bundle root
    $readmeWin = @"
BuildPlan AI — Портативная версия для Windows (x64)
===================================================

БЫСТРЫЙ ЗАПУСК:
1. Полностью распакуйте ZIP-архив в любую папку (поддерживаются пробелы и кириллица).
   Не запускайте BuildPlan.exe напрямую из окна предпросмотра ZIP.
2. Запустите BuildPlan.exe двойным нажатием.
   Установка Node.js, .NET или Git не требуется.
3. Откроется отдельное окно приложения (Microsoft Edge App Mode) и значок BuildPlan AI
   в системном трее Windows (возле часов).

ХРАНЕНИЕ ДАННЫХ:
Все рабочие данные хранятся отдельно от программы в папке:
  %LOCALAPPDATA%\BuildPlanAI\
    data\            — база SQLite и исходные сметы Excel
    backups\         — резервные копии
    logs\            — журналы диагностики
    browser-profile\ — отдельный профиль Microsoft Edge
    config\          — настройки (и опциональный .env для OPENROUTER_API_KEY)

ОБНОВЛЕНИЕ ВЕРСИИ:
Замените папку программы новой версией — пользовательские данные в %LOCALAPPDATA%\BuildPlanAI\
сохраняются автоматически.

ЗАВЕРШЕНИЕ РАБОТЫ:
Нажмите правой кнопкой мыши по значку BuildPlan AI в системном трее -> «Выход».
"@
    Set-Content -Path (Join-Path $stageDir "README_WINDOWS.txt") -Value $readmeWin -Encoding UTF8

    Write-Host "=== 5. Auditing staged bundle for forbidden/confidential files ===" -ForegroundColor Cyan
    $forbiddenPatterns = @("*.sqlite", "*.sqlite-*", "*.db", "*.xlsx", "*.xlsm", "*.pdf", ".env")
    foreach ($pat in $forbiddenPatterns) {
        $leaks = Get-ChildItem -Path $stageDir -Filter $pat -Recurse -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -ne ".env.example" }
        if ($leaks) {
            $paths = ($leaks | ForEach-Object { $_.FullName }) -join ", "
            throw "Forbidden or confidential file leaked into portable bundle: $paths"
        }
    }
    if (Test-Path (Join-Path $stageAppDir "node_modules\vite")) {
        throw "Dev dependency 'vite' must not be present in portable production bundle!"
    }

    if (-not $SkipSmokeTest) {
        Write-Host "=== 6. Smoke-testing portable server from Cyrillic + spaces path ===" -ForegroundColor Cyan
        $smokeRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("BuildPlan Тест Пробелы " + [Guid]::NewGuid().ToString("N").Substring(0, 8))
        $smokeAppCopy = Join-Path $smokeRoot "Папка с пробелами\BuildPlan AI"
        $smokeAppParent = Split-Path $smokeAppCopy -Parent
        $smokeDataRoot = Join-Path $smokeRoot "Данные пользователя"
        $smokeDataDir = Join-Path $smokeDataRoot "data"
        $smokeBackupsDir = Join-Path $smokeDataRoot "backups"
        $smokeConfigDir = Join-Path $smokeDataRoot "config"
        $smokeLogsDir = Join-Path $smokeDataRoot "logs"
        New-Item -ItemType Directory -Path $smokeAppParent, $smokeDataDir, $smokeBackupsDir, $smokeConfigDir, $smokeLogsDir -Force | Out-Null
        Copy-Item $stageDir $smokeAppCopy -Recurse -Force
        if (-not (Test-Path (Join-Path $smokeAppCopy "runtime\node\node.exe"))) {
            throw "Copied smoke-test runtime\node\node.exe not found at $smokeAppCopy."
        }

        # Find free loopback port
        $tcp = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
        $tcp.Start()
        $smokePort = ([System.Net.IPEndPoint]$tcp.LocalEndpoint).Port
        $tcp.Stop()

        $instanceToken = [Guid]::NewGuid().ToString("N")
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = Join-Path $smokeAppCopy "runtime\node\node.exe"
        $psi.Arguments = "`"$(Join-Path $smokeAppCopy 'app\dist-server\server\prodServer.js')`""
        # Deliberately run from an unrelated CWD to prove CWD independence!
        $psi.WorkingDirectory = [System.IO.Path]::GetTempPath()
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.Environment["NODE_ENV"] = "production"
        $psi.Environment["APP_RUNTIME_ENV"] = "local"
        $psi.Environment["APP_HOST"] = "127.0.0.1"
        $psi.Environment["APP_PORT"] = "$smokePort"
        $psi.Environment["APP_ROOT_DIR"] = Join-Path $smokeAppCopy "app"
        $psi.Environment["APP_DIST_DIR"] = Join-Path $smokeAppCopy "app\dist"
        $psi.Environment["APP_DATA_DIR"] = $smokeDataDir
        $psi.Environment["APP_BACKUPS_DIR"] = $smokeBackupsDir
        $psi.Environment["APP_CONFIG_DIR"] = $smokeConfigDir
        $psi.Environment["APP_LOGS_DIR"] = $smokeLogsDir
        $psi.Environment["APP_INSTANCE_TOKEN"] = $instanceToken

        # Use pure .NET ReadToEndAsync tasks (safe in both PS 5.1 and pwsh 7 without ThreadPool Runspace crashes)
        $proc = [System.Diagnostics.Process]::Start($psi)
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        try {
            $healthy = $false
            for ($i = 0; $i -lt 40; $i++) {
                Start-Sleep -Milliseconds 300
                if ($proc.HasExited) {
                    $proc.WaitForExit()
                    $stderrText = if ($stderrTask.Wait(2000)) { $stderrTask.Result } else { "<stderr timeout>" }
                    $stdoutText = if ($stdoutTask.Wait(1000)) { $stdoutTask.Result } else { "" }
                    throw "Smoke test server exited prematurely (code $($proc.ExitCode)). Stderr: $stderrText Stdout: $stdoutText"
                }
                try {
                    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$smokePort/api/v1/health" -TimeoutSec 2
                    if ($health.status -eq "ok" -and $health.app -eq "BuildPlan AI" -and $health.instanceId -eq $instanceToken -and $health.storageMode -eq "sqlite") {
                        $healthy = $true
                        break
                    }
                } catch {
                    # keep polling
                }
            }
            if (-not $healthy) {
                try { $proc.Kill() } catch {}
                try { [void]$proc.WaitForExit(3000) } catch {}
                $stderrText = if ($stderrTask.Wait(2000)) { $stderrTask.Result } else { "<stderr timeout>" }
                throw "Smoke test server did not become healthy on 127.0.0.1:$smokePort. Stderr: $stderrText"
            }

            # Verify client HTML is served
            $htmlResp = Invoke-WebRequest -Uri "http://127.0.0.1:$smokePort/" -UseBasicParsing -TimeoutSec 5
            if ($htmlResp.StatusCode -ne 200) { throw "Client index.html returned HTTP $($htmlResp.StatusCode)." }

            # Verify SQLite file was created inside Cyrillic+spaces data directory
            $sqliteFile = Join-Path $smokeDataDir "buildplan.sqlite"
            if (-not (Test-Path $sqliteFile)) { throw "SQLite database not created at $sqliteFile." }

            # Verify cross-origin request from foreign website is blocked with HTTP 403 (PS 5.1 & pwsh 7 safe)
            $blockedForeign = $false
            try {
                Invoke-WebRequest -Uri "http://127.0.0.1:$smokePort/api/v1/mvp/bootstrap" -Headers @{ Origin = "https://evil.example" } -UseBasicParsing -TimeoutSec 3 | Out-Null
            } catch {
                $ex = $_.Exception
                if ($null -ne $ex -and $null -ne $ex.PSObject.Properties['Response'] -and $null -ne $ex.Response) {
                    if ([int]$ex.Response.StatusCode -eq 403) {
                        $blockedForeign = $true
                    }
                }
            }
            if (-not $blockedForeign) {
                throw "Local API guard did not block foreign Origin with HTTP 403!"
            }

            # Trigger authenticated graceful shutdown
            Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$smokePort/api/v1/internal/shutdown" -Headers @{ "X-BuildPlan-Instance-Token" = $instanceToken } -TimeoutSec 3 | Out-Null
            if (-not $proc.WaitForExit(5000)) {
                $proc.Kill()
                [void]$proc.WaitForExit(3000)
                throw "Server did not exit gracefully after /internal/shutdown."
            }
            Write-Host "Smoke test PASSED: health, identity, SQLite, Cyrillic+spaces path, CWD independence, origin guard, and graceful shutdown verified!" -ForegroundColor Green
        } finally {
            if ($proc -and -not $proc.HasExited) {
                try { $proc.Kill() } catch {}
                try { [void]$proc.WaitForExit(3000) } catch {}
            }
            if ($proc) { $proc.Dispose() }
            if (Test-Path $smokeRoot) { Remove-Item $smokeRoot -Recurse -Force -ErrorAction SilentlyContinue }
        }
    }

    Write-Host "=== 7. Creating portable ZIP archive and SHA-256 checksum ===" -ForegroundColor Cyan
    $zipPath = Join-Path $releaseRoot "$bundleName.zip"
    $shaPath = Join-Path $releaseRoot "$bundleName.zip.sha256"
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    if (Test-Path $shaPath) { Remove-Item $shaPath -Force }

    Compress-Archive -Path $stageDir -DestinationPath $zipPath -CompressionLevel Optimal
    $hash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -Path $shaPath -Value "$hash  $bundleName.zip" -Encoding ASCII

    Write-Host "SUCCESS!" -ForegroundColor Green
    Write-Host "Archive: $zipPath"
    Write-Host "SHA-256: $hash"
}
finally {
    Pop-Location
}
