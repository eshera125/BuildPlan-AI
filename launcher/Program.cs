using BuildPlan.Launcher.Services;

namespace BuildPlan.Launcher;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();

        using var singleInstance = new SingleInstanceIpc();
        if (!singleInstance.IsPrimaryInstance)
        {
            // Another BuildPlan.exe is already running: ask it to open/focus the app window and exit cleanly.
            if (!SingleInstanceIpc.NotifyRunningInstanceToOpen())
            {
                MessageBox.Show(
                    "BuildPlan AI уже запущен. Откройте приложение через значок BuildPlan AI в системном трее Windows (возле часов).",
                    "BuildPlan AI",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
            }
            return;
        }

        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (sender, args) =>
        {
            MessageBox.Show(
                $"Непредвиденная ошибка интерфейса лаунчера:\n\n{args.Exception.Message}",
                "BuildPlan AI — Ошибка",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        };

        using var context = new TrayApplicationContext(singleInstance);
        Application.Run(context);
    }
}
