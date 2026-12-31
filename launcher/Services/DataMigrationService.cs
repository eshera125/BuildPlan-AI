namespace BuildPlan.Launcher.Services;

public sealed record DataMigrationResult(
    bool Migrated,
    bool SkippedBecauseDeclined,
    string? SourceDir,
    string? BackupDir,
    int CopiedFilesCount);

/// <summary>
/// Safely migrates existing SQLite database and original estimate uploads from a legacy
/// app-local data directory into %LOCALAPPDATA%\BuildPlanAI\data (or configured DataDir).
/// Always creates a timestamped backup before copying and NEVER overwrites existing target
/// data without explicit user confirmation.
/// </summary>
public static class DataMigrationService
{
    private const string MigrationMarkerFile = ".buildplan_migrated_marker";

    public static DataMigrationResult MigrateLegacyDataIfPresent(
        string appBaseDir,
        string targetDataDir,
        string backupsDir,
        DiagnosticsLogger logger,
        Func<string, bool> confirmOverwriteExistingTarget)
    {
        var candidateSourceDirs = new[]
        {
            Path.Combine(appBaseDir, "data"),
            Path.Combine(appBaseDir, "app", "data")
        };

        var normalizedTarget = Path.GetFullPath(targetDataDir)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

        string? legacySourceDir = null;
        foreach (var candidate in candidateSourceDirs)
        {
            if (!Directory.Exists(candidate))
            {
                continue;
            }
            var normalizedCandidate = Path.GetFullPath(candidate)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (string.Equals(normalizedCandidate, normalizedTarget, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }
            if (File.Exists(Path.Combine(candidate, MigrationMarkerFile)))
            {
                continue;
            }
            if (HasDatabaseFiles(candidate))
            {
                legacySourceDir = candidate;
                break;
            }
        }

        if (legacySourceDir is null)
        {
            return new DataMigrationResult(false, false, null, null, 0);
        }

        Directory.CreateDirectory(targetDataDir);

        var targetHasData = HasDatabaseFiles(targetDataDir);
        if (targetHasData)
        {
            var prompt =
                $"Обнаружены данные BuildPlan AI в прежнем каталоге программы:\n{legacySourceDir}\n\n" +
                $"Но в целевом каталоге данных уже существует база:\n{targetDataDir}\n\n" +
                "Заменить текущие данные перенесёнными? Перед переносом будет автоматически создана резервная копия.\n" +
                "Выберите «Нет», чтобы сохранить текущие данные без изменений.";

            if (!confirmOverwriteExistingTarget(prompt))
            {
                logger.Info($"Миграция из «{legacySourceDir}» отклонена пользователем: существующие данные в «{targetDataDir}» сохранены.");
                return new DataMigrationResult(false, true, legacySourceDir, null, 0);
            }
        }

        var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
        var backupDir = Path.Combine(backupsDir, $"pre_migration_{stamp}");
        // Only an accepted migration requires the backup destination. Failure here must still abort the copy.
        Directory.CreateDirectory(backupDir);

        // 1. Always back up source data AND existing target data (if any) BEFORE mutating target
        CopyDirectoryContents(legacySourceDir, Path.Combine(backupDir, "source_snapshot"));
        if (targetHasData)
        {
            CopyDirectoryContents(targetDataDir, Path.Combine(backupDir, "existing_target_snapshot"));
        }

        // 2. Copy SQLite (+ WAL/SHM if present), legacy JSON, and uploads/ safely
        var copied = 0;
        var rootFiles = new[] { "buildplan.sqlite", "buildplan.sqlite-wal", "buildplan.sqlite-shm", "mvp_state.json", "p0_scenarios.json" };
        foreach (var fileName in rootFiles)
        {
            var src = Path.Combine(legacySourceDir, fileName);
            if (!File.Exists(src)) continue;
            var dst = Path.Combine(targetDataDir, fileName);
            File.Copy(src, dst, overwrite: true);
            copied++;
        }

        var srcUploads = Path.Combine(legacySourceDir, "uploads");
        if (Directory.Exists(srcUploads))
        {
            var dstUploads = Path.Combine(targetDataDir, "uploads");
            copied += CopyDirectoryContents(srcUploads, dstUploads);
        }

        // Leave a non-destructive marker in the legacy directory so we don't re-prompt on every launch
        try
        {
            File.WriteAllText(
                Path.Combine(legacySourceDir, MigrationMarkerFile),
                $"Migrated to {targetDataDir} at {DateTime.UtcNow:O} (backup: {backupDir})");
        }
        catch
        {
            // Ignore if legacy directory is read-only
        }

        logger.Info($"Выполнена безопасная миграция данных из «{legacySourceDir}» в «{targetDataDir}» (файлов: {copied}, бэкап: «{backupDir}»).");
        return new DataMigrationResult(true, false, legacySourceDir, backupDir, copied);
    }

    private static bool HasDatabaseFiles(string dir)
    {
        return File.Exists(Path.Combine(dir, "buildplan.sqlite")) ||
               File.Exists(Path.Combine(dir, "mvp_state.json"));
    }

    private static int CopyDirectoryContents(string sourceDir, string destDir)
    {
        Directory.CreateDirectory(destDir);
        var count = 0;

        foreach (var filePath in Directory.GetFiles(sourceDir))
        {
            var name = Path.GetFileName(filePath);
            if (name == MigrationMarkerFile) continue;
            File.Copy(filePath, Path.Combine(destDir, name), overwrite: true);
            count++;
        }

        foreach (var subDir in Directory.GetDirectories(sourceDir))
        {
            var subName = Path.GetFileName(subDir);
            if (string.Equals(subName, "backups", StringComparison.OrdinalIgnoreCase)) continue;
            count += CopyDirectoryContents(subDir, Path.Combine(destDir, subName));
        }

        return count;
    }
}
