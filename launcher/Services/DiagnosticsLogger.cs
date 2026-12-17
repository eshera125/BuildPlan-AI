using System.Text;
using System.Text.RegularExpressions;

namespace BuildPlan.Launcher.Services;

/// <summary>
/// Thread-safe daily diagnostic logger that automatically redacts API keys and bearer/instance tokens.
/// </summary>
public sealed class DiagnosticsLogger
{
    private readonly string _logsDir;
    private readonly object _sync = new();

    private static readonly Regex OpenRouterKeyRegex = new(
        @"sk-or-[A-Za-z0-9_\-]{8,}",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private static readonly Regex GenericSecretEnvRegex = new(
        @"(OPENROUTER_API_KEY|API_KEY|APP_INSTANCE_TOKEN)\s*[:=]\s*[^\s""']+",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private static readonly Regex BearerHeaderRegex = new(
        @"Bearer\s+[A-Za-z0-9._\-]{8,}",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    public DiagnosticsLogger(string logsDir)
    {
        _logsDir = logsDir;
        Directory.CreateDirectory(_logsDir);
    }

    public string CurrentLauncherLogPath =>
        Path.Combine(_logsDir, $"launcher-{DateTime.Now:yyyy-MM-dd}.log");

    public string CurrentServerLogPath =>
        Path.Combine(_logsDir, $"server-{DateTime.Now:yyyy-MM-dd}.log");

    public static string RedactSecrets(string? input)
    {
        if (string.IsNullOrEmpty(input))
        {
            return string.Empty;
        }

        var sanitized = OpenRouterKeyRegex.Replace(input, "[REDACTED_OPENROUTER_KEY]");
        sanitized = GenericSecretEnvRegex.Replace(sanitized, "$1=[REDACTED]");
        sanitized = BearerHeaderRegex.Replace(sanitized, "Bearer [REDACTED]");
        return sanitized;
    }

    public void Info(string message) => WriteLine(CurrentLauncherLogPath, "INFO", message);

    public void Warn(string message) => WriteLine(CurrentLauncherLogPath, "WARN", message);

    public void Error(string message, Exception? ex = null)
    {
        var details = ex is null ? message : $"{message} | {ex.GetType().Name}: {ex.Message}";
        WriteLine(CurrentLauncherLogPath, "ERROR", details);
    }

    public void LogServerLine(string streamName, string line)
    {
        if (string.IsNullOrWhiteSpace(line))
        {
            return;
        }
        WriteLine(CurrentServerLogPath, streamName.ToUpperInvariant(), line);
    }

    private void WriteLine(string filePath, string level, string message)
    {
        var safeMessage = RedactSecrets(message);
        var entry = $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] [{level}] {safeMessage}{Environment.NewLine}";
        lock (_sync)
        {
            try
            {
                Directory.CreateDirectory(_logsDir);
                File.AppendAllText(filePath, entry, Encoding.UTF8);
            }
            catch
            {
                // Avoid crashing launcher UI if log file is momentarily locked
            }
        }
    }
}
