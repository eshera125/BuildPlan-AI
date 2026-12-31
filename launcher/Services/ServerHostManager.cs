using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;

namespace BuildPlan.Launcher.Services;

public sealed record ServerHealthSnapshot(
    string Status,
    string App,
    string Phase,
    string StorageMode,
    string? InstanceId,
    string? NodeVersion);

/// <summary>
/// Manages the lifecycle of the single bundled Node.js production Express server on 127.0.0.1.
/// Verifies server readiness AND exact process identity via per-launch instance token.
/// Shuts down ONLY its own child server process without killing external node.exe processes.
/// </summary>
public sealed class ServerHostManager : ILauncherServer
{
    private readonly AppPaths _paths;
    private readonly DiagnosticsLogger _logger;
    private readonly HttpClient _httpClient;
    private readonly ConcurrentQueue<string> _recentErrors = new();

    private Process? _process;
    private WindowsJobObject? _jobObject;
    private bool _disposed;

    public int Port { get; private set; }
    public string InstanceToken { get; private set; } = string.Empty;
    public string BaseUrl => Port > 0 ? $"http://127.0.0.1:{Port}" : string.Empty;
    public ServerHealthSnapshot? LastHealth { get; private set; }
    public bool IsRunning => _process is { HasExited: false };

    public ServerHostManager(AppPaths paths, DiagnosticsLogger logger)
    {
        _paths = paths;
        _logger = logger;
        _httpClient = new HttpClient
        {
            Timeout = TimeSpan.FromSeconds(3)
        };
    }

    public Task StartAsync(int? preferredPort = null, CancellationToken ct = default) =>
        StartOnAllocatedPortAsync(() => new DataDirectoryPorts(_paths.BootstrapConfigPath)
            .Allocate(_paths.DataRootDir, preferredPort), ct);

    public async Task StartOnAllocatedPortAsync(Func<int> allocatePort, CancellationToken ct = default)
    {
        await StopAsync();

        var validationError = _paths.ValidateRuntimeFiles();
        if (validationError is not null)
        {
            throw new InvalidOperationException(validationError);
        }

        _paths.EnsureWritableDirectories();

        Port = allocatePort(); // do not silently substitute another origin on bind failure
        InstanceToken = Guid.NewGuid().ToString("N");
        LastHealth = null;
        while (_recentErrors.TryDequeue(out _)) { }

        _logger.Info($"Запуск локального сервера BuildPlan AI на 127.0.0.1:{Port} (данные: {_paths.DataDir}).");

        var startInfo = new ProcessStartInfo
        {
            FileName = _paths.NodeExePath,
            WorkingDirectory = _paths.AppRootDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        startInfo.ArgumentList.Add(_paths.ServerEntryPath);

        startInfo.Environment["NODE_ENV"] = "production";
        startInfo.Environment["APP_RUNTIME_ENV"] = "local";
        startInfo.Environment["APP_HOST"] = "127.0.0.1";
        startInfo.Environment["APP_PORT"] = Port.ToString();
        startInfo.Environment["APP_ROOT_DIR"] = _paths.AppRootDir;
        startInfo.Environment["APP_DIST_DIR"] = _paths.ClientDistDir;
        startInfo.Environment["APP_DATA_DIR"] = _paths.DataDir;
        startInfo.Environment["APP_BACKUPS_DIR"] = _paths.BackupsDir;
        startInfo.Environment["APP_CONFIG_DIR"] = _paths.ConfigDir;
        startInfo.Environment["APP_LOGS_DIR"] = _paths.LogsDir;
        startInfo.Environment["APP_INSTANCE_TOKEN"] = InstanceToken;

        var proc = new Process
        {
            StartInfo = startInfo,
            EnableRaisingEvents = true
        };

        proc.OutputDataReceived += (sender, e) =>
        {
            if (!string.IsNullOrWhiteSpace(e.Data))
            {
                _logger.LogServerLine("OUT", e.Data);
            }
        };

        proc.ErrorDataReceived += (sender, e) =>
        {
            if (!string.IsNullOrWhiteSpace(e.Data))
            {
                _logger.LogServerLine("ERR", e.Data);
                _recentErrors.Enqueue(DiagnosticsLogger.RedactSecrets(e.Data));
                while (_recentErrors.Count > 12)
                {
                    _recentErrors.TryDequeue(out _);
                }
            }
        };

        if (!proc.Start())
        {
            throw new InvalidOperationException(
                $"Не удалось запустить процесс Node.js ({_paths.NodeExePath}). Проверьте антивирус или целостность распакованных файлов.");
        }

        _process = proc;
        _jobObject = new WindowsJobObject();
        _jobObject.AssignProcess(proc);

        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        await WaitForHealthyIdentityAsync(TimeSpan.FromSeconds(25), ct);
    }

    private async Task WaitForHealthyIdentityAsync(TimeSpan timeout, CancellationToken ct)
    {
        var deadline = DateTime.UtcNow + timeout;
        var healthUrl = $"{BaseUrl}/api/v1/health";

        while (DateTime.UtcNow < deadline)
        {
            ct.ThrowIfCancellationRequested();

            if (_process is { HasExited: true })
            {
                var exitCode = _process.ExitCode;
                var tail = string.Join("\n", _recentErrors.ToArray());
                var sqliteHint = tail.Contains("sqlite", StringComparison.OrdinalIgnoreCase)
                    ? "\nВероятная причина: ошибка доступа к базе данных SQLite или повреждён файл buildplan.sqlite."
                    : string.Empty;
                throw new InvalidOperationException(
                    $"Локальный сервер BuildPlan AI завершился с кодом {exitCode} до готовности.{sqliteHint}\n\n" +
                    (string.IsNullOrWhiteSpace(tail)
                        ? $"Подробности смотрите в журнале: {_logger.CurrentServerLogPath}"
                        : $"Последние строки журнала:\n{tail}"));
            }

            try
            {
                using var response = await _httpClient.GetAsync(healthUrl, ct);
                if (response.IsSuccessStatusCode)
                {
                    var body = await response.Content.ReadAsStringAsync(ct);
                    var health = ParseHealth(body);
                    if (health is not null &&
                        string.Equals(health.Status, "ok", StringComparison.OrdinalIgnoreCase) &&
                        string.Equals(health.App, "BuildPlan AI", StringComparison.Ordinal) &&
                        string.Equals(health.InstanceId, InstanceToken, StringComparison.Ordinal))
                    {
                        if (!string.Equals(health.StorageMode, "sqlite", StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidOperationException(
                                $"Сервер запустился в неожиданном режиме хранилища ({health.StorageMode} вместо sqlite). Проверьте каталог данных {_paths.DataDir}.");
                        }

                        LastHealth = health;
                        _logger.Info($"Сервер BuildPlan AI готов ({BaseUrl}, storage={health.StorageMode}, node={health.NodeVersion}).");
                        return;
                    }

                    if (health is not null &&
                        !string.Equals(health.InstanceId, InstanceToken, StringComparison.Ordinal))
                    {
                        throw new InvalidOperationException(
                            $"На порту 127.0.0.1:{Port} ответил сторонний сервис (идентификатор сервера не совпадает). Перезапустите приложение для выбора другого свободного порта.");
                    }
                }
            }
            catch (HttpRequestException)
            {
                // Server still booting
            }
            catch (TaskCanceledException) when (!ct.IsCancellationRequested)
            {
                // Single poll timeout; retry until overall deadline
            }

            await Task.Delay(250, ct);
        }

        await StopAsync();
        throw new TimeoutException(
            $"Превышено время ожидания запуска сервера BuildPlan AI ({timeout.TotalSeconds:0} сек.). Проверьте журнал: {_logger.CurrentServerLogPath}");
    }

    public static ServerHealthSnapshot? ParseHealth(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            return new ServerHealthSnapshot(
                Status: root.TryGetProperty("status", out var s) ? s.GetString() ?? "" : "",
                App: root.TryGetProperty("app", out var a) ? a.GetString() ?? "" : "",
                Phase: root.TryGetProperty("phase", out var p) ? p.GetString() ?? "" : "",
                StorageMode: root.TryGetProperty("storageMode", out var st) ? st.GetString() ?? "" : "",
                InstanceId: root.TryGetProperty("instanceId", out var id) ? id.GetString() : null,
                NodeVersion: root.TryGetProperty("nodeVersion", out var nv) ? nv.GetString() : null);
        }
        catch
        {
            return null;
        }
    }

    public async Task StopAsync()
    {
        var proc = _process;
        _process = null;

        if (proc is not null)
        {
            try
            {
                if (!proc.HasExited && !string.IsNullOrEmpty(BaseUrl) && !string.IsNullOrEmpty(InstanceToken))
                {
                    _logger.Info("Отправка команды корректного завершения локальному серверу BuildPlan AI...");
                    try
                    {
                        using var req = new HttpRequestMessage(HttpMethod.Post, $"{BaseUrl}/api/v1/internal/shutdown");
                        req.Headers.Add("X-BuildPlan-Instance-Token", InstanceToken);
                        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                        await _httpClient.SendAsync(req, cts.Token);
                    }
                    catch
                    {
                        // Ignore HTTP errors during shutdown; fall through to process wait/kill
                    }

                    using var waitCts = new CancellationTokenSource(TimeSpan.FromSeconds(4));
                    try
                    {
                        await proc.WaitForExitAsync(waitCts.Token);
                    }
                    catch (OperationCanceledException)
                    {
                        // Graceful timeout elapsed
                    }
                }

                if (!proc.HasExited)
                {
                    _logger.Warn($"Принудительное завершение собственного серверного процесса PID={proc.Id}.");
                    proc.Kill(entireProcessTree: true);
                    proc.WaitForExit(3000);
                }
            }
            catch (Exception ex)
            {
                _logger.Warn($"Предупреждение при остановке сервера: {ex.Message}");
            }
            finally
            {
                proc.Dispose();
            }
        }

        _jobObject?.Dispose();
        _jobObject = null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try
        {
            StopAsync().GetAwaiter().GetResult();
        }
        catch
        {
            // ignore disposal errors
        }
        _httpClient.Dispose();
    }
}
