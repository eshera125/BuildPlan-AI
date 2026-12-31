# Архитектура MVP (актуализировано в фазе P7.2)

## Фактический стек и ограничения

Снимок `MvpCalculationSnapshot` хранит `normalizedEstimate` (идентификатор и название версии, снимок полей строк для 14 колонок XLSX). Для старых записей поле необязательно. Исторические данные не мигрируются из изменяемой черновой сметы: если сохранённых строк нет, API отказывает только в нормализованной выгрузке. Договорной и рабочий графики по-прежнему читают результаты расчёта из снимка, а не поля сметы.

Модульный монолит на **TypeScript + Node.js 22 + Express 4 + Zod + `decimal.js` + SQLite (`node:sqlite`)**, фронтенд **React 19 + TypeScript + Vite 6 + Tailwind CSS v4** и отдельный автономный Windows-лаунчер в `launcher/` на **C# / .NET 10 WinForms** (self-contained `win-x64`, без Electron/Tauri/Docker/Python).

- **Точная арифметика**: `decimal.js` (`ROUND_HALF_UP` до `0.01`) во всех финансовых и ресурсных модулях; денежные значения и объёмы в JSON и SQLite хранятся каноническими строками (без `Number`/float).
- **Импорт и экспорт**: `exceljs` (MIT) для безопасного read-only чтения `.xlsx/.xlsm` (без исполнения макросов и пересчёта формул) и выпуска редактируемых нативных `.xlsx`; `pdfkit` (MIT) с автопоиском кириллических TTF-шрифтов и горизонтальной пагинацией периодов для многостраничных векторных PDF (A3/A4); `multer` (MIT, 25 МБ в памяти для смет и дисковый приём до 512 МБ для крупных резервных копий `.json`/`.json.gz`).
- **График и численность**: собственный детерминированный React/SVG-компонент диаграммы Ганта (`ScheduleTab`) и график численности (переключатель дневного окна и помесячной агрегации без 1-годичного усечения).
- **Хранение данных**: транзакционная реляционная БД SQLite через встроенный модуль Node.js 22 `node:sqlite` (`buildplan.sqlite`, WAL, `PRAGMA foreign_keys = ON`), без нативных C++-аддонов, Docker, Redis, Firebase или платных сервисов. Реализованы интерфейс `MvpStorageAdapter` (`SqliteMvpStorage` и `MemoryMvpStorage` для тестов), строгая полнота full-бэкапов (отказ при отсутствующих файлах), 3-фазное атомарное восстановление БД и исходников с откатом обоих при сбое и потоковая/multipart передача крупных архивов > 32 МБ.
- **ИИ-адаптер**: опциональный серверный клиент OpenRouter (`src/server/ai/openRouterAdapter.ts`) с явным согласием пользователя, гибридным режимом, батчингом (до 40 позиций), HTTPS allowlist (`openrouter.ai`, `api.openrouter.ai`), строгой Zod-валидацией, пометкой всех ответов `unconfirmed_proposal` и локальным детерминированным fallback. Встроенного учёта токенов/расходов OpenRouter в MVP нет.
- **Режимы запуска**:
  - **Автономный Windows-дистрибутив (`BuildPlan.exe`)**: C#/.NET 10 WinForms-лаунчер запускает скомпилированный сервер (`dist-server/server/prodServer.js`) через комплектный Node.js `22.14.0` без Vite/tsx/devDependencies на свободном порту `127.0.0.1`, проверяет подлинность (`instanceId` в `/api/v1/health`), открывает **Microsoft Edge App Mode** (`--app=...` с изолированным `--user-data-dir`, fallback в браузер по умолчанию), управляет экземпляром из системного трея, предотвращает дубли через `Mutex` + Named Pipe и хранит данные в `%LOCALAPPDATA%\BuildPlanAI\`.
  - **Локальный запуск из исходников (Windows / Linux / macOS)**: `npm run dev` (разработка) или `npm run build:prod && npm run start:prod` (production на `127.0.0.1`).
  - **Google AI Studio Preview**: при `CLOUD_PREVIEW` / облачном окружении сервер слушает `0.0.0.0:3000`, в интерфейсе отображается явное уведомление о временном характере контейнера Preview и рекомендации скачивать резервную копию.

## Структура репозитория

```text
BuildPlan-AI/
  AGENTS.md
  README.md
  START.md
  server.ts                           # Точка входа разработки (Express + Vite) / делегирование --prod
  tsconfig.server.json                # Компиляция автономного production-сервера в dist-server/
  .github/workflows/windows-build.yml # Сборка портативного дистрибутива Windows x64 в GitHub Actions
  .env.example
  package.json
  docs/                               # ТЗ, архитектура, расчёты, экспорт, импорт, WINDOWS_INSTALL, ADR, статус
  scripts/                            # setup.ps1, start.ps1, build-portable-windows.ps1
  launcher/                           # C#/.NET 10 WinForms-лаунчер (BuildPlan.exe, трей, Edge App Mode, xUnit)
  src/
    shared/
      contracts.ts                    # Базовые доменные типы (TaxBasis, SupplyMode, StaffingType, P0, Health)
      mvpContracts.ts                 # Полные контракты MVP (DTO, Decimal-строки)
    types/
      node-sqlite.d.ts                # Типы для встроенного node:sqlite (Node 22)
    server/
      app.ts                          # Фабрика Express, жизненный цикл SQLite, локальный/preview режимы
      prodServer.ts                   # Автономный production-сервер без Vite/tsx (CWD-независимый, 127.0.0.1)
      security/
        localApiGuard.ts              # Защита локального API от сторонних Origin/Referer/cross-site/Host
      api/
        router.ts                     # REST API P0 (/api/v1), /health (instanceId), /internal/shutdown
        mvpRouter.ts                  # REST API MVP (/api/v1/mvp) + multipart/gzip restore >32 МБ
      calculation/
        decimalUtils.ts               # Безопасная арифметика decimal.js
        calendar.ts                   # Рабочий календарь, вехи, pro-rata оклады по месяцам
        engine.ts                     # Расчётное ядро P0
        estimateFinance.ts            # Каноническая финансовая логика сметных строк (без двойного учёта)
        operationGenerator.ts         # Генерация операций из сметы + материал-позиции + сверка
        mvpEngine.ts                  # Многооперационный планировщик, ограничения и экономика (v1.1.0-p7)
        scenarioSolver.ts             # Эвристический подбор вариантов (пулы + 5/6/7-дн. неделя) и C10
      import/
        excelImporter.ts              # Безопасный импорт .xlsx/.xlsm, профили, дифф версий, образец
      ai/
        openRouterAdapter.ts          # Локальный подбор + OpenRouter (классификация батчами и структура шапки)
      export/
        exporters.ts                  # Нативный экспорт XLSX и многостраничных кириллических PDF A3/A4
      storage/
        storageAdapter.ts             # Интерфейс MvpStorageAdapter и конверт резервной копии (SHA-256)
        sqliteStorage.ts              # Реализация на node:sqlite с явными транзакциями и миграцией
        memoryStorage.ts              # In-memory адаптер исключительно для тестов
      services/
        demoService.ts                # Демо-сценарии P0
        mvpStore.ts                   # Доменный сервис: проекты, версии, сценарии, baseline, неизменяемость
    api/
      p0Client.ts
      mvpClient.ts                    # Типизированный клиент REST API MVP
    components/mvp/                   # 9 экранов приложения
    utils/formatters.ts               # Форматирование денег/дат/НДС без дублирования формул
    App.tsx
  tests/
    calculation.test.ts               # Базовая математика P0
    api.test.ts                       # API P0
    mvp.test.ts                       # Приёмочные тесты MVP (C01–C11, S01–S06, I01–I06, U01–U05)
    p7_hardening.test.ts              # Финансовые, ресурсные, SQLite, AI и экспортные регрессии P7
    p7_1_corrections.test.ts          # Регрессионные тесты P7.1 (финансы, гибридный ИИ, штат, backup v2)
    p7_2_distribution.test.ts         # Тесты P7.2 (localApiGuard, prodServer, atomic rollback, >32 МБ restore)
    e2e/smoke.spec.ts                 # Playwright E2E smoke-сценарий
  data/                               # gitignored: buildplan.sqlite, uploads/, backups
```

## Поток данных и инварианты

`Upload (.xlsx/.xlsm) → immutable source file (SHA-256) → mapping / AI header suggestion → normalized estimate version (canonical work/material/total) → catalog / AI classification (unconfirmed_proposal) → confirmed version → operation generation (100% revenue reconciliation) → scenario inputs (pools, permanent/temporary/piecework staffing, fronts, constraints) → deterministic engine & scheduler → immutable snapshot / baseline → UI & XLSX/PDF export`.

1. **Единый источник истины**: `estimateFinance.ts` вычисляет канонические суммы работ, материалов и договорного итога строки без двойного учёта `combinedTotal` при наличии отдельных колонок работ и материалов.
2. **Сверка выручки**: `mvpEngine.ts` сверяет договорную выручку сметы с распределённой выручкой операций; при пропущенных позициях, несбалансированных аллокациях или расхождении выручки сценарий не может быть признан экономически допустимым.
3. **Персонал и простои**: различаются постоянный штат (`permanent_staff` — оплачивается за весь горизонт объекта включая оплачиваемые простои и неиспользованные штатные ресурсы), временный найм (`temporary_staff` — оплачивается по периоду занятости) и сдельные бригады (`piecework`).
4. **Неизменяемость и версионность**: подтверждённая версия сметы, замороженный сценарий (`POST /scenarios/:id/freeze`), сценарий, на который ссылается базовый план, и сам Baseline неизменяемы (попытка прямой модификации возвращает HTTP `409 Conflict` с подсказкой создать копию/новую версию).
5. **Налоговая база**: `without_vat` и `with_vat` с настраиваемой ставкой `vatRatePct` (без жёсткой фиксации 20% в формулах и заголовках).
6. **Контроль принадлежности**: все маршруты `/api/v1/mvp/*` проверяют принадлежность версий смет, сценариев, исходных файлов и базовых планов целевому проекту.

## Основные маршруты REST API (`/api/v1/mvp`)

| Группа | Маршруты |
|---|---|
| Здоровье и жизненный цикл | `GET /api/v1/health` (включая `instanceId`, `storageMode`, `nodeVersion`), `POST /api/v1/internal/shutdown` (по токену `X-BuildPlan-Instance-Token`), `GET /bootstrap` |
| Проекты | `POST /projects`, `PATCH /projects/:projectId`, `GET /projects/:projectId/workspace` |
| Импорт смет | `GET /sample-estimate.xlsx`, `POST /projects/:projectId/import/upload`, `POST /projects/:projectId/import/suggest-structure`, `POST /projects/:projectId/import/confirm` |
| Версии смет | `PUT /estimate-versions/:versionId/lines`, `POST /estimate-versions/:versionId/confirm`, `POST /estimate-versions/:versionId/adjust-prices`, `POST /estimate-versions/:versionId/classify` |
| Справочники | `PUT /catalog`, `POST /catalog/learn-mappings` |
| Сценарии и расчёт | `POST /projects/:projectId/scenarios`, `PUT /scenarios/:scenarioId`, `POST /scenarios/:scenarioId/freeze`, `POST /scenarios/:scenarioId/generate-from-estimate`, `POST /scenarios/:scenarioId/explore`, `GET /scenarios/:scenarioId/schedule-window`, `DELETE /scenarios/:scenarioId` |
| Базовый план и экспорт | `POST /projects/:projectId/baselines`, `POST /projects/:projectId/export` (JSON) или `GET` (query); контракт снимка и ошибок — [EXPORT.md](EXPORT.md) |
| Настройки и резервные копии | `PUT /settings/openrouter`, `GET /storage/backup` (потоковая отдача), `POST /storage/restore` (`multipart/form-data` до 512 МБ `.json`/`.json.gz` или JSON) |

Подбор вариантов из интерфейса передаёт `snapshotId` показанного расчёта в `POST /scenarios/:scenarioId/explore`. Ответ возвращает ID использованного снимка. Изменение сценария или параметров подбора скрывает прежние варианты. При применении кандидата клиент передаёт тот же `snapshotId` в `PUT /scenarios/:scenarioId`. Если уже записана другая редакция, оба маршрута возвращают 409 `SNAPSHOT_CONFLICT`; новая редакция не меняется. Обычные правки и прежние запросы подбора без ID остаются совместимыми.

Редактирование строк черновика не меняет ID версии сметы. Поэтому сервер отдельно сохраняет `linesRevision` при изменении строк или сверки и копирует её в `snapshot.normalizedEstimate.linesRevision` при расчёте. Первая редакция новой или неизменённой сметы обозначается её ID. Если редакции расходятся (или исторический снимок не содержит метки), подбор по снимку и применение возвращают **409 `ESTIMATE_REVISION_CONFLICT` без записи**. Поиск без привязки по-прежнему возможен, но в таком случае возвращает `snapshotId: null`, а не ID другого расчёта. Вкладки одного браузера передают только сигнал об изменении и перечитывают данные с сервера; защита записи от этого сигнала не зависит.

Сохранение самого сценария тоже извещает другие вкладки, даже если сметы нет. При возврате фокуса/видимости «Экономика и сценарии» заново проверяет открытый сценарий через локальный сервер, не переключая редактор на выбор другой вкладки. Пока редакция неизвестна, варианты скрыты, подбор и применение недоступны. После проверки выдачу можно снова показать только для того же снимка, редакции сметы и параметров; при другой редакции нужен новый подбор. Ошибка фонового чтения не снимает несохранённый ввод: повтор записи и повтор проверки — разные действия.

В «Экономике и сценариях» действие **«Пересчитать по текущей смете»** явно создаёт новый снимок с прежними операциями и бригадами; затем пользователь повторяет подбор. Утверждённый план, зафиксированный сценарий и выгрузка прежнего снимка не меняются. Для нового расчёта зафиксированного сценария нужна его копия. Миграции БД и автоматического пересчёта старых проектов нет.

## Разделение ответственности

- **Сервер** — единственный источник расчётов, планирования, проверок целостности и хранения. Ошибки записи в SQLite откатывают транзакцию и возвращают HTTP `500` без рассинхронизации памяти и диска; ошибки при восстановлении резервной копии атомарно откатывают и SQLite, и загруженные файлы.
- **Клиент (React)** — форматирование, ввод параметров (ползунки + кнопки + прямой ввод), интерактивная визуализация Ганта и численности (окно/помесячно), никаких дублирующих формул себестоимости/маржи/графика.
- **Windows-лаунчер (`launcher/`)** — жизненный цикл локального Node-сервера (Job Object + корректная остановка собственного процесса), выбор свободного порта `127.0.0.1`, проверка подлинности сервера, открытие Edge App Mode с отдельным профилем, single-instance (`Mutex` + Named Pipe), системный трей, миграция и выбор папки данных.
- **Безопасность**: `OPENROUTER_API_KEY` читается только сервером из `.env` и вырезается из диагностических логов; загруженные книги не исполняются; URL OpenRouter ограничен HTTPS allowlist (`openrouter.ai`, `api.openrouter.ai`); локальный режим строго биндится на `127.0.0.1` и блокирует запросы со сторонних веб-страниц (`localApiGuard.ts`); резервные копии проверяются по контрольной сумме SHA-256.
