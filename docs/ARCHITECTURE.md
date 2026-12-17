# Архитектура MVP (актуализировано в фазе P7)

## Фактический стек и ограничения

Модульный монолит на **TypeScript + Node.js 22 + Express 4 + Zod + `decimal.js` + SQLite (`node:sqlite`)** и фронтенд **React 19 + TypeScript + Vite 6 + Tailwind CSS v4** в едином репозитории.

- **Точная арифметика**: `decimal.js` (`ROUND_HALF_UP` до `0.01`) во всех финансовых и ресурсных модулях; денежные значения и объёмы в JSON и SQLite хранятся каноническими строками (без `Number`/float).
- **Импорт и экспорт**: `exceljs` (MIT) для безопасного read-only чтения `.xlsx/.xlsm` (без исполнения макросов и пересчёта формул) и выпуска редактируемых нативных `.xlsx`; `pdfkit` (MIT) с автопоиском кириллических TTF-шрифтов и горизонтальной пагинацией периодов для многостраничных векторных PDF (A3/A4); `multer` (MIT, лимит 25 МБ в памяти) для загрузки файлов.
- **График и численность**: собственный детерминированный React/SVG-компонент диаграммы Ганта (`ScheduleTab`) и график численности (переключатель дневного окна и помесячной агрегации без 1-годичного усечения).
- **Хранение данных**: транзакционная реляционная БД SQLite через встроенный модуль Node.js 22 `node:sqlite` (`data/buildplan.sqlite`, WAL, `PRAGMA foreign_keys = ON`), без нативных C++-аддонов, Docker, Redis, Firebase или платных сервисов. Реализован изолированный интерфейс `MvpStorageAdapter` (`SqliteMvpStorage` для приложения и `MemoryMvpStorage` только для unit/API-тестов), автоматическая миграция из legacy `data/mvp_state.json` с резервной копией, а также экспорт/восстановление резервных копий с проверкой SHA-256.
- **ИИ-адаптер**: опциональный серверный клиент OpenRouter (`src/server/ai/openRouterAdapter.ts`) с явным согласием пользователя, батчингом (до 40 позиций), SSRF-валидацией URL, строгой Zod-валидацией, пометкой всех ответов `unconfirmed_proposal` и локальным детерминированным fallback. Встроенного учёта токенов/расходов OpenRouter в MVP нет.
- **Режимы запуска**:
  - **Локальный запуск (Windows / Linux / macOS)**: по умолчанию `APP_HOST=127.0.0.1`, `APP_PORT=3000`, строгий локальный CORS, рабочие файлы в локальном `data/` (настраивается через `APP_DATA_DIR`). Для Windows предусмотрены `scripts/setup.ps1` и `scripts/start.ps1`.
  - **Google AI Studio Preview**: при `CLOUD_PREVIEW` / облачном окружении сервер слушает `0.0.0.0:3000`, в интерфейсе отображается явное уведомление о временном характере контейнера Preview и рекомендации скачивать резервную копию (`.json`).

## Структура репозитория

```text
BuildPlan-AI/
  AGENTS.md
  README.md
  START.md
  server.ts                           # Точка входа Express + Vite (dev) / static dist (prod)
  .env.example
  package.json
  docs/                               # ТЗ, архитектура, расчёты, экспорт, импорт, ADR, статус
  scripts/                            # setup.ps1, start.ps1 (Windows)
  src/
    shared/
      contracts.ts                    # Базовые доменные типы (TaxBasis, SupplyMode, StaffingType, P0)
      mvpContracts.ts                 # Полные контракты MVP (DTO, Decimal-строки)
    types/
      node-sqlite.d.ts                # Типы для встроенного node:sqlite (Node 22)
    server/
      app.ts                          # Фабрика Express, локальный/preview CORS, загрузка .env
      api/
        router.ts                     # REST API P0 (/api/v1)
        mvpRouter.ts                  # REST API MVP (/api/v1/mvp)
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
| Здоровье и загрузка | `GET /api/v1/health`, `GET /bootstrap` (возвращает `storageMode`, `runtimeEnvironment`) |
| Проекты | `POST /projects`, `PATCH /projects/:projectId`, `GET /projects/:projectId/workspace` |
| Импорт смет | `GET /sample-estimate.xlsx`, `POST /projects/:projectId/import/upload`, `POST /projects/:projectId/import/suggest-structure`, `POST /projects/:projectId/import/confirm` |
| Версии смет | `PUT /estimate-versions/:versionId/lines`, `POST /estimate-versions/:versionId/confirm`, `POST /estimate-versions/:versionId/adjust-prices`, `POST /estimate-versions/:versionId/classify` |
| Справочники | `PUT /catalog`, `POST /catalog/learn-mappings` |
| Сценарии и расчёт | `POST /projects/:projectId/scenarios`, `PUT /scenarios/:scenarioId`, `POST /scenarios/:scenarioId/freeze`, `POST /scenarios/:scenarioId/generate-from-estimate`, `POST /scenarios/:scenarioId/explore`, `GET /scenarios/:scenarioId/schedule-window`, `DELETE /scenarios/:scenarioId` |
| Базовый план и экспорт | `POST /projects/:projectId/baselines`, `POST /projects/:projectId/export` |
| Настройки и резервные копии | `PUT /settings/openrouter`, `GET /storage/backup`, `POST /storage/restore` |

## Разделение ответственности

- **Сервер** — единственный источник расчётов, планирования, проверок целостности и хранения. Ошибки записи в SQLite откатывают транзакцию и возвращают HTTP `500` без рассинхронизации памяти и диска.
- **Клиент (React)** — форматирование, ввод параметров (ползунки + кнопки + прямой ввод), интерактивная визуализация Ганта и численности (окно/помесячно), никаких дублирующих формул себестоимости/маржи/графика.
- **Безопасность**: `OPENROUTER_API_KEY` читается только на сервере из `.env`; загруженные книги не исполняются; URL OpenRouter проходит проверку на SSRF (блокировка loopback/link-local/private IP); резервные копии проверяются по контрольной сумме SHA-256.
