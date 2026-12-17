using System.Text.Json;
using System.Text.Json.Serialization;

namespace BuildPlan.Launcher.Models;

/// <summary>
/// Persisted non-secret launcher settings stored in %LOCALAPPDATA%\BuildPlanAI\config\launcher-config.json.
/// API keys (such as OPENROUTER_API_KEY) are NEVER stored here or logged.
/// </summary>
public sealed class LauncherConfig
{
    public string? DataRootDir { get; set; }

    public int? PreferredPort { get; set; }

    public bool PreferDefaultBrowser { get; set; }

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

        var tmpPath = configFilePath + ".tmp";
        var json = JsonSerializer.Serialize(this, JsonOptions);
        File.WriteAllText(tmpPath, json, System.Text.Encoding.UTF8);
        File.Move(tmpPath, configFilePath, overwrite: true);
    }
}
