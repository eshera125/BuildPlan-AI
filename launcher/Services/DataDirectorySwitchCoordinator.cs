using BuildPlan.Launcher.Models;

namespace BuildPlan.Launcher.Services;

public interface ILauncherServer : IDisposable
{
    int Port { get; }
    string BaseUrl { get; }
    bool IsRunning { get; }
    ServerHealthSnapshot? LastHealth { get; }
    // Invoke after stopping this host. Bind exactly this port; a second fallback
    // in the host could send an old browser tab to another folder.
    Task StartOnAllocatedPortAsync(Func<int> allocatePort, CancellationToken ct = default);
    Task StopAsync();
}

public sealed record DataDirectorySession(
    AppPaths Paths, LauncherConfig Config, DiagnosticsLogger Logger, ILauncherServer Server);

public enum DirectorySwitchStatus { Connected, Unchanged, PreviousRestored, PreviousUnavailable }
public sealed record DirectorySwitchResult(DirectorySwitchStatus Status, string? Error = null);

public static class DataDirectorySelection
{
    // Both UI decisions precede any transaction, including directory creation.
    public static Task ConnectIfConfirmedAsync(
        string currentRoot, string? selectedRoot, Func<string, bool> confirm, Func<string, Task> connect)
    {
        if (string.IsNullOrWhiteSpace(selectedRoot)) return Task.CompletedTask;
        var path = Path.TrimEndingDirectorySeparator(Path.GetFullPath(selectedRoot));
        if (string.Equals(path, Path.TrimEndingDirectorySeparator(Path.GetFullPath(currentRoot)),
                StringComparison.OrdinalIgnoreCase) || !confirm(path))
            return Task.CompletedTask;

        return connect(path);
    }
}

/// <summary>Connect an existing data root as-is; this transaction never runs the legacy migration.</summary>
public sealed class DataDirectorySwitchCoordinator
{
    private readonly Func<AppPaths, DiagnosticsLogger, ILauncherServer> _createServer;
    private readonly Action<LauncherConfig, string> _saveConfig;
    private readonly DataDirectoryPorts _ports;
    public DataDirectorySession Current { get; private set; }

    public DataDirectorySwitchCoordinator(
        AppPaths paths, LauncherConfig config,
        Func<AppPaths, DiagnosticsLogger, ILauncherServer>? createServer = null,
        Action<LauncherConfig, string>? saveConfig = null)
    {
        _createServer = createServer ?? ((p, log) => new ServerHostManager(p, log));
        _saveConfig = saveConfig ?? ((cfg, path) => cfg.Save(path));
        _ports = new DataDirectoryPorts(paths.BootstrapConfigPath);
        Current = CreateSession(paths, config);
    }

    private DataDirectorySession CreateSession(AppPaths paths, LauncherConfig config)
    {
        var logger = new DiagnosticsLogger(paths.LogsDir);
        return new(paths, config, logger, _createServer(paths, logger));
    }

    private Task StartSessionAsync(DataDirectorySession session, int? preferredPort) =>
        session.Server.StartOnAllocatedPortAsync(() => _ports.Allocate(session.Paths.DataRootDir, preferredPort));

    public Task StartCurrentAsync()
    {
        var current = Current;
        return StartSessionAsync(current, current.Server.Port > 0 ? current.Server.Port : current.Config.PreferredPort);
    }

    public async Task<DirectorySwitchResult> ConnectAsync(string selectedRoot)
    {
        var previous = Current;
        var previousPort = previous.Server.Port > 0 ? previous.Server.Port : previous.Config.PreferredPort;
        DataDirectorySession candidate;
        try
        {
            var paths = new AppPaths(previous.Paths.AppBaseDir, previous.Paths.BootstrapConfigPath, selectedRoot);
            paths.EnsureWritableDirectories();
            if (previous.Server.Port > 0)
                _ports.RememberObserved(previous.Paths.DataRootDir, previous.Server.Port);
            candidate = CreateSession(paths, previous.Config with { DataRootDir = paths.DataRootDir });
        }
        catch (Exception ex)
        {
            return new(DirectorySwitchStatus.Unchanged, $"Новый путь не сохранён. Прежняя папка не менялась.\n\n{ex.Message}");
        }

        var stage = "Остановка прежнего сервера";
        try
        {
            await previous.Server.StopAsync(); // retained, not disposed: can restart on its original root/port
            stage = "Запуск сервера в выбранной папке";
            await StartSessionAsync(candidate, candidate.Config.PreferredPort); // isolated origin + SQLite/instance identity check
            stage = "Сохранение настройки папки";
            _saveConfig(candidate.Config, previous.Paths.BootstrapConfigPath); // atomic rename; nothing else commits sooner
        }
        catch (Exception switchError)
        {
            try { await candidate.Server.StopAsync(); } // StartAsync may have failed after spawning the child
            catch (Exception ex) { previous.Logger.Warn($"Ошибка остановки нового сервера: {ex.Message}"); }
            DisposeServer(candidate.Server, previous.Logger);

            try
            {
                await StartSessionAsync(previous, previousPort);
            }
            catch (Exception rollbackError)
            {
                // A failed readiness check may still leave a process. Keep the manager usable for a manual retry.
                try { await previous.Server.StopAsync(); }
                catch (Exception ex) { previous.Logger.Warn($"Ошибка остановки прежнего сервера: {ex.Message}"); }
                return new(DirectorySwitchStatus.PreviousUnavailable,
                    $"Новый путь не сохранён. Не удалось перезапустить сервер на прежней папке:\n{previous.Paths.DataRootDir}\n\n" +
                    $"{stage}: {switchError.Message}\nОшибка перезапуска: {rollbackError.Message}\n\n" +
                    "Откройте журнал ошибок и повторите «Перезапустить приложение» из трея.");
            }
            return new(DirectorySwitchStatus.PreviousRestored,
                $"Новый путь не сохранён, прежняя папка восстановлена.\n\n{stage}: {switchError.Message}");
        }

        Current = candidate; // publish paths, config, logger and host together, only after persistence succeeds
        DisposeServer(previous.Server, candidate.Logger);
        return new(DirectorySwitchStatus.Connected);
    }

    private static void DisposeServer(ILauncherServer server, DiagnosticsLogger logger)
    {
        try { server.Dispose(); }
        catch (Exception ex) { logger.Warn($"Ошибка освобождения ресурсов сервера: {ex.Message}"); }
    }
}
