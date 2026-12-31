using BuildPlan.Launcher.Models;

namespace BuildPlan.Launcher.Services;

/// <summary>
/// Resolves all application and user data paths independently of CurrentWorkingDirectory,
/// supporting spaces and Cyrillic characters in both executable and data paths.
/// </summary>
public sealed class AppPaths
{
    public string AppBaseDir { get; }
    public string AppRootDir { get; }
    public string NodeExePath { get; }
    public string ServerEntryPath { get; }
    public string ClientDistDir { get; }
    public string ClientIndexPath { get; }

    public string BootstrapConfigPath { get; }
    public string DataRootDir { get; }
    public string DataDir { get; }
    public string BackupsDir { get; }
    public string LogsDir { get; }
    public string BrowserProfileDir { get; }
    public string ConfigDir { get; }

    public AppPaths(
        string appBaseDir,
        string bootstrapConfigPath,
        string dataRootDir)
    {
        AppBaseDir = Path.GetFullPath(appBaseDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        AppRootDir = Path.Combine(AppBaseDir, "app");
        NodeExePath = Path.Combine(AppBaseDir, "runtime", "node", "node.exe");
        ServerEntryPath = Path.Combine(AppRootDir, "dist-server", "server", "prodServer.js");
        ClientDistDir = Path.Combine(AppRootDir, "dist");
        ClientIndexPath = Path.Combine(ClientDistDir, "index.html");

        BootstrapConfigPath = Path.GetFullPath(bootstrapConfigPath);
        DataRootDir = Path.GetFullPath(dataRootDir);
        DataDir = Path.Combine(DataRootDir, "data");
        BackupsDir = Path.Combine(DataRootDir, "backups");
        LogsDir = Path.Combine(DataRootDir, "logs");
        BrowserProfileDir = Path.Combine(DataRootDir, "browser-profile");
        ConfigDir = Path.Combine(DataRootDir, "config");
    }

    public static string GetDefaultDataRootDir()
    {
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrWhiteSpace(localAppData))
        {
            localAppData = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        }
        return Path.Combine(localAppData, "BuildPlanAI");
    }

    public static AppPaths Resolve(out LauncherConfig config)
    {
        var defaultRoot = GetDefaultDataRootDir();
        var bootstrapConfigPath = Path.Combine(defaultRoot, "config", "launcher-config.json");
        config = LauncherConfig.Load(bootstrapConfigPath);

        var envOverride = Environment.GetEnvironmentVariable("BUILDPLAN_DATA_ROOT");
        var chosenRoot = !string.IsNullOrWhiteSpace(envOverride)
            ? envOverride.Trim()
            : !string.IsNullOrWhiteSpace(config.DataRootDir)
                ? config.DataRootDir.Trim()
                : defaultRoot;

        return new AppPaths(AppContext.BaseDirectory, bootstrapConfigPath, chosenRoot);
    }

    /// <summary>
    /// Verifies that bundled Node.js 22 runtime, compiled Express backend, and React production build exist.
    /// Returns null if valid, or a clear Russian error message if files are missing or damaged.
    /// </summary>
    public string? ValidateRuntimeFiles()
    {
        var missing = new List<string>();
        if (!File.Exists(NodeExePath))
        {
            missing.Add($"• Комплектный Node.js: {NodeExePath}");
        }
        if (!File.Exists(ServerEntryPath))
        {
            missing.Add($"• Серверная часть (production): {ServerEntryPath}");
        }
        if (!File.Exists(ClientIndexPath))
        {
            missing.Add($"• Клиентский интерфейс (dist/index.html): {ClientIndexPath}");
        }
        var nodeModulesDir = Path.Combine(AppRootDir, "node_modules");
        if (!Directory.Exists(nodeModulesDir))
        {
            missing.Add($"• Runtime-зависимости сервера: {nodeModulesDir}");
        }

        if (missing.Count == 0)
        {
            return null;
        }

        return "Файлы дистрибутива BuildPlan AI повреждены или распакованы не полностью.\n\n" +
               "Не найдены обязательные компоненты:\n" +
               string.Join("\n", missing) +
               "\n\nРаспакуйте архив BuildPlan-AI-Windows-x64-Portable.zip полностью в отдельную папку (не запускайте BuildPlan.exe напрямую из ZIP-архива).";
    }

    /// <summary>
    /// Creates the directories needed for ordinary startup. The backup destination may be offline;
    /// the migration/restore operation itself must create its safety copy before overwriting data.
    /// </summary>
    public void EnsureWritableDirectories()
    {
        var requiredDirs = new[] { DataRootDir, DataDir, LogsDir, BrowserProfileDir, ConfigDir };
        foreach (var dir in requiredDirs)
        {
            try
            {
                Directory.CreateDirectory(dir);
            }
            catch (Exception ex)
            {
                throw new InvalidOperationException(
                    $"Не удалось создать каталог данных «{dir}». Проверьте права доступа или выберите другой каталог данных.\nДетали: {ex.Message}",
                    ex);
            }
        }

        foreach (var dir in new[] { DataDir, LogsDir })
        {
            var probePath = Path.Combine(dir, $".write_probe_{Guid.NewGuid():N}.tmp");
            try
            {
                File.WriteAllText(probePath, "ok");
                File.Delete(probePath);
            }
            catch (Exception ex)
            {
                throw new InvalidOperationException(
                    $"Нет прав на запись в каталог данных «{dir}». Убедитесь, что папка не защищена от записи и на диске достаточно места.\nДетали: {ex.Message}",
                    ex);
            }
        }
    }
}
