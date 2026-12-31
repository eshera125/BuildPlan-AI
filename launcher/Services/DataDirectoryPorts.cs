using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace BuildPlan.Launcher.Services;

/// <summary>A loopback origin that may still have browser tabs belongs to one data root.
/// Keep that ownership across switches, tray restarts and launcher exits, not just
/// while a process happens to be listening. Never change or delete an existing claim.</summary>
internal sealed class DataDirectoryPorts(string bootstrapConfigPath)
{
    private readonly string _directory = Path.Combine(Path.GetDirectoryName(bootstrapConfigPath)!, "launcher-port-owners");

    // Keep folder names and uncommitted selections out of bootstrap metadata.
    // Use the exact absolute spelling: an alias can safely get another port, not vice versa.
    private static string Owner(string root) => Convert.ToHexString(SHA256.HashData(
        Encoding.UTF8.GetBytes(Path.TrimEndingDirectorySeparator(Path.GetFullPath(root)))));

    private string ClaimPath(int port) => Path.Combine(_directory, port.ToString(CultureInfo.InvariantCulture) + ".owner");

    private static bool IsOwner(string file, string owner)
    {
        try { return File.ReadAllText(file) == owner; }
        catch (IOException) { return false; } // including a claim still being created
        catch (UnauthorizedAccessException) { return false; }
    }

    private bool TryClaim(int port, string owner)
    {
        var path = ClaimPath(port);
        // A known address remains usable on rollback even if the bootstrap
        // directory has become read-only since it was originally claimed.
        if (File.Exists(path)) return IsOwner(path, owner);
        FileStream claim;
        try { claim = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None); }
        catch (IOException) when (File.Exists(path)) { return IsOwner(path, owner); }

        using (claim)
        {
            claim.Write(Encoding.ASCII.GetBytes(owner));
            claim.Flush(flushToDisk: true);
        }
        return true;
    }

    public void RememberObserved(string root, int port)
    {
        Directory.CreateDirectory(_directory);
        if (!TryClaim(port, Owner(root)))
            throw new InvalidOperationException($"Не удалось подтвердить, что прежний адрес 127.0.0.1:{port} закреплён за текущей папкой.");
    }

    public int Allocate(string root, int? preferred)
    {
        Directory.CreateDirectory(_directory);
        var owner = Owner(root);
        if (preferred is >= 1024 and <= 65535 && PortAllocator.TryReservePort(preferred.Value) && TryClaim(preferred.Value, owner))
            return preferred.Value;

        // Prefer reactivating this folder's own address over leaving another obsolete tab.
        foreach (var file in Directory.EnumerateFiles(_directory, "*.owner"))
        {
            if (int.TryParse(Path.GetFileNameWithoutExtension(file), NumberStyles.None, CultureInfo.InvariantCulture, out var port)
                && port != preferred && IsOwner(file, owner) && PortAllocator.TryReservePort(port))
                return port;
        }

        for (var attempt = 0; attempt < 128; attempt++)
        {
            var port = PortAllocator.AllocateLoopbackPort();
            if (TryClaim(port, owner)) return port; // the OS can suggest an old, presently idle port
        }
        throw new InvalidOperationException("Не удалось выбрать свободный локальный адрес, не закреплённый за другой папкой данных.");
    }
}
