using System.Diagnostics;
using System.Reflection;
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

    private readonly DataDirectorySwitchCoordinator _directorySwitch;
    private DataDirectorySession Active => _directorySwitch.Current;
    private Task<DirectorySwitchResult>? _pendingSwitch;
    private bool _isBusy;
    private bool _isExiting;

    public TrayApplicationContext(SingleInstanceIpc singleInstance)
    {
        _singleInstance = singleInstance;
        _uiContext = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

        var paths = AppPaths.Resolve(out var config);
        _directorySwitch = new DataDirectorySwitchCoordinator(paths, config);

        _openMenuItem = new ToolStripMenuItem("Открыть BuildPlan AI", null, (_, _) => OpenAppWindow())
        {
            Font = new Font(SystemFonts.MenuFont ?? Control.DefaultFont, FontStyle.Bold)
        };
        _restartMenuItem = new ToolStripMenuItem("Перезапустить приложение", null, async (_, _) => await RestartServerAsync());

        var menu = new ContextMenuStrip();
        menu.Items.Add(_openMenuItem);
        menu.Items.Add(_restartMenuItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Открыть папку данных", null, (_, _) => OpenFolder(Active.Paths.DataDir)));
        menu.Items.Add(new ToolStripMenuItem("Открыть папку резервных копий", null, (_, _) => OpenFolder(Active.Paths.BackupsDir)));
        menu.Items.Add(new ToolStripMenuItem("Подключить папку данных…", null, async (_, _) => await ChangeDataDirectoryAsync()));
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
            var validationError = Active.Paths.ValidateRuntimeFiles();
            if (validationError is not null)
            {
                Active.Logger.Error(validationError);
                MessageBox.Show(validationError, "BuildPlan AI — Ошибка запуска", MessageBoxButtons.OK, MessageBoxIcon.Error);
                await ExitApplicationAsync();
                return;
            }

            Active.Paths.EnsureWritableDirectories();

            // Safe migration from legacy app-local data directory (with backup + overwrite confirmation)
            DataMigrationService.MigrateLegacyDataIfPresent(
                Active.Paths.AppBaseDir,
                Active.Paths.DataDir,
                Active.Paths.BackupsDir,
                Active.Logger,
                prompt => MessageBox.Show(
                    prompt,
                    "BuildPlan AI — Перенос данных",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question) == DialogResult.Yes);

            await _directorySwitch.StartCurrentAsync();
            _trayIcon.Text = $"BuildPlan AI (127.0.0.1:{Active.Server.Port})";
            OpenAppWindow();
        }
        catch (Exception ex)
        {
            Active.Logger.Error("Ошибка запуска BuildPlan AI", ex);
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
        if (!Active.Server.IsRunning || string.IsNullOrEmpty(Active.Server.BaseUrl))
        {
            _ = RestartServerAsync();
            return;
        }

        var launch = EdgeBrowserLauncher.OpenApplication(
            Active.Server.BaseUrl,
            Active.Paths.BrowserProfileDir,
            Active.Config.PreferDefaultBrowser,
            Active.Logger,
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
            Active.Logger.Info("Перезапуск локального сервера по запросу пользователя.");
            await _directorySwitch.StartCurrentAsync();
            _trayIcon.Text = $"BuildPlan AI (127.0.0.1:{Active.Server.Port})";
            OpenAppWindow();
        }
        catch (Exception ex)
        {
            Active.Logger.Error("Ошибка перезапуска сервера", ex);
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

        _isBusy = true;
        UpdateMenuEnabled(false);
        try
        {
            using var dialog = new FolderBrowserDialog
            {
                Description = "Выберите корневую папку BuildPlan AI, а не её подпапку data",
                SelectedPath = Active.Paths.DataRootDir,
                UseDescriptionForTitle = true
            };
            var selected = dialog.ShowDialog() == DialogResult.OK ? dialog.SelectedPath : null;
            await DataDirectorySelection.ConnectIfConfirmedAsync(
                Active.Paths.DataRootDir, selected,
                root => !_isExiting && MessageBox.Show(
                    $"Подключить папку данных?\n{root}\n\n" +
                    "Файлы из текущей папки не будут скопированы или удалены. " +
                    "Если в выбранной папке уже есть проекты BuildPlan AI, откроются они. " +
                    "Если папка пуста, будет создана новая база без ваших прежних проектов.",
                    "BuildPlan AI — Подключение папки данных", MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes,
                ConnectDataDirectoryAsync);
        }
        catch (Exception ex)
        {
            if (!_isExiting)
            {
                Active.Logger.Error("Ошибка выбора папки данных", ex);
                MessageBox.Show(ex.Message, "BuildPlan AI — Ошибка", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
        finally
        {
            _isBusy = false;
            _pendingSwitch = null;
            if (!_isExiting) UpdateMenuEnabled(true);
        }
    }

    private async Task ConnectDataDirectoryAsync(string root)
    {
        if (_isExiting) return;
        _trayIcon.Text = "BuildPlan AI — подключение папки…";
        _pendingSwitch = _directorySwitch.ConnectAsync(root);
        var result = await _pendingSwitch;
        if (_isExiting) return;

        _trayIcon.Text = Active.Server.IsRunning ? $"BuildPlan AI (127.0.0.1:{Active.Server.Port})" : "BuildPlan AI — сервер остановлен";
        if (result.Error is not null)
        {
            Active.Logger.Error(result.Error);
            MessageBox.Show(result.Error, "BuildPlan AI — Ошибка подключения", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        if (!_isExiting && result.Status is (DirectorySwitchStatus.Connected or DirectorySwitchStatus.PreviousRestored))
            OpenAppWindow();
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
            Active.Logger.Warn($"Не удалось открыть папку «{path}»: {ex.Message}");
            MessageBox.Show($"Не удалось открыть папку:\n{path}", "BuildPlan AI", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void OpenLogs()
    {
        var serverLog = Active.Logger.CurrentServerLogPath;
        var launcherLog = Active.Logger.CurrentLauncherLogPath;
        var target = File.Exists(launcherLog)
            ? launcherLog
            : File.Exists(serverLog)
                ? serverLog
                : Active.Paths.LogsDir;

        try
        {
            Directory.CreateDirectory(Active.Paths.LogsDir);
            Process.Start(new ProcessStartInfo
            {
                FileName = target,
                UseShellExecute = true
            });
        }
        catch
        {
            OpenFolder(Active.Paths.LogsDir);
        }
    }

    private void ShowAboutDialog()
    {
        var version = Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "0.1.0";
        var health = Active.Server.LastHealth;
        var statusLine = Active.Server.IsRunning
            ? $"Сервер запущен: {Active.Server.BaseUrl} (SQLite, Node {health?.NodeVersion ?? "22"})"
            : "Сервер остановлен";

        MessageBox.Show(
            $"BuildPlan AI — локальный инструмент подрядчика\n" +
            $"Версия лаунчера: {version}\n" +
            $"Статус: {statusLine}\n\n" +
            $"Каталог программы: {Active.Paths.AppBaseDir}\n" +
            $"Каталог данных: {Active.Paths.DataDir}\n" +
            $"Резервные копии: {Active.Paths.BackupsDir}\n" +
            $"Журналы: {Active.Paths.LogsDir}\n\n" +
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
        Active.Logger.Info($"Получено событие завершения сеанса Windows ({e.Reason}), остановка сервера.");
        Active.Server.Dispose();
    }

    private async Task ExitApplicationAsync()
    {
        if (_isExiting) return;
        _isExiting = true;
        SystemEvents.SessionEnding -= OnSessionEnding;

        _trayIcon.Text = "BuildPlan AI — завершение…";
        try
        {
            // A candidate owns its process before becoming Active. Let the transaction
            // finish or roll back, then shut down the actual active host.
            if (_pendingSwitch is not null) await _pendingSwitch;
            await Active.Server.StopAsync();
        }
        finally
        {
            Active.Server.Dispose();
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            _singleInstance.Dispose();
            ExitThread();
        }
    }
}
