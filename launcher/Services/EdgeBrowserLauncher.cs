using System.Diagnostics;
using Microsoft.Win32;

namespace BuildPlan.Launcher.Services;

public sealed record BrowserLaunchResult(
    bool Launched,
    bool UsedEdgeAppMode,
    bool UsedDefaultBrowser,
    string? Message);

/// <summary>
/// Discovers Microsoft Edge and opens BuildPlan AI in isolated Edge App Mode (--app)
/// with a dedicated --user-data-dir profile. Never ties server lifetime to the exit of
/// the initial msedge.exe bootstrap process.
/// </summary>
public static class EdgeBrowserLauncher
{
    public static string? FindEdgeExecutable(
        Func<string, bool>? fileExists = null,
        Func<string?>? registryLookup = null)
    {
        fileExists ??= File.Exists;
        registryLookup ??= LookupEdgeFromRegistry;

        var regPath = registryLookup();
        if (!string.IsNullOrWhiteSpace(regPath) && fileExists(regPath))
        {
            return regPath;
        }

        var candidates = new List<string>();
        var pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        if (!string.IsNullOrWhiteSpace(pf86))
        {
            candidates.Add(Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"));
        }
        if (!string.IsNullOrWhiteSpace(pf))
        {
            candidates.Add(Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"));
        }
        if (!string.IsNullOrWhiteSpace(localAppData))
        {
            candidates.Add(Path.Combine(localAppData, "Microsoft", "Edge", "Application", "msedge.exe"));
        }

        foreach (var path in candidates)
        {
            if (fileExists(path))
            {
                return path;
            }
        }

        return null;
    }

    private static string? LookupEdgeFromRegistry()
    {
        const string subKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe";
        try
        {
            using var hklm = Registry.LocalMachine.OpenSubKey(subKey);
            var val = hklm?.GetValue(null) as string;
            if (!string.IsNullOrWhiteSpace(val)) return val.Trim('"');
        }
        catch
        {
            // ignore registry access errors
        }

        try
        {
            using var hkcu = Registry.CurrentUser.OpenSubKey(subKey);
            var val = hkcu?.GetValue(null) as string;
            if (!string.IsNullOrWhiteSpace(val)) return val.Trim('"');
        }
        catch
        {
            // ignore registry access errors
        }

        return null;
    }

    public static BrowserLaunchResult OpenApplication(
        string url,
        string browserProfileDir,
        bool preferDefaultBrowser,
        DiagnosticsLogger logger,
        Func<string, bool> confirmDefaultBrowserFallback)
    {
        if (!preferDefaultBrowser)
        {
            var edgePath = FindEdgeExecutable();
            if (!string.IsNullOrWhiteSpace(edgePath))
            {
                try
                {
                    Directory.CreateDirectory(browserProfileDir);
                    var psi = new ProcessStartInfo
                    {
                        FileName = edgePath,
                        UseShellExecute = false
                    };
                    psi.ArgumentList.Add($"--app={url}");
                    psi.ArgumentList.Add($"--user-data-dir={browserProfileDir}");
                    psi.ArgumentList.Add("--no-first-run");
                    psi.ArgumentList.Add("--no-default-browser-check");
                    psi.ArgumentList.Add("--class=BuildPlanAI");

                    Process.Start(psi);
                    logger.Info($"Открыто окно BuildPlan AI в Microsoft Edge App Mode ({url}).");
                    return new BrowserLaunchResult(true, true, false, null);
                }
                catch (Exception ex)
                {
                    logger.Warn($"Не удалось запустить Microsoft Edge App Mode: {ex.Message}");
                }
            }
            else
            {
                logger.Warn("Microsoft Edge не обнаружен в системе.");
            }

            var shouldFallback = confirmDefaultBrowserFallback(
                "Не удалось открыть BuildPlan AI в режиме приложения Microsoft Edge (Edge не установлен или запуск заблокирован).\n\n" +
                $"Открыть BuildPlan AI в браузере по умолчанию по адресу {url}?");

            if (!shouldFallback)
            {
                return new BrowserLaunchResult(
                    false,
                    false,
                    false,
                    "Открытие окна отменено пользователем. Сервер остаётся доступным через значок в системном трее.");
            }
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = url,
                UseShellExecute = true
            });
            logger.Info($"BuildPlan AI открыт в браузере по умолчанию ({url}).");
            return new BrowserLaunchResult(true, false, true, null);
        }
        catch (Exception ex)
        {
            logger.Error("Не удалось открыть браузер по умолчанию.", ex);
            return new BrowserLaunchResult(
                false,
                false,
                false,
                $"Не удалось открыть браузер автоматически. Откройте вручную адрес:\n{url}");
        }
    }
}
