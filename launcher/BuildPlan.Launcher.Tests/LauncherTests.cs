using System.Net;
using System.Net.Sockets;
using BuildPlan.Launcher.Models;
using BuildPlan.Launcher.Services;
using Xunit;

namespace BuildPlan.Launcher.Tests;

public sealed class LauncherTests
{
    [Fact]
    public void PortAllocator_AllocatesFreePort_WhenPreferredPortIsBusy()
    {
        using var blocker = new TcpListener(IPAddress.Loopback, 0);
        blocker.Start();
        var busyPort = ((IPEndPoint)blocker.LocalEndpoint).Port;

        var allocated = PortAllocator.AllocateLoopbackPort(busyPort);

        Assert.InRange(allocated, 1024, 65535);
        Assert.NotEqual(busyPort, allocated);
    }

    [Fact]
    public void DiagnosticsLogger_RedactsOpenRouterKeysAndTokens()
    {
        var raw = "OPENROUTER_API_KEY=sk-or-v1-1234567890abcdef Authorization: Bearer secret_token_12345 APP_INSTANCE_TOKEN=abcd1234";
        var redacted = DiagnosticsLogger.RedactSecrets(raw);

        Assert.DoesNotContain("sk-or-v1-1234567890abcdef", redacted);
        Assert.DoesNotContain("secret_token_12345", redacted);
        Assert.DoesNotContain("abcd1234", redacted);
        Assert.Contains("[REDACTED", redacted);
    }

    [Fact]
    public void LauncherConfig_SupportsCyrillicAndSpacesInDataRootPath()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"BuildPlan Тест {Guid.NewGuid():N}");
        var configPath = Path.Combine(tempDir, "config", "launcher-config.json");
        var customDataRoot = Path.Combine(tempDir, "Мои данные BuildPlan AI");

        try
        {
            var cfg = new LauncherConfig
            {
                DataRootDir = customDataRoot,
                PreferredPort = 43210,
                PreferDefaultBrowser = false
            };
            cfg.Save(configPath);

            var reloaded = LauncherConfig.Load(configPath);
            Assert.Equal(customDataRoot, reloaded.DataRootDir);
            Assert.Equal(43210, reloaded.PreferredPort);
        }
        finally
        {
            if (Directory.Exists(tempDir)) Directory.Delete(tempDir, recursive: true);
        }
    }

    [Fact]
    public void AppPaths_ValidateRuntimeFiles_ReportsClearRussianErrorWhenDamaged()
    {
        var tempApp = Path.Combine(Path.GetTempPath(), $"BuildPlan Damaged {Guid.NewGuid():N}");
        var tempData = Path.Combine(tempApp, "user-data");
        Directory.CreateDirectory(tempApp);

        try
        {
            var paths = new AppPaths(tempApp, Path.Combine(tempData, "config", "launcher-config.json"), tempData);
            var error = paths.ValidateRuntimeFiles();

            Assert.NotNull(error);
            Assert.Contains("повреждены", error, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("node.exe", error, StringComparison.OrdinalIgnoreCase);
        }
        finally
        {
            if (Directory.Exists(tempApp)) Directory.Delete(tempApp, recursive: true);
        }
    }

    [Fact]
    public void UnavailableBackup_DoesNotBlockNormalStartOrDecline_ButPreventsMigration()
    {
        var root = Path.Combine(Path.GetTempPath(), $"BuildPlan offline {Guid.NewGuid():N}");
        try
        {
            var paths = new AppPaths(Path.Combine(root, "app"), Path.Combine(root, "config.json"), Path.Combine(root, "local"));
            Directory.CreateDirectory(paths.DataRootDir);
            File.WriteAllText(paths.BackupsDir, "unavailable as a directory");
            paths.EnsureWritableDirectories();
            var logger = new DiagnosticsLogger(paths.LogsDir);
            var destination = Path.Combine(paths.DataDir, "buildplan.sqlite");
            File.WriteAllText(destination, "existing synthetic project");
            DataMigrationResult TryMigration(bool agree) => DataMigrationService.MigrateLegacyDataIfPresent(
                paths.AppBaseDir, paths.DataDir, paths.BackupsDir, logger, _ => agree);
            Assert.False(TryMigration(false).Migrated); // ordinary startup: no legacy source
            var legacy = Directory.CreateDirectory(Path.Combine(paths.AppBaseDir, "data")).FullName;
            var source = Path.Combine(legacy, "buildplan.sqlite");
            File.WriteAllText(source, "synthetic legacy project");
            Assert.True(TryMigration(false).SkippedBecauseDeclined);
            Assert.ThrowsAny<IOException>(() => TryMigration(true));
            Assert.Equal("existing synthetic project", File.ReadAllText(destination));
            Assert.Equal("synthetic legacy project", File.ReadAllText(source));
            Assert.Equal("unavailable as a directory", File.ReadAllText(paths.BackupsDir));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void DataMigrationService_CreatesBackupAndNeverOverwritesWithoutConfirmation()
    {
        var root = Path.Combine(Path.GetTempPath(), $"BuildPlan Mig {Guid.NewGuid():N}");
        var legacyAppDir = Path.Combine(root, "legacy-app");
        var legacyDataDir = Path.Combine(legacyAppDir, "data");
        var targetDataDir = Path.Combine(root, "localappdata", "data");
        var backupsDir = Path.Combine(root, "localappdata", "backups");
        var logsDir = Path.Combine(root, "localappdata", "logs");

        try
        {
            Directory.CreateDirectory(Path.Combine(legacyDataDir, "uploads"));
            Directory.CreateDirectory(targetDataDir);
            File.WriteAllText(Path.Combine(legacyDataDir, "buildplan.sqlite"), "LEGACY_DB");
            File.WriteAllText(Path.Combine(legacyDataDir, "uploads", "sample.xlsx"), "EXCEL_BYTES");
            File.WriteAllText(Path.Combine(targetDataDir, "buildplan.sqlite"), "EXISTING_DB");

            var logger = new DiagnosticsLogger(logsDir);

            // 1. Decline overwrite -> existing DB must remain untouched!
            var declined = DataMigrationService.MigrateLegacyDataIfPresent(
                legacyAppDir,
                targetDataDir,
                backupsDir,
                logger,
                _ => false);

            Assert.False(declined.Migrated);
            Assert.True(declined.SkippedBecauseDeclined);
            Assert.Equal("EXISTING_DB", File.ReadAllText(Path.Combine(targetDataDir, "buildplan.sqlite")));

            // 2. Confirm overwrite -> creates pre-migration backup AND copies DB + uploads!
            var accepted = DataMigrationService.MigrateLegacyDataIfPresent(
                legacyAppDir,
                targetDataDir,
                backupsDir,
                logger,
                _ => true);

            Assert.True(accepted.Migrated);
            Assert.NotNull(accepted.BackupDir);
            Assert.True(Directory.Exists(accepted.BackupDir));
            Assert.Equal("LEGACY_DB", File.ReadAllText(Path.Combine(targetDataDir, "buildplan.sqlite")));
            Assert.Equal("EXCEL_BYTES", File.ReadAllText(Path.Combine(targetDataDir, "uploads", "sample.xlsx")));
            Assert.Equal(
                "EXISTING_DB",
                File.ReadAllText(Path.Combine(accepted.BackupDir!, "existing_target_snapshot", "buildplan.sqlite")));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void EdgeBrowserLauncher_ReturnsNullWhenEdgeAbsent_AndFindsValidPathWhenPresent()
    {
        var missing = EdgeBrowserLauncher.FindEdgeExecutable(
            fileExists: _ => false,
            registryLookup: () => null);
        Assert.Null(missing);

        const string fakeEdge = @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
        var found = EdgeBrowserLauncher.FindEdgeExecutable(
            fileExists: p => string.Equals(p, fakeEdge, StringComparison.OrdinalIgnoreCase),
            registryLookup: () => fakeEdge);
        Assert.Equal(fakeEdge, found);
    }

    [Fact]
    public void ServerHostManager_ParseHealth_ExtractsIdentityAndStorageMode()
    {
        var json = """{"status":"ok","app":"BuildPlan AI","phase":"MVP Hardened (P0–P7.2)","storageMode":"sqlite","instanceId":"tok123","nodeVersion":"v22.14.0"}""";
        var parsed = ServerHostManager.ParseHealth(json);

        Assert.NotNull(parsed);
        Assert.Equal("ok", parsed!.Status);
        Assert.Equal("BuildPlan AI", parsed.App);
        Assert.Equal("sqlite", parsed.StorageMode);
        Assert.Equal("tok123", parsed.InstanceId);
        Assert.Equal("v22.14.0", parsed.NodeVersion);
    }
}
