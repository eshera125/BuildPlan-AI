using System.IO.Pipes;
using System.Text;

namespace BuildPlan.Launcher.Services;

/// <summary>
/// Prevents duplicate independent launcher instances using a per-user named Mutex and
/// forwards activation requests from a second BuildPlan.exe launch to the running instance
/// via a user-scoped Named Pipe.
/// </summary>
public sealed class SingleInstanceIpc : IDisposable
{
    private const string MutexName = @"Local\BuildPlanAI_SingleInstance_Mutex_v1";
    private const string PipeName = "BuildPlanAI_SingleInstance_Pipe_v1";

    private readonly Mutex _mutex;
    private CancellationTokenSource? _cts;
    private bool _disposed;

    public bool IsPrimaryInstance { get; }

    public SingleInstanceIpc()
    {
        _mutex = new Mutex(initiallyOwned: true, name: MutexName, out var createdNew);
        IsPrimaryInstance = createdNew;
    }

    public static bool NotifyRunningInstanceToOpen()
    {
        try
        {
            using var client = new NamedPipeClientStream(
                serverName: ".",
                pipeName: PipeName,
                direction: PipeDirection.InOut,
                options: PipeOptions.CurrentUserOnly);
            client.Connect(2500);
            var payload = Encoding.UTF8.GetBytes("OPEN\n");
            client.Write(payload, 0, payload.Length);
            client.Flush();
            return true;
        }
        catch
        {
            return false;
        }
    }

    public void StartListening(Action onOpenRequested)
    {
        if (!IsPrimaryInstance)
        {
            return;
        }

        _cts = new CancellationTokenSource();
        var token = _cts.Token;

        _ = Task.Run(async () =>
        {
            while (!token.IsCancellationRequested)
            {
                try
                {
                    await using var server = new NamedPipeServerStream(
                        pipeName: PipeName,
                        direction: PipeDirection.InOut,
                        maxNumberOfServerInstances: 1,
                        transmissionMode: PipeTransmissionMode.Byte,
                        options: PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);

                    await server.WaitForConnectionAsync(token);
                    using var reader = new StreamReader(server, Encoding.UTF8, leaveOpen: true);
                    var cmd = await reader.ReadLineAsync(token);
                    if (string.Equals(cmd?.Trim(), "OPEN", StringComparison.OrdinalIgnoreCase))
                    {
                        onOpenRequested();
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch
                {
                    await Task.Delay(200, token);
                }
            }
        }, token);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try
        {
            _cts?.Cancel();
            _cts?.Dispose();
        }
        catch { }

        if (IsPrimaryInstance)
        {
            try
            {
                _mutex.ReleaseMutex();
            }
            catch { }
        }
        _mutex.Dispose();
    }
}
