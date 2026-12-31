# С чего начать

**Запустить готовое приложение.** На целевой Windows 11 x64 полностью распакуйте ZIP, затем запустите `BuildPlan.exe`. Node.js 22.14.0 уже в архиве; устанавливать Node, npm, Git или .NET SDK не нужно. Сверка контрольной суммы и границы текущей приёмки: [инструкция для Windows](docs/WINDOWS_INSTALL.md).

**Запустить исходники.** Нужны Node.js 22.14.0+ со встроенным `node:sqlite` и npm. В Windows PowerShell 5.1 или PowerShell 7 из корня репозитория:

```powershell
.\scripts\setup.ps1         # проверяет реальный SQLite, выполняет npm ci и тесты
.\scripts\start.ps1         # разработка: npm run dev
```

Для production остановите dev-сервер (Ctrl+C) и запустите `.\scripts\start.ps1 -Prod`. Скрипт выполнит `npm run build:prod` и `npm run start:prod`: запускается `dist-server/server/prodServer.js`, а не Vite/tsx. Не запускайте обе версии на одном порту или с одной рабочей БД. Для проверки используйте отдельные порт, `APP_DATA_DIR` и `APP_CONFIG_DIR`. .NET 10 SDK нужен только для работ с лаунчером.

**Продолжить разработку.** Начните с [STATUS](docs/STATUS.md), [AGENTS.md](AGENTS.md), [решений ADR](docs/DECISIONS.md) и [ТЗ Windows-приёмки](docs/TZ-2026-12-20-windows-acceptance.md). P0 уже завершён. Вместо первоначального плана с Python/FastAPI действует TypeScript/Express + SQLite (ADR-014/017); Windows-лаунчер описан в ADR-022. Выполняйте только согласованную задачу, на синтетических данных. Доступ к внешней модели, новым публикациям или изменению рабочих проектов не нужен.
