using System.Net;
using System.Net.Sockets;

namespace BuildPlan.Launcher.Services;

/// <summary>
/// Allocates an available TCP port strictly on loopback 127.0.0.1.
/// </summary>
public static class PortAllocator
{
    public static int AllocateLoopbackPort(int? preferredPort = null)
    {
        if (preferredPort is >= 1024 and <= 65535 && TryReservePort(preferredPort.Value))
        {
            return preferredPort.Value;
        }

        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    public static bool TryReservePort(int port)
    {
        if (port is < 1024 or > 65535)
        {
            return false;
        }

        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
    }
}
