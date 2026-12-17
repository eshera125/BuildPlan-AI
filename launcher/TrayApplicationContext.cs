using System.Diagnostics;
using System.Reflection;
using BuildPlan.Launcher.Models;
using BuildPlan.Launcher.Services;
using Microsoft.Win32;

namespace BuildPlan.Launcher;

/// <summary>
/// Headless WinForms ApplicationContext managing the BuildPlan AI system tray icon,
/// local Node.js server host, Edge App Mode window activation, and clean exit lifecycle.
/// </summary>
public sealed class TrayApplicationContext : ApplicationContext
{
    private readonly SingleInstanceIpc _singleInstance;
    private readonly SynchronizationContext _uiContext;
    private readonly NotifyIcon _trayIcon;
    private readonly ToolStripMenuItem _openMenuItem;
    private readonly ToolStripMenuItem _restartMenuItem;

    private LauncherConfig _config;
    private AppPaths _paths;
    private DiagnosticsLogger _logger;
    private ServerHostManager _server;
    private bool _isBusy;
    private bool _isExiting;

    public TrayApplicationContext(SingleInstanceIpc singleInstance)
    {
        _singleInstance = singleInstance;
        _uiContext = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

        _paths = AppPaths.Resolve(out _config);
        Directory.CreateDirectory(_paths.LogsDir);
        _logger = new DiagnosticsLogger(_paths.LogsDir);
        _server = new ServerHostManager(_paths, _logger);

        _openMenuItem = new ToolStripMenuItem("Открыть BuildPlan AI", null, (_, _) => OpenAppWindow())
        {
            Font = new Font(SystemFonts.MenuFont ?? Control.DefaultFont, FontStyle.Bold)
        };
        _restartMenuItem = new ToolStripMenuItem("Перезапустить приложение", null, async (_, _) => await RestartServerAsync());

        var menu = new ContextMenuStrip();
        menu.Items.Add(_openMenuItem);
        menu.Items.Add(_restartMenuItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Открыть папку данных", null, (_, _) => OpenFolder(_paths.DataDir)));
        menu.Items.Add(new ToolStripMenuItem("Открыть папку резервных копий", null, (_, _) => OpenFolder(_paths.BackupsDir)));
        menu.Items.Add(new ToolStripMenuItem("Изменить папку данных…", null, async (_, _) => await ChangeDataDirectoryAsync()));
        menu.Items.Add(new ToolStripMenuItem("Открыть журнал ошибок", null, (_, _) => OpenLogs()));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("О программе", null, (_, _) => ShowAboutDialog()));
        menu.Items.Add(new ToolStripMenuItem("Выход", null, async (_, _) => await ExitApplicationAsync()));

        _trayIcon = new NotifyIcon
        {
            Icon = LoadAppIcon(),
            Text = "BuildPlan AI — запуск…",
            ContextMenuStrip = menu,
            Visible = true
        };
        _trayIcon.DoubleClick += (_, _) => OpenAppWindow();

        SystemEvents.SessionEnding += OnSessionEnding;

        _singleInstance.StartListening(() =>
        {
            _uiContext.Post(state => OpenAppWindow(), null);
        });

        _uiContext.Post(state => { _ = StartupAsync(); }, null);
    }

    private static Icon LoadAppIcon()
    {
        try
        {
            var asm = Assembly.GetExecutingAssembly();
            using var stream = asm.GetManifestResourceStream("BuildPlan.Launcher.Assets.buildplan.ico");
            if (stream is not null)
            {
                return new Icon(stream);
            }
        }
        catch
        {
            // fallback below
        }

        try
        {
            var exeIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (exeIcon is not null) return exeIcon;
        }
        catch
        {
            // fallback below
        }

        return SystemIcons.Application;
    }

    private async Task StartupAsync()
    {
        if (_isBusy || _isExiting) return;
        _isBusy = true;
        UpdateMenuEnabled(false);

        try
        {
            var validationError = _paths.ValidateRuntimeFiles();
            if (validationError is not null)
            {
                _logger.Error(validationError);
                MessageBox.Show(validationError, "BuildPlan AI — Ошибка запуска", MessageBoxButtons.OK, MessageBoxIcon.Error);
                await ExitApplicationAsync();
                return;
            }

            _paths.EnsureWritableDirectories();

            // Safe migration from legacy app-local data directory (with backup + overwrite confirmation)
            DataMigrationService.MigrateLegacyDataIfPresent(
                _paths.AppBaseDir,
                _paths.DataDir,
                _paths.BackupsDir,
                _logger,
                prompt => MessageBox.Show(
                    prompt,
                    "BuildPlan AI — Перенос данных",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question) == DialogResult.Yes);

            await _server.StartAsync(_config.PreferredPort);
            _trayIcon.Text = $"BuildPlan AI (127.0.0.1:{_server.Port})";
            OpenAppWindow();
        }
        catch (Exception ex)
        {
            _logger.Error("Ошибка запуска BuildPlan AI", ex);
            _trayIcon.Text = "BuildPlan AI — ошибка запуска";
            var result = MessageBox.Show(
                $"Не удалось запустить BuildPlan AI:\n\n{ex.Message}\n\nОткрыть журнал диагностики?",
                "BuildPlan AI — Ошибка запуска",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Error);
            if (result == DialogResult.Yes)
            {
                OpenLogs();
            }
        }
        finally
        {
            _isBusy = false;
            UpdateMenuEnabled(true);
        }
    }

    private void OpenAppWindow()
    {
        if (_isExiting) return;
        if (!_server.IsRunning || string.IsNullOrEmpty(_server.BaseUrl))
        {
            _ = RestartServerAsync();
            return;
        }

        var launch = EdgeBrowserLauncher.OpenApplication(
            _server.BaseUrl,
            _paths.BrowserProfileDir,
            _config.PreferDefaultBrowser,
            _logger,
            prompt => MessageBox.Show(
                prompt,
                "BuildPlan AI — Выбор браузера",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Information) == DialogResult.Yes);

        if (!launch.Launched && !string.IsNullOrWhiteSpace(launch.Message))
        {
            MessageBox.Show(launch.Message, "BuildPlan AI", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private async Task RestartServerAsync()
    {
        if (_isBusy || _isExiting) return;
        _isBusy = true;
        UpdateMenuEnabled(false);
        _trayIcon.Text = "BuildPlan AI — перезапуск…";

        try
        {
            _logger.Info("Перезапуск локального сервера по запросу пользователя.");
            await _server.StartAsync(_config.PreferredPort);
            _trayIcon.Text = $"BuildPlan AI (127.0.0.1:{_server.Port})";
            OpenAppWindow();
        }
        catch (Exception ex)
        {
            _logger.Error("Ошибка перезапуска сервера", ex);
            _trayIcon.Text = "BuildPlan AI — ошибка";
            MessageBox.Show(
                $"Не удалось перезапустить BuildPlan AI:\n\n{ex.Message}",
                "BuildPlan AI — Ошибка перезапуска",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
        finally
        {
            _isBusy = false;
            UpdateMenuEnabled(true);
        }
    }

    private async Task ChangeDataDirectoryAsync()
    {
        if (_isBusy || _isExiting) return;

        using var dialog = new FolderBrowserDialog
        {
            Description = "Выберите новый корневой каталог рабочих данных BuildPlan AI (будут созданы data, backups, logs, config)",
            SelectedPath = _paths.DataRootDir,
            UseDescriptionForTitle = true
        };

        if (dialog.ShowDialog() != DialogResult.OK || string.IsNullOrWhiteSpace(dialog.SelectedPath))
        {
            return;
        }

        var newRoot = Path.GetFullPath(dialog.SelectedPath);
        if (string.Equals(newRoot, _paths.DataRootDir, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        var confirm = MessageBox.Show(
            $"Изменить каталог рабочих данных на:\n{newRoot}\n\n" +
            "Сервер будет перезапущен с новым каталогом данных. Существующие файлы в прежнем каталоге не удаляются.",
            "BuildPlan AI — Смена каталога данных",
            MessageBoxButtons.YesNo,
            MessageBoxIcon.Question);

        if (confirm != DialogResult.Yes)
        {
            return;
        }

        _isBusy = true;
        UpdateMenuEnabled(false);
        try
        {
            var candidatePaths = new AppPaths(_paths.AppBaseDir, _paths.BootstrapConfigPath, newRoot);
            candidatePaths.EnsureWritableDirectories();

            await _server.StopAsync();
            _server.Dispose();

            _config.DataRootDir = newRoot;
            _config.Save(_paths.BootstrapConfigPath);

            _paths = candidatePaths;
            _logger = new DiagnosticsLogger(_paths.LogsDir);
            _server = new ServerHostManager(_paths, _logger);

            await _server.StartAsync(_config.PreferredPort);
            _trayIcon.Text = $"BuildPlan AI (127.0.0.1:{_server.Port})";
            OpenAppWindow();
        }
        catch (Exception ex)
        {
            _logger.Error("Ошибка смены каталога данных", ex);
            MessageBox.Show(
                $"Не удалось переключить каталог данных:\n\n{ex.Message}",
                "BuildPlan AI — Ошибка",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
        finally
        {
            _isBusy = false;
            UpdateMenuEnabled(true);
        }
    }

    private void OpenFolder(string path)
    {
        try
        {
            Directory.CreateDirectory(path);
            Process.Start(new ProcessStartInfo
            {
                FileName = path,
                UseShellExecute = true
            });
        }
        catch (Exception ex)
        {
            _logger.Warn($"Не удалось открыть папку «{path}»: {ex.Message}");
            MessageBox.Show($"Не удалось открыть папку:\n{path}", "BuildPlan AI", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void OpenLogs()
    {
        var serverLog = _logger.CurrentServerLogPath;
        var launcherLog = _logger.CurrentLauncherLogPath;
        var target = File.Exists(launcherLog)
            ? launcherLog
            : File.Exists(serverLog)
                ? serverLog
                : _paths.LogsDir;

        try
        {
            Directory.CreateDirectory(_paths.LogsDir);
            Process.Start(new ProcessStartInfo
            {
                FileName = target,
                UseShellExecute = true
            });
        }
        catch
        {
            OpenFolder(_paths.LogsDir);
        }
    }

    private void ShowAboutDialog()
    {
        var version = Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.1.0";
        var health = _server.LastHealth;
        var statusLine = _server.IsRunning
            ? $"Сервер запущен: {_server.BaseUrl} (SQLite, Node {health?.NodeVersion ?? "22"})"
            : "Сервер остановлен";

        MessageBox.Show(
            $"BuildPlan AI — локальный инструмент подрядчика\n" +
            $"Версия лаунчера: {version}\n" +
            $"Статус: {statusLine}\n\n" +
            $"Каталог программы: {_paths.AppBaseDir}\n" +
            $"Каталог данных: {_paths.DataDir}\n" +
            $"Резервные копии: {_paths.BackupsDir}\n" +
            $"Журналы: {_paths.LogsDir}\n\n" +
            "Для завершения работы программы используйте пункт «Выход» в системном трее.",
            "О программе — BuildPlan AI",
            MessageBoxButtons.OK,
            MessageBoxIcon.Information);
    }

    private void UpdateMenuEnabled(bool enabled)
    {
        _openMenuItem.Enabled = enabled;
        _restartMenuItem.Enabled = enabled;
    }

    private void OnSessionEnding(object? sender, SessionEndingEventArgs e)
    {
        _logger.Info($"Получено событие завершения сеанса Windows ({e.Reason}), остановка сервера.");
        _server.Dispose();
    }

    private async Task ExitApplicationAsync()
    {
        if (_isExiting) return;
        _isExiting = true;
        SystemEvents.SessionEnding -= OnSessionEnding;

        _trayIcon.Text = "BuildPlan AI — завершение…";
        try
        {
            await _server.StopAsync();
        }
        finally
        {
            _server.Dispose();
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            _singleInstance.Dispose();
            ExitThread();
        }
    }
}
