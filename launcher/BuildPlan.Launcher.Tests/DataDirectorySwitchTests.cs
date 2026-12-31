using BuildPlan.Launcher.Models;
using BuildPlan.Launcher.Services;
using Xunit;

namespace BuildPlan.Launcher.Tests;

public sealed class DataDirectorySwitchTests : IDisposable
{
    private readonly string _sandbox = Path.Combine(Path.GetTempPath(), "BuildPlan папки " + Guid.NewGuid().ToString("N"));
    private readonly AppPaths _oldPaths;
    private readonly LauncherConfig _oldConfig;
    private readonly DataDirectorySwitchCoordinator _switcher;
    private readonly List<string> _events = [];
    private readonly List<TestServer> _servers = [];
    private Func<TestServer, Task> _onStart = _ => Task.CompletedTask;
    private string NewRoot => Path.Combine(_sandbox, "Новый объект");
    private TestServer Old => _servers[0];
    private TestServer Candidate => _servers[1];
    private readonly int _originalPort = PortAllocator.AllocateLoopbackPort(); // actual port need not match the preference

    public DataDirectorySwitchTests()
    {
        var oldRoot = Path.Combine(_sandbox, "Прежний объект");
        var bootstrap = Path.Combine(_sandbox, "bootstrap", "config", "launcher-config.json");
        _oldPaths = new AppPaths(Path.Combine(_sandbox, "app"), bootstrap, oldRoot);
        _oldPaths.EnsureWritableDirectories();
        _oldConfig = new LauncherConfig { DataRootDir = oldRoot, PreferredPort = 43001, PreferDefaultBrowser = true };
        _oldConfig.Save(bootstrap);
        File.WriteAllText(Path.Combine(_oldPaths.DataDir, "buildplan.sqlite"), "OLD_TEST_PROJECT");

        _switcher = new DataDirectorySwitchCoordinator(
            _oldPaths, _oldConfig,
            (paths, _) =>
            {
                var server = new TestServer(paths, _servers.Count == 0 ? "old" : "new", _originalPort, _events, s => _onStart(s));
                _servers.Add(server);
                return server;
            },
            (cfg, path) => { _events.Add("save"); cfg.Save(path); });
    }

    [Fact]
    public async Task EmptyRoot_StagesUntilHealthy_PersistsThenPublishes()
    {
        var previous = _switcher.Current;
        var before = File.ReadAllBytes(_oldPaths.BootstrapConfigPath);
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _onStart = _ => ready.Task;

        var operation = _switcher.ConnectAsync(NewRoot);
        Assert.False(operation.IsCompleted);
        Assert.Same(previous, _switcher.Current);
        Assert.Equal(before, File.ReadAllBytes(_oldPaths.BootstrapConfigPath));
        Assert.Equal(["old.stop", "new.start"], _events);
        Assert.True(Directory.Exists(Path.Combine(NewRoot, "data")));
        Assert.False(Directory.Exists(Path.Combine(NewRoot, "backups"))); // created on demand, not on ordinary open

        ready.SetResult();
        var result = await operation;
        Assert.Equal(DirectorySwitchStatus.Connected, result.Status);
        Assert.Null(result.Error);
        Assert.Equal(["old.stop", "new.start", "new.ready", "save", "old.dispose"], _events);
        Assert.Same(Candidate, _switcher.Current.Server);
        Assert.True(Candidate.IsRunning);
        Assert.Equal(NewRoot, _switcher.Current.Paths.DataRootDir);
        Assert.Equal(_oldConfig with { DataRootDir = NewRoot }, _switcher.Current.Config);
        Assert.Equal(_switcher.Current.Config, LauncherConfig.Load(_oldPaths.BootstrapConfigPath));
        Assert.Equal(_oldPaths.DataRootDir, _oldConfig.DataRootDir);
        Assert.Empty(Directory.GetFiles(Path.Combine(NewRoot, "data")));
        Assert.Equal("OLD_TEST_PROJECT", File.ReadAllText(Path.Combine(_oldPaths.DataDir, "buildplan.sqlite")));
    }

    [Fact]
    public async Task PopulatedRoot_OpensItsOwnProject_InPlaceWithoutCopyOrDeletion()
    {
        var target = new AppPaths(_oldPaths.AppBaseDir, _oldPaths.BootstrapConfigPath, NewRoot);
        target.EnsureWritableDirectories();
        foreach (var (paths, marker) in new[] { (_oldPaths, "old"), (target, "target") })
        {
            Directory.CreateDirectory(Path.Combine(paths.DataDir, "uploads"));
            Directory.CreateDirectory(paths.BackupsDir); // this fixture actually stores a backup
            File.WriteAllText(Path.Combine(paths.DataDir, "uploads", marker + ".txt"), "synthetic upload " + marker);
            File.WriteAllText(Path.Combine(paths.BackupsDir, marker + ".txt"), "synthetic backup " + marker);
        }
        File.WriteAllText(Path.Combine(target.DataDir, "buildplan.sqlite"), "TARGET_TEST_PROJECT");
        // A legacy installation is another possible copy source. Connecting a folder must not invoke migration.
        var legacyData = Directory.CreateDirectory(Path.Combine(_oldPaths.AppBaseDir, "data")).FullName;
        File.WriteAllText(Path.Combine(legacyData, "buildplan.sqlite"), "LEGACY_TEST_PROJECT");
        var oldFiles = Snapshot(_oldPaths.DataRootDir);
        var targetFiles = Snapshot(NewRoot);
        var legacyFiles = Snapshot(legacyData);

        DirectorySwitchResult? result = null;
        await DataDirectorySelection.ConnectIfConfirmedAsync(_oldPaths.DataRootDir, NewRoot,
            _ => true, async path => { result = await _switcher.ConnectAsync(path); });
        Assert.Equal(DirectorySwitchStatus.Connected, result?.Status);

        Assert.Equal("TARGET_TEST_PROJECT", Candidate.ReadProject());
        Assert.Equal(oldFiles, Snapshot(_oldPaths.DataRootDir));
        Assert.Equal(targetFiles, Snapshot(NewRoot));
        Assert.Equal(legacyFiles, Snapshot(legacyData));
    }

    [Theory]
    [InlineData("cancel-dialog", 0)]
    [InlineData("decline-confirmation", 1)]
    [InlineData("same-root", 0)]
    public async Task Selection_WithoutExplicitNewRootAndConsent_DoesNotCallCoordinator(string choice, int expectedPrompts)
    {
        var before = File.ReadAllBytes(_oldPaths.BootstrapConfigPath);
        var previous = _switcher.Current;
        var prompts = 0;
        var connects = 0;
        var selected = choice switch
        {
            "cancel-dialog" => null,
            "same-root" => _oldPaths.DataRootDir + Path.DirectorySeparatorChar,
            _ => NewRoot
        };
        await DataDirectorySelection.ConnectIfConfirmedAsync(_oldPaths.DataRootDir, selected,
            _ => { prompts++; return false; },
            async path => { connects++; await _switcher.ConnectAsync(path); });

        Assert.Equal(expectedPrompts, prompts);
        Assert.Equal(0, connects);
        Assert.Empty(_events);
        Assert.Same(previous, _switcher.Current);
        Assert.Equal(before, File.ReadAllBytes(_oldPaths.BootstrapConfigPath));
        Assert.False(Directory.Exists(NewRoot));
        Assert.True(Old.IsRunning);
    }

    [Fact]
    public async Task StartFailure_DiscardsPartiallyStartedCandidate_AndRestoresOriginalProject()
    {
        var previous = _switcher.Current;
        var before = File.ReadAllBytes(_oldPaths.BootstrapConfigPath);
        _onStart = s => s == Old ? Task.CompletedTask : Task.FromException(new IOException("test start failure"));

        var result = await _switcher.ConnectAsync(NewRoot);

        AssertRolledBack(result, previous, before);
        Assert.Contains("test start failure", result.Error);
        Assert.Equal(["old.stop", "new.start", "new.stop", "new.dispose", "old.start", "old.ready"], _events);
    }

    [Fact]
    public async Task FirstRunFailure_DoesNotCreateABootstrapConfigOrReplaceTheDefaultRoot()
    {
        var noFile = Path.Combine(_sandbox, "default-bootstrap", "launcher-config.json");
        var paths = new AppPaths(_oldPaths.AppBaseDir, noFile, _oldPaths.DataRootDir);
        var initial = new LauncherConfig(); // AppPaths.Resolve uses this when there is no config yet
        var switcher = new DataDirectorySwitchCoordinator(paths, initial, (p, _) =>
            new TestServer(p, p.DataRootDir == paths.DataRootDir ? "old" : "new", _originalPort, _events,
                _ => p.DataRootDir == paths.DataRootDir ? Task.CompletedTask : Task.FromException(new IOException("test"))));
        var previous = switcher.Current;

        var result = await switcher.ConnectAsync(NewRoot);

        Assert.Equal(DirectorySwitchStatus.PreviousRestored, result.Status);
        Assert.Same(previous, switcher.Current);
        Assert.Null(switcher.Current.Config.DataRootDir);
        Assert.Equal(paths.DataRootDir, switcher.Current.Paths.DataRootDir);
        Assert.False(File.Exists(noFile));
        Assert.True(switcher.Current.Server.IsRunning);
    }

    [Fact]
    public async Task SaveFailure_AfterReadiness_LeavesOriginalJsonAndRestartsOriginalServer()
    {
        var previous = _switcher.Current;
        var before = File.ReadAllBytes(_oldPaths.BootstrapConfigPath);
        DirectorySwitchResult result;
        // Real Windows failure: readers are allowed, atomic replacement of the destination is not.
        using (File.Open(_oldPaths.BootstrapConfigPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            result = await _switcher.ConnectAsync(NewRoot);

        AssertRolledBack(result, previous, before);
        Assert.Equal(["old.stop", "new.start", "new.ready", "save", "new.stop", "new.dispose", "old.start", "old.ready"], _events);
        Assert.Single(Directory.GetFiles(Path.GetDirectoryName(_oldPaths.BootstrapConfigPath)!));
    }

    [Fact]
    public async Task RollbackFailure_IsReportedSeparately_AndManagerCanBeRetried()
    {
        var previous = _switcher.Current;
        var before = File.ReadAllBytes(_oldPaths.BootstrapConfigPath);
        _onStart = s => Task.FromException(new IOException(s == Old ? "old restart error" : "new start error"));

        var result = await _switcher.ConnectAsync(NewRoot);

        Assert.Equal(DirectorySwitchStatus.PreviousUnavailable, result.Status);
        Assert.Contains("Не удалось перезапустить сервер на прежней папке", result.Error);
        Assert.Contains("new start error", result.Error);
        Assert.Contains("old restart error", result.Error);
        Assert.DoesNotContain("папка восстановлена", result.Error);
        Assert.Same(previous, _switcher.Current);
        Assert.Equal(before, File.ReadAllBytes(_oldPaths.BootstrapConfigPath));
        Assert.Equal(["old.stop", "new.start", "new.stop", "new.dispose", "old.start", "old.stop"], _events);
        Assert.True(Candidate.Disposed);
        Assert.False(Old.IsRunning);
        Assert.False(Old.Disposed);
        _onStart = _ => Task.CompletedTask;
        await _switcher.StartCurrentAsync();
        Assert.Equal("OLD_TEST_PROJECT", Old.ReadProject());
    }

    [Fact]
    public async Task InvalidRoot_DoesNotStopTheOriginalServerOrPersistChanges()
    {
        File.WriteAllText(NewRoot, "not a directory");
        var previous = _switcher.Current;
        var before = File.ReadAllBytes(_oldPaths.BootstrapConfigPath);
        var result = await _switcher.ConnectAsync(NewRoot);
        Assert.Equal(DirectorySwitchStatus.Unchanged, result.Status);
        Assert.NotNull(result.Error);
        Assert.Empty(_events);
        Assert.Same(previous, _switcher.Current);
        Assert.Equal(before, File.ReadAllBytes(_oldPaths.BootstrapConfigPath));
        Assert.Equal("OLD_TEST_PROJECT", Old.ReadProject());
    }

    private void AssertRolledBack(DirectorySwitchResult result, DataDirectorySession previous, byte[] before)
    {
        Assert.Equal(DirectorySwitchStatus.PreviousRestored, result.Status);
        Assert.Contains("Новый путь не сохранён, прежняя папка восстановлена", result.Error);
        Assert.Same(previous, _switcher.Current);
        Assert.Equal(_oldPaths.DataRootDir, _switcher.Current.Config.DataRootDir);
        Assert.Equal(before, File.ReadAllBytes(_oldPaths.BootstrapConfigPath));
        Assert.Equal(_oldConfig, LauncherConfig.Load(_oldPaths.BootstrapConfigPath));
        Assert.False(Candidate.IsRunning);
        Assert.True(Candidate.Disposed);
        Assert.Equal(_originalPort, Old.Port);
        Assert.Equal("OLD_TEST_PROJECT", Old.ReadProject());
    }

    private static (string Path, string Payload)[] Snapshot(string root) =>
        Directory.GetFiles(root, "*", SearchOption.AllDirectories)
            .Order(StringComparer.Ordinal)
            .Select(f => (Path.GetRelativePath(root, f), Convert.ToBase64String(File.ReadAllBytes(f)))).ToArray();

    private sealed class TestServer(
        AppPaths paths, string name, int originalPort, List<string> events, Func<TestServer, Task> onStart) : ILauncherServer
    {
        public int Port { get; private set; } = name == "old" ? originalPort : 0;
        public string BaseUrl => $"http://127.0.0.1:{Port}";
        public bool IsRunning { get; private set; } = name == "old";
        public ServerHealthSnapshot? LastHealth => null;
        public bool Disposed { get; private set; }

        public async Task StartOnAllocatedPortAsync(Func<int> allocatePort, CancellationToken ct = default)
        {
            ObjectDisposedException.ThrowIf(Disposed, this);
            events.Add(name + ".start");
            Port = allocatePort();
            IsRunning = true; // a spawned child is not necessarily ready
            await onStart(this);
            events.Add(name + ".ready");
        }

        public string ReadProject() => IsRunning && !Disposed
            ? File.ReadAllText(Path.Combine(paths.DataDir, "buildplan.sqlite"))
            : throw new InvalidOperationException("Test server not available");

        public Task StopAsync()
        {
            events.Add(name + ".stop");
            IsRunning = false;
            return Task.CompletedTask;
        }

        public void Dispose()
        {
            events.Add(name + ".dispose");
            Disposed = true;
        }
    }

    public void Dispose()
    {
        var full = Path.GetFullPath(_sandbox);
        if (Directory.Exists(full) &&
            string.Equals(Path.GetDirectoryName(full), Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath())),
                StringComparison.OrdinalIgnoreCase) && Path.GetFileName(full).StartsWith("BuildPlan папки ", StringComparison.Ordinal))
            Directory.Delete(full, recursive: true);
    }
}
