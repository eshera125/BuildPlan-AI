# Состояние разработки и handoff

## Текущее состояние

- Фаза: **P7 — MVP Hardening & Real Estimate Acceptance** завершена и проверена локально в Node.js 22 (`v22.24.0`); приложение работает в встроенном Preview Google AI Studio на порту 3000 (`storageMode: sqlite`, `runtimeEnvironment: cloud_preview`).
- Стек зафиксирован в ADR-014, ADR-016 и ADR-017 (TypeScript + Node.js 22 + Express + Zod + `decimal.js` + `node:sqlite` + `exceljs` + `pdfkit` + `multer` + React 19/Vite 6/Tailwind CSS; см. `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`).
- API-ключ `OPENROUTER_API_KEY` опционален, читается только сервером из `.env` и никогда не передаётся в браузер; без ключа работают локальный детерминированный подбор по справочнику и автоопределение структуры шапки Excel.
- Блокеры / непроверенное: не выполнялся запуск PowerShell-скриптов (`scripts/setup.ps1`, `scripts/start.ps1`) и открытие XLSX/PDF в Microsoft Excel на физической ОС Windows; не выполнялся запуск Playwright E2E в реальном Chromium (подготовлена спецификация `tests/e2e/smoke.spec.ts`); не выполнялся живой сетевой вызов к OpenRouter с реальным API-ключом пользователя (адаптер проверен на фейковом транспорте с батчингом, защитой от prompt injection и SSRF).
- Следующее действие: приёмка P7 пользователем в Preview и на копиях реальных смет Windows/локально.

## Шаблон записи после задачи

```text
Дата:
Агент / владелец:
Фаза / задача / ветка / PR:
Commit (если создан):
Что реализовано:
Изменённые модули:
Команды проверки и результаты:
Что не проверено / блокеры:
Решения и допущения (ссылка на ADR):
Следующий шаг / кому передано:
```

Добавлять записи ниже; общие решения — в DECISIONS.md. Не удалять чужие записи.

---

### Запись P0 — Foundation (16.12.2026)

```text
Дата: 2026-12-16
Агент / владелец: AI Studio Build Engineer
Фаза / задача / ветка / PR: P0 Foundation (вертикальный срез расчёта одной операции)
Commit (если создан): не создан локально (в контейнере отсутствует .git; публикация в GitHub через кнопку синхронизации)
Что реализовано:
- Каркас приложения на Node.js 22 + Express + React 19 + TypeScript + Vite 6 + Tailwind CSS v4 с фиксацией версий в package.json.
- Чистое серверное расчётное ядро на decimal.js (ROUND_HALF_UP до 0,01 ₽, без float), рабочий календарь с вехами и pro-rata расчётом окладов по календарным дням месяцев.
- Разделение null (неизвестно), 0 (подтверждённый ноль) и invalid (ошибка валидации / деление на ноль).
- API /api/v1: GET /health, GET /demo/p0, POST /demo/p0/calculate (с requestSeq), GET/POST/DELETE /demo/p0/scenarios.
- 3 синтетических демо-объекта (штукатурка C01/C02/S01/S06, кабель с давальческими материалами C07/C08, штатная бригада C03).
- Русскоязычный интерфейс без дублирования формул на клиенте: числовые рычаги (+/- и прямой ввод, отметка «неизвестно»), календарная лента операции, таблица экономики, сравнение неизменяемых снимков сценариев, явное описание границ P0.
- Скрипты для Windows (scripts/setup.ps1, scripts/start.ps1) и обновлённый README.md.
Изменённые модули:
- server.ts, package.json, tsconfig.json, vite.config.ts, vitest.config.ts, eslint.config.js, index.html, metadata.json
- src/shared/contracts.ts
- src/server/calculation/{decimalUtils.ts,calendar.ts,engine.ts}, src/server/services/demoService.ts, src/server/api/router.ts, src/server/app.ts
- src/{main.tsx,App.tsx,index.css}, src/api/p0Client.ts, src/utils/formatters.ts, src/components/{NumericControl.tsx,OperationCalendarPreview.tsx,EconomicsTable.tsx,SavedScenariosTable.tsx,SaveScenarioModal.tsx}
- tests/{calculation.test.ts,api.test.ts}
- scripts/{setup.ps1,start.ps1}, README.md, docs/DECISIONS.md, docs/STATUS.md
Команды проверки и результаты:
- npm test (Vitest): 2 файла, 16 из 16 тестов пройдены (C01-C03, C05-C09, C11, S01, S04-S06, API health/demo/calculate/scenarios).
- npm run lint (tsc --noEmit && eslint .): пройдено без ошибок и предупреждений.
- npm run build (vite build): сборка успешна.
Что не проверено / блокеры:
- Выполнение scripts/setup.ps1 и scripts/start.ps1 непосредственно на Windows-машине (среда запуска — Linux x64).
- Интерактивный E2E-прогон в реальном браузере Windows.
- Реальные сметы, OpenRouter API, выбор библиотек полного Ганта и PDF (перенесены на P1/P3/P5).
Решения и допущения (ссылка на ADR):
- ADR-014 (TypeScript/Express + decimal.js для P0 вместо Python/FastAPI из-за отсутствия pip и архитектуры порта 3000 в среде сборки).
- ADR-015 (перенос smoke-test полного Ганта и PDF-рендерера на P3 и P5).
Следующий шаг / кому передано:
- Пользователю на приёмку P0 и синхронизацию с GitHub. После подтверждения — старт фазы P1 (Smart Estimate).
```

---

### Запись P1–P6 — Полный MVP (16.12.2026)

```text
Дата: 2026-12-16
Агент / владелец: AI Studio Build Engineer
Фаза / задача / ветка / PR: Полный MVP (фазы P1–P6: Smart Estimate, справочники, многооперационный планировщик/Гант, сценарии и подбор вариантов, нативный экспорт XLSX/PDF, приёмка)
Commit (если создан): не создан локально (в контейнере отсутствует .git)
Что реализовано:
- P1 (Smart Estimate): безопасный read-only импорт .xlsx/.xlsm на exceljs (без исполнения макросов/формул, обнаружение формул без кэша, скрытых строк и итогов), мастер маппинга колонок, сохранённые профили, переключатель «Было / Стало», сверка сумм, версионность, diff повторного импорта (I06), пропорциональная корректировка договорных цен работ с отчётом об остатке округления (C10), локальный подбор по справочнику и опциональный серверный адаптер OpenRouter с явным согласием и строгой Zod-валидацией (I04).
- P2 (Справочники и работы): пулы ресурсов (оклад/сделка), нормативы выработки, расценки, виды работ, генерация производственных операций из подтверждённой сметы, дробление операций по фронтам и зонам.
- P3 (Планировщик и график): детерминированный эвристический планировщик на decimal.js без двойного бронирования пулов и фронтов (S03/S04), зависимости FS + лаг, детектор циклов (S05), вехи поставок «доступно с даты» (S02), единый расчётный снимок для производственного и договорного видов Ганта (День/Неделя/Месяц) и график плановой суточной численности/дефицита.
- P4 (Экономика, сценарии и подбор вариантов): единый расчёт окладников без дублирования между операциями (C04), разделение давальческих и закупаемых материалов, live-рычаги с защитой от устаревших ответов (requestSeq), подбор вариантов (срок / бюджет / ресурсы) с явной пометкой об эвристичности, сравнение сценариев и утверждение неизменяемого Baseline.
- P5 (Экспорт XLSX и PDF): редактируемые нативные XLSX (договорной ГПР, рабочий ГПР + суточная численность, внутренняя экономика, нормализованная смета) и многостраничные кириллические векторные PDF (A3/A4) из одного снимка, проверка отсутствия утечки себестоимости/ставок/прибыли в договорном режиме, журнал выгрузок.
- P6 (UX, данные и приёмка): 9-экранный интерфейс (Обзор, Объекты, Смета, Работы, Ресурсы и нормы, График, Экономика и сценарии, Экспорт, Настройки), предзаполненный синтетический объект «ЖК Северный, корпус 2», транзакционное хранилище data/mvp_state.json + неизменяемые исходники data/uploads/, совместимость всех маршрутов P0 (/api/v1/*).
Изменённые модули:
- server.ts, package.json, index.html, README.md, docs/DECISIONS.md, docs/STATUS.md
- src/shared/mvpContracts.ts
- src/server/calculation/{mvpEngine.ts,scenarioSolver.ts}
- src/server/import/excelImporter.ts, src/server/ai/openRouterAdapter.ts, src/server/export/exporters.ts
- src/server/services/mvpStore.ts, src/server/api/{mvpRouter.ts,router.ts}, src/server/app.ts
- src/api/mvpClient.ts, src/App.tsx
- src/components/mvp/{OverviewTab.tsx,ProjectsTab.tsx,EstimateTab.tsx,OperationsTab.tsx,CatalogTab.tsx,ScheduleTab.tsx,EconomicsScenariosTab.tsx,ExportTab.tsx,SettingsTab.tsx}
- tests/{api.test.ts,mvp.test.ts}
Команды проверки и результаты:
- npm test (Vitest): 3 файла, 26 из 26 тестов пройдены (включая C01-C11, S01-S06, I01-I06, U01, U04, U05 — бенчмарк 200 операций < 2000 мс, E2E-сценарий создания/импорта/генерации/утверждения/экспорта/перезапуска).
- npm run lint (tsc --noEmit && eslint .): пройдено без ошибок и предупреждений.
- npm run build (vite build): сборка успешна.
Что не проверено / блокеры:
- Запуск scripts/setup.ps1, scripts/start.ps1 и открытие экспортированных XLSX/PDF в Microsoft Excel / Adobe Reader на физической ОС Windows (среда проверки — Linux x64).
- Реальный сетевой вызов к OpenRouter с живым API-ключом пользователя (проверен фейковым сервером в автотесте I04).
Решения и допущения (ссылка на ADR):
- ADR-014, ADR-015, ADR-016 (выбор exceljs, pdfkit с системными кириллическими шрифтами, multer, собственного React/SVG Ганта и локального транзакционного JSON-хранилища).
Следующий шаг / кому передано:
- Пользователю на приёмку полного MVP (P0–P6) и тестирование на копиях реальных смет.
```

---

### Запись P7 — MVP Hardening & Real Estimate Acceptance (17.12.2026)

```text
Дата: 2026-12-17
Агент / владелец: AI Studio Build Engineer
Фаза / задача / ветка / PR: P7 — MVP Hardening & Real Estimate Acceptance (критические финансовые исправления, многофронтовый планировщик, транзакционная SQLite, батчинг OpenRouter и обучение справочника, UX-ползунки и многолетние экспорты)
Commit (если создан): не создан локально (синхронизация с GitHub через AI Studio)
Что реализовано:
- Финансовое ядро (F1–F10): выделен чистый модуль `src/server/calculation/estimateFinance.ts` (канонические суммы работ/материалов/итогов без двойного учёта `combinedTotal`, полный учёт отдельных материальных позиций, комплексных расценок, давальческих и смешанных поставок); выделен `src/server/calculation/operationGenerator.ts`; запрещено признание сценария экономически допустимым при неизвестной себестоимости/марже, пропущенных позициях или расхождении выручки со сметой; исключён float (`Number`) в `OperationsTab.tsx` (переведено на `decimal.js`); добавлена настраиваемая ставка НДС (`taxBasis: 'without_vat' | 'with_vat'`, `vatRatePct`) и раздельный учёт персонала (`permanent_staff` с оплачиваемыми простоями и неиспользованным штатом, `temporary_staff`, `piecework`).
- Планировщик и подбор вариантов: технологические зависимости создаются по каждому фронту отдельно (`frontId + workTypeCode`), `frontPoolRemaining` отделён от `op.maxCrewsByFront`, проверяются окна доступности фронтов/пулов и перерывы, снято 365-дневное усечение `dailyLoad` и добавлена помесячная агрегация `monthlyLoadSummary`, улучшен эвристический подбор вариантов (многопуловый перебор + опциональная рабочая неделя `5/6/7 дн.`) без заявления о глобальной оптимальности.
- Хранение и версионность: слой хранения отделён интерфейсом `MvpStorageAdapter` (`src/server/storage/sqliteStorage.ts` на встроенном `node:sqlite` Node 22 с WAL, foreign keys, явными транзакциями и автомиграцией из `mvp_state.json`; `memoryStorage.ts` только для тестов); при сбое записи возвращается HTTP 500 с откатом состояния; добавлены неизменяемость замороженных и baseline-сценариев (HTTP 409, `POST /scenarios/:id/freeze`), контроль принадлежности сущностей проекту (`OWNERSHIP_VIOLATION`), резервное копирование/восстановление с SHA-256 (`GET /storage/backup`, `POST /storage/restore`), автозагрузка `.env` и разделение режимов `local` (`127.0.0.1`) и `cloud_preview` (`0.0.0.0:3000`).
- OpenRouter и обучение справочника: батчинг классификации по 40 позиций, строгая пометка всех ИИ-выводов `unconfirmed_proposal`, предложения группировки и технологических зависимостей, определение структуры шапки Excel (`POST /import/suggest-structure`, до 15 обезличенных строк), сохранение подтверждённых сопоставлений в справочник (`POST /catalog/learn-mappings`) и усиленная SSRF-защита URL.
- Экспорт и быстрый интерфейс принятия решений: горизонтальная пагинация многолетних ГПР в PDF (`Период 1 из N`), динамическая подпись ставки НДС во всех формах, новый лист «Помесячная численность» и полный лист суточной численности в производственном XLSX, детализация штата/простоев и сверки в экономическом XLSX, 4-вопросный баннер решения на экране «Обзор», ползунки (`range`) + `−/+` + ввод и переключатель типа найма в «Экономика и сценарии», окно 60 дней / «По месяцам» в «График», кнопка «Сопоставить и рассчитать» и «Определить структуру (ИИ / Авто)» в «Смета», резервное копирование в «Настройки».
- Документация и E2E: актуализированы `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` (ADR-017–ADR-020), `README.md`, `docs/STATUS.md`; добавлен шаблон E2E `tests/e2e/smoke.spec.ts`.
Изменённые модули:
- src/shared/{contracts.ts,mvpContracts.ts}, src/types/node-sqlite.d.ts
- src/server/calculation/{estimateFinance.ts,operationGenerator.ts,mvpEngine.ts,scenarioSolver.ts}
- src/server/storage/{storageAdapter.ts,sqliteStorage.ts,memoryStorage.ts}
- src/server/import/excelImporter.ts, src/server/ai/openRouterAdapter.ts, src/server/export/exporters.ts
- src/server/services/mvpStore.ts, src/server/api/{router.ts,mvpRouter.ts}, src/server/app.ts, server.ts, .env.example
- src/utils/formatters.ts, src/api/mvpClient.ts, src/App.tsx
- src/components/mvp/{OverviewTab.tsx,ProjectsTab.tsx,EstimateTab.tsx,OperationsTab.tsx,CatalogTab.tsx,ScheduleTab.tsx,EconomicsScenariosTab.tsx,SettingsTab.tsx}
- tests/{mvp.test.ts,p7_hardening.test.ts,e2e/smoke.spec.ts}
- AGENTS.md, README.md, docs/{ARCHITECTURE.md,DECISIONS.md,STATUS.md}
Команды проверки и результаты:
- npm test (Vitest): 4 файла, 43 из 43 тестов пройдены (включая 17 новых регрессионных тестов P7 в tests/p7_hardening.test.ts).
- npm run lint (tsc --noEmit && eslint .): пройдено без ошибок и предупреждений.
- npm run build (vite build / compile_applet): сборка успешна.
- HTTP smoke-проверка Preview (http://127.0.0.1:3000): GET / -> 200 HTML; GET /api/v1/health -> ok (phase: MVP Hardened (P0-P7), storageMode: sqlite, runtimeEnvironment: cloud_preview); GET /api/v1/mvp/bootstrap и GET /api/v1/mvp/projects/:id/workspace -> 200 OK с подтверждённой автомиграцией legacy-состояния в SQLite.
Что не проверено / блокеры:
- Запуск Windows PowerShell-скриптов (scripts/setup.ps1, scripts/start.ps1) и открытие выгруженных XLSX/PDF в Microsoft Excel / Adobe Reader на физической ОС Windows.
- Прогон tests/e2e/smoke.spec.ts в реальном браузере Chromium (Playwright/Chromium не установлены в контейнере сборки).
- Живой сетевой вызов OpenRouter с реальным API-ключом пользователя (проверено на мок-транспорте с реальным форматом батчей и валидацией схем).
Решения и допущения (ссылка на ADR):
- ADR-017 (SQLite на встроенном node:sqlite Node 22), ADR-018 (каноническая финансовая модель сметы и три типа найма), ADR-019 (батчинг OpenRouter, структура шапки и обучение справочника), ADR-020 (разделение local и Cloud Preview, горизонтальная PDF-пагинация).
Следующий шаг / кому передано:
- Пользователю на приёмку P7 на копиях реальных смет в Preview и локально на Windows.
```



