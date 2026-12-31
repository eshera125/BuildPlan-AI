using System.Text.Json;
using System.Text.Json.Serialization;

namespace BuildPlan.Launcher.Models;

/// <summary>
/// Persisted non-secret launcher settings stored in %LOCALAPPDATA%\BuildPlanAI\config\launcher-config.json.
/// API keys (such as OPENROUTER_API_KEY) are NEVER stored here or logged.
/// </summary>
public sealed record LauncherConfig
{
    public string? DataRootDir { get; init; }

    public int? PreferredPort { get; init; }

    public bool PreferDefaultBrowser { get; init; }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public static LauncherConfig Load(string configFilePath)
    {
        try
        {
            if (!File.Exists(configFilePath))
            {
                return new LauncherConfig();
            }

            var json = File.ReadAllText(configFilePath);
            var parsed = JsonSerializer.Deserialize<LauncherConfig>(json, JsonOptions);
            return parsed ?? new LauncherConfig();
        }
        catch
        {
            return new LauncherConfig();
        }
    }

    public void Save(string configFilePath)
    {
        var dir = Path.GetDirectoryName(configFilePath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }

        // Stage beside the destination: either the rename commits the entire file,
        // or the previous configuration (including an absent file) stays intact.
        var tmpPath = configFilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        var ownsTempFile = false;
        try
        {
            using (var stream = new FileStream(tmpPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                ownsTempFile = true;
                JsonSerializer.Serialize(stream, this, JsonOptions);
            }
            File.Move(tmpPath, configFilePath, overwrite: true);
        }
        catch
        {
            if (ownsTempFile)
            {
                try { File.Delete(tmpPath); }
                catch (IOException) { /* Preserve the original save error. */ }
                catch (UnauthorizedAccessException) { }
            }
            throw;
        }
    }
}
