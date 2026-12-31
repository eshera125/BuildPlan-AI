using System.Net;
using System.Net.Sockets;
using System.Text;
using BuildPlan.Launcher.Models;
using BuildPlan.Launcher.Services;
using Xunit;

namespace BuildPlan.Launcher.Tests;

// Real loopback URLs; only the backend is replaced, by a read-only synthetic folder label.
public sealed class DataDirectoryOriginTests : IDisposable
{
    private readonly string _sandbox = Path.Combine(Path.GetTempPath(), "BuildPlan origins " + Guid.NewGuid().ToString("N"));
    private readonly HttpClient _client = new(new SocketsHttpHandler { UseProxy = false, ConnectTimeout = TimeSpan.FromSeconds(1) })
    { Timeout = TimeSpan.FromSeconds(3) };
    private readonly List<LabelHost> _hosts = [];
    private string Bootstrap => Path.Combine(_sandbox, "bootstrap", "launcher-config.json");

    private AppPaths MakeRoot(string label)
    {
        var paths = new AppPaths(_sandbox, Bootstrap, Path.Combine(_sandbox, label));
        paths.EnsureWritableDirectories();
        File.WriteAllText(Path.Combine(paths.DataDir, "label.txt"), label);
        return paths;
    }

    private DataDirectorySwitchCoordinator Create(AppPaths root, LauncherConfig config, Action<LauncherConfig, string>? save = null) =>
        new(root, config, (p, _) => { var host = new LabelHost(p); _hosts.Add(host); return host; }, save);

    private string? ReadAt(string url)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            using var response = _client.Send(request);
            response.EnsureSuccessStatusCode();
            using var reader = new StreamReader(response.Content.ReadAsStream());
            return reader.ReadToEnd();
        }
        catch (HttpRequestException) { return null; }
        catch (OperationCanceledException) { return null; }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task FixedPreferredPort_NeverServesBAtTheOldUrl_EvenDuringTheSave(bool failSave)
    {
        var a = MakeRoot("A");
        var b = MakeRoot("B");
        var config = new LauncherConfig { DataRootDir = a.DataRootDir, PreferredPort = PortAllocator.AllocateLoopbackPort() };
        config.Save(Bootstrap);
        var originalJson = File.ReadAllBytes(Bootstrap);
        string? atOldDuringSave = "not sampled", atCandidateDuringSave = null, memoryAtSave = null, diskAtSave = null;
        var oldPortFreeDuringSave = false;
        var saveCount = 0;
        var oldUrl = "";
        DataDirectorySwitchCoordinator? switcher = null;
        switcher = Create(a, config, (cfg, path) =>
        {
            saveCount++;
            atCandidateDuringSave = ReadAt(_hosts[1].BaseUrl);
            atOldDuringSave = ReadAt(oldUrl); // before the real atomic write (also on the failure path)
            oldPortFreeDuringSave = PortAllocator.TryReservePort(config.PreferredPort!.Value);
            memoryAtSave = switcher!.Current.Config.DataRootDir;
            diskAtSave = LauncherConfig.Load(path).DataRootDir;
            cfg.Save(path);
        });

        await switcher.StartCurrentAsync();
        oldUrl = switcher.Current.Server.BaseUrl;
        Assert.Equal(config.PreferredPort, switcher.Current.Server.Port);
        Assert.Equal("A", ReadAt(oldUrl));
        DirectorySwitchResult result;
        using (failSave ? File.Open(Bootstrap, FileMode.Open, FileAccess.Read, FileShare.Read) : null)
            result = await switcher.ConnectAsync(b.DataRootDir);

        Assert.Equal(1, saveCount);
        Assert.Equal(a.DataRootDir, diskAtSave);
        Assert.Equal(a.DataRootDir, memoryAtSave);
        Assert.Equal("B", atCandidateDuringSave);
        Assert.Null(atOldDuringSave);
        Assert.True(oldPortFreeDuringSave);
        Assert.NotEqual(oldUrl, _hosts[1].BaseUrl);
        if (failSave)
        {
            Assert.Equal(DirectorySwitchStatus.PreviousRestored, result.Status);
            Assert.Equal(originalJson, File.ReadAllBytes(Bootstrap));
            Assert.Equal(a.DataRootDir, switcher.Current.Paths.DataRootDir);
            Assert.Equal(oldUrl, switcher.Current.Server.BaseUrl);
            Assert.Equal("A", ReadAt(oldUrl));
            Assert.Null(ReadAt(_hosts[1].BaseUrl));
        }
        else
        {
            Assert.Equal(DirectorySwitchStatus.Connected, result.Status);
            Assert.Equal(b.DataRootDir, LauncherConfig.Load(Bootstrap).DataRootDir);
            Assert.Null(ReadAt(oldUrl));
            Assert.True(PortAllocator.TryReservePort(config.PreferredPort!.Value));
            Assert.Equal("B", ReadAt(switcher.Current.Server.BaseUrl));
        }
    }

    [Fact]
    public async Task RestartAndLaterSwitches_KeepEveryEarlierUrlBoundToItsOwnFolder()
    {
        var a = MakeRoot("A");
        var b = MakeRoot("B");
        var c = MakeRoot("C");
        var config = new LauncherConfig { DataRootDir = a.DataRootDir, PreferredPort = PortAllocator.AllocateLoopbackPort() };
        config.Save(Bootstrap);
        var first = Create(a, config);
        await first.StartCurrentAsync();
        var urlA = first.Current.Server.BaseUrl;
        Assert.Equal(DirectorySwitchStatus.Connected, (await first.ConnectAsync(b.DataRootDir)).Status);
        var urlB = first.Current.Server.BaseUrl;
        await first.StartCurrentAsync(); // tray restart
        Assert.Equal(urlB, first.Current.Server.BaseUrl);
        await first.Current.Server.StopAsync();

        var reopened = Create(b, LauncherConfig.Load(Bootstrap)); // fresh launcher; preferred port still points at A
        await reopened.StartCurrentAsync();
        Assert.Equal(urlB, reopened.Current.Server.BaseUrl);
        Assert.Equal("B", ReadAt(urlB));
        Assert.Equal(DirectorySwitchStatus.Connected, (await reopened.ConnectAsync(c.DataRootDir)).Status);
        var urlC = reopened.Current.Server.BaseUrl;
        Assert.NotEqual(urlA, urlC);
        Assert.NotEqual(urlB, urlC);
        Assert.Equal("C", ReadAt(urlC));
        Assert.Equal(DirectorySwitchStatus.Connected, (await reopened.ConnectAsync(a.DataRootDir)).Status);
        Assert.Equal(urlA, reopened.Current.Server.BaseUrl);
        Assert.Equal("A", ReadAt(urlA));
    }

    private sealed class LabelHost(AppPaths paths) : ILauncherServer
    {
        private TcpListener? _listener;
        private Task? _serving;
        public int Port { get; private set; }
        public string BaseUrl => $"http://127.0.0.1:{Port}";
        public bool IsRunning => _listener is not null;
        public ServerHealthSnapshot? LastHealth => null;

        public async Task StartOnAllocatedPortAsync(Func<int> allocatePort, CancellationToken ct = default)
        {
            await StopAsync();
            Port = allocatePort();
            var listener = new TcpListener(IPAddress.Loopback, Port);
            listener.Start();
            _listener = listener;
            var label = File.ReadAllText(Path.Combine(paths.DataDir, "label.txt"));
            var bytes = Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Length: {label.Length}\r\nConnection: close\r\n\r\n{label}");
            _serving = Task.Run(async () =>
            {
                try
                {
                    while (true)
                    {
                        using var client = await listener.AcceptTcpClientAsync();
                        using var stream = client.GetStream();
                        using var reader = new StreamReader(stream, Encoding.ASCII, leaveOpen: true);
                        while (await reader.ReadLineAsync() is { Length: > 0 }) { }
                        await stream.WriteAsync(bytes);
                    }
                }
                catch (SocketException) when (_listener is null) { }
                catch (ObjectDisposedException) when (_listener is null) { }
                catch (InvalidOperationException) when (_listener is null) { }
            });
        }

        public async Task StopAsync()
        {
            Dispose();
            if (_serving is not null) await _serving;
            _serving = null;
        }

        public void Dispose()
        {
            var listener = _listener;
            _listener = null;
            listener?.Stop();
        }
    }

    public void Dispose()
    {
        _client.Dispose();
        foreach (var host in _hosts) host.Dispose();
        var full = Path.GetFullPath(_sandbox);
        if (Directory.Exists(full) && string.Equals(Path.GetDirectoryName(full),
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath())), StringComparison.OrdinalIgnoreCase)
            && Path.GetFileName(full).StartsWith("BuildPlan origins ", StringComparison.Ordinal))
            Directory.Delete(full, recursive: true);
    }
}
