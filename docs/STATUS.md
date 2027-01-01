# Состояние разработки и handoff

## Текущее состояние

**Решение от 2027-01-01: MVP принят пользователем (статус «Принят»).** Ответ пользователя: «MVP принят». Проверенный код Windows-кандидата P7.2: `3bacc0b472d1365753e7c95497c5916a6f407ff2`. Коммит с итоговым протоколом `28267ab` не является новой испытанной сборкой.

- **Поставка:** артефакт Windows собран из `3bacc0b` в ветке `feat/windows-acceptance-2026-12-20`. В рамках приёмки ветку не сливали в `main`, тег и релиз не создавали. [CI №53024704625](https://github.com/eshera125/BuildPlan-AI/actions/runs/53024704625): 4/4 задания успешны. [Portable ZIP](https://github.com/eshera125/BuildPlan-AI/actions/runs/53024704625/artifacts/18355295235), ID `18355295235`, доступен до 30.01.2027 19:27:26 UTC. SHA-256 внутреннего ZIP сверена с файлом `.sha256`.
- **Что подтверждено:** Vitest 112/112, xUnit 21/21. Playwright: 28/28 в Chromium в CI; на SAY-Book ревьюер повторил прогон на `3bacc0b` в Edge, 28/28. Отдельно на SAY-Book из распакованного CI-архива запущен `BuildPlan.exe`: Edge и трей работают, повторный запуск оставил один сервер, перезапуск сохранил объект, выход освободил порт. Проверка из Actions до упаковки сама по себе этого не доказывает.
- **Где граница:** существующая учётная запись Windows 11; новый профиль/другой ПК и межверсионное обновление не проверены. Для этого кандидата четыре файла сверены автоматически, без ручной проверки в настольном Excel и визуальной проверки PDF человеком. Офлайн моделировался без выключения сетевого адаптера.
- **Протокол:** [решение пользователя, доказательства и открытые проверки](./PROTOCOL-2026-12-31-windows-acceptance.md); [исходное ТЗ](./TZ-2026-12-20-windows-acceptance.md), [отчёт по нагрузке](./BENCH-2026-12-windows.md).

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

### 2026-12-17 — P7.1 Final MVP Corrections (устранение остаточных дефектов перед приёмкой MVP)

```
Дата / ветка / агент: 2026-12-17 / main / AI Studio Build (P7.1 Final MVP Corrections)
Фаза и задача: P7.1 — устранение остаточных дефектов по итогам независимого ревью GitHub перед практической приёмкой MVP
Что сделано:
- Регрессионные тесты (test-first): создан `tests/p7_1_corrections.test.ts` (13 тестов), воспроизводивших все дефекты до исправлений и подтвердивших исправления после.
- Финансовая корректность и подбор вариантов:
  - `exploreScenarioVariants` принимает и пробрасывает связанную `EstimateVersion` в `calculateMvpScenario`; варианты разделены на `confirmed` / `preliminary` / `infeasible` (`confirmedFeasibleCount`, `preliminaryFeasibleCount`), неполные или несверенные расчёты не признаются подтверждённо допустимыми.
  - `createAdjustedEstimateVersion` адаптирован к `estimateFinance.ts`: запрещена корректировка контрольной колонки `combined` при наличии раздельных работ/материалов, поддержан режим пропорциональной корректировки `work_and_material`, зависимый итог «Всего» пересчитывается синхронно, проверяется совпадение фактической дельты договора `actualContractDelta` с запрошенным изменением.
  - Неизвестные объёмы (`volumeUnknown`), отсутствующие кэши формул Excel (`missingCachedValue`), расхождения сумм (`mismatchWarning`) и неизвестные договорные суммы не приводятся к подтверждённым нулям и блокируют присвоение расчёту статуса `complete`.
- Автоматизация, ИИ и справочник:
  - Кнопка «Сопоставить и рассчитать» переведена на гибридный режим (`mode: 'hybrid'`): сначала подтверждённый справочник, для неизвестных и неоднозначных позиций — OpenRouter при настроенном ключе и согласии пользователя; сохранены отдельные режимы «Локально (справочник)» и «Полный ИИ (OpenRouter)».
  - В панели проверки классификации добавлено индивидуальное редактирование вида работ, нормы, состава бригады, сдельной ставки и лагов зависимостей с явными чекбоксами подтверждения; серверный `/catalog/learn-mappings` требует `confirmedByUser: true` (HTTP 422 иначе) и строгий разбор `Decimal`.
  - В `operationGenerator.ts` удалён fallback `?? pools[0]` и усилена строгая проверка совместимости единиц измерения (`normalizeUnitKey`) и `source === 'confirmed'` для норм/ставок/пулов; в локальном матчинге OpenRouter-адаптера добавлена проверка совместимости единиц.
- Персонал и накладные:
  - В `mvpEngine.ts` и UI добавлены независимые периоды содержания персонала (`retentionStart` / `retentionEnd` для `permanent_staff` и `temporary_staff`), учёт ожидания постоянного штата до открытия фронта (`plannedStartDate` → `workStartDate`), и независимый период начисления временных накладных (`overheadStartDate` / `overheadEndDate`).
- Хранилище, безопасность и Windows-запуск:
  - Введён формат `buildplan-ai-backup-v2` с `scope=full` (БД + исходные файлы смет в base64 с SHA-256) и `scope=database_only`, с проверкой SHA-256 и ограничением пути при восстановлении.
  - В `SqliteMvpStorage.importBackup` убрано подавление ошибок: сбой обязательного предвосстановительного бэкапа прерывает restore без изменения БД.
  - В `validateOpenRouterBaseUrl` введён строгий allowlist HTTPS-хостов (`openrouter.ai`, `api.openrouter.ai` + опционально серверная переменная `OPENROUTER_ALLOWED_HOSTS`).
  - Скрипт `npm start` переведён на кроссплатформенный `tsx server.ts --prod` (совместимо с Windows PowerShell/CMD), в `scripts/start.ps1` добавлен флаг `-Prod`.
Изменённые модули:
- src/shared/mvpContracts.ts
- src/server/calculation/{estimateFinance.ts,operationGenerator.ts,mvpEngine.ts,scenarioSolver.ts}
- src/server/ai/openRouterAdapter.ts
- src/server/storage/{storageAdapter.ts,sqliteStorage.ts,memoryStorage.ts}
- src/server/services/mvpStore.ts, src/server/api/mvpRouter.ts, src/server/app.ts, server.ts
- package.json, scripts/start.ps1
- src/api/mvpClient.ts, src/components/mvp/{EstimateTab.tsx,EconomicsScenariosTab.tsx,SettingsTab.tsx}
- tests/{p7_1_corrections.test.ts,p7_hardening.test.ts}
- docs/{DECISIONS.md,STATUS.md}
Команды проверки и результаты:
- npm test (Vitest): 5 файлов, 56 из 56 тестов пройдены (включая 13 новых регрессионных тестов P7.1 в tests/p7_1_corrections.test.ts).
- npm run lint (tsc --noEmit && eslint .): пройдено без ошибок и предупреждений.
- npm run build (vite build / compile_applet): сборка успешна.
- HTTP smoke-проверка Preview (http://127.0.0.1:3000): GET / -> 200 HTML; GET /api/v1/health -> 200 OK (storageMode: sqlite, runtimeEnvironment: cloud_preview); GET /api/v1/mvp/bootstrap -> 200 OK; GET /api/v1/mvp/storage/backup?scope=full -> 200 OK (format: buildplan-ai-backup-v2, sha256: ok).
Что не проверено / блокеры:
- Запуск Windows PowerShell/CMD (`npm start`, `scripts/setup.ps1`, `scripts/start.ps1 -Prod`) и открытие XLSX/PDF в Microsoft Excel / Adobe Reader на физической ОС Windows.
- Прогон E2E в реальном браузере Chromium (Playwright/Chromium не установлены в контейнере сборки).
- Живой сетевой вызов к реальному API OpenRouter с пользовательским ключом (покрыто тестами с мок-транспортом и валидацией схем/allowlist).
Решения и допущения (ссылка на ADR):
- ADR-021 (завершающие исправления P7.1 перед практической приёмкой MVP).
Следующий шаг / кому передано:
- Синхронизация изменений в GitHub и практическая приёмка MVP пользователем.
```

---

### 2026-12-17 — P7.2 Windows Launcher & Distribution

```text
Дата / ветка / агент: 2026-12-17 / main / AI Studio Build (P7.2 Windows Launcher & Distribution)
Фаза и задача: P7.2 — автономный Windows-лаунчер (C#/.NET 10 WinForms + Edge App Mode), standalone production-сборка, защита локального API, GitHub Actions portable ZIP и доработки резервного копирования/восстановления
Что сделано:
- Windows-лаунчер (`launcher/`, C#/.NET 10 WinForms, `net10.0-windows`, self-contained `win-x64`, `WinExe` без консоли):
  - `BuildPlan.Launcher.csproj`, валидная иконка `Assets/buildplan.ico`, `Program.cs`, `TrayApplicationContext.cs`, сервисы `AppPaths`, `PortAllocator`, `WindowsJobObject` (гарантированная очистка собственного `node.exe`), `ServerHostManager` (проверка `instanceId` на `/api/v1/health` и мягкая остановка через `/api/v1/internal/shutdown` только собственного PID), `EdgeBrowserLauncher` (автопоиск Edge в реестре и стандартных путях, `--app` + изолированный `--user-data-dir`, fallback в системный браузер), `SingleInstanceIpc` (`Mutex` + Named Pipe `CurrentUserOnly`), `DataMigrationService` (безопасная миграция с предмиграционным бэкапом и подтверждением перезаписи), `DiagnosticsLogger` (с маскированием секретов и токенов).
  - Системный трей со всеми командами на русском (открыть, перезапустить сервер, открыть папки данных/бэкапов/логов, выбрать папку данных, завершить работу) и хранение в `%LOCALAPPDATA%\BuildPlanAI\` (`data`, `backups`, `logs`, `browser-profile`, `config`).
  - Модульные тесты лаунчера `launcher/BuildPlan.Launcher.Tests/` (xUnit, 7 тестов).
- Автономный production-сервер и защита локального API:
  - `src/server/prodServer.ts` + `tsconfig.server.json` (`npm run build:prod` → `dist/` + `dist-server/`, `npm run start:prod` без Vite/tsx/devDependencies, независимость от CWD, пути с пробелами и кириллицей, запрет нелокального `0.0.0.0` в `local`, ясная ошибка при повреждении `dist/index.html`).
  - `src/server/security/localApiGuard.ts`: в `local`-режиме блокирует чужие `Origin`, `Sec-Fetch-Site: cross-site`, нелокальные `Host` (DNS-rebinding) и чужие `Referer` на мутациях (`HTTP 403`), сохраняя полную совместимость с Google AI Studio Preview (`cloud_preview`).
  - В `/api/v1/health` добавлены `instanceId` и `nodeVersion`; добавлен защищённый токеном `POST /api/v1/internal/shutdown`.
- Доработки резервного копирования и восстановления (раздел 8 P7.1):
  - `exportBackup({ scope: 'full' })` больше не пропускает молча отсутствующие или повреждённые файлы в `uploads/` — возвращает явную ошибку `STORAGE_READ_ERROR` со списком файлов.
  - `importBackupWithStats` выполняет 3-фазное атомарное восстановление (staging файлов → коммит SQLite с обязательным предвосстановительным бэкапом → перенос файлов с откатом) и при любом сбое откатывает и SQLite, и файлы, очищая временные каталоги.
  - `GET /storage/backup` переведён на потоковую запись чанками; `POST /storage/restore` принимает `multipart/form-data` до 512 МБ (с поддержкой `.json` и `.json.gz`) через дисковый буфер с очисткой временного файла в `finally`; клиент `SettingsTab` отправляет файл через `FormData` без лимита 32 МБ JSON.
- Сборка и CI/CD для Windows:
  - `scripts/build-portable-windows.ps1` (проверка Node `22.14.0` и `node:sqlite`, `npm run build:prod`, `dotnet publish` self-contained single-file, чистая раскладка с `npm ci --omit=dev`, аудит отсутствия `.sqlite`/`.xlsx`/`.env`/`vite`, живой smoke-тест из папки с пробелами и кириллицей, упаковка `BuildPlan-AI-Windows-x64-Portable.zip` + `.sha256`).
  - `.github/workflows/windows-build.yml` (`workflow_dispatch` + теги `v*`, `windows-latest`, Node `22.14.0`, `.NET 10.0.x`, `npm ci`, lint, `npm test`, `dotnet test`, упаковка, артефакты Actions и публикация в GitHub Releases на тегах `v*`).
  - Сгенерирован `package-lock.json` для воспроизводимого `npm ci` и кэширования в GitHub Actions.
- Документация: создан `docs/WINDOWS_INSTALL.md`, обновлены `README.md`, `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/DECISIONS.md` (ADR-022) и `docs/STATUS.md`.
Изменённые модули:
- launcher/{BuildPlan.Launcher.csproj,Program.cs,TrayApplicationContext.cs,Assets/buildplan.ico,Models/*,Services/*,BuildPlan.Launcher.Tests/*}
- scripts/build-portable-windows.ps1, .github/workflows/windows-build.yml
- src/server/{prodServer.ts,app.ts,security/localApiGuard.ts,api/router.ts,api/mvpRouter.ts,calculation/decimalUtils.ts,services/mvpStore.ts,storage/storageAdapter.ts,storage/sqliteStorage.ts,storage/memoryStorage.ts}
- src/shared/contracts.ts, src/api/mvpClient.ts, src/components/mvp/SettingsTab.tsx
- server.ts, tsconfig.server.json, package.json, package-lock.json, eslint.config.js, .gitignore, .env.example
- tests/{p7_2_distribution.test.ts,api.test.ts}
- docs/{WINDOWS_INSTALL.md,ARCHITECTURE.md,ROADMAP.md,DECISIONS.md,STATUS.md}, README.md, AGENTS.md
Команды проверки и результаты:
- npm run build:prod (vite build && tsc -p tsconfig.server.json): сборка успешна (dist/ + dist-server/).
- npm test (Vitest): 6 файлов, 64 из 64 тестов пройдены (включая 8 новых тестов P7.2 в tests/p7_2_distribution.test.ts: localApiGuard, Cloud Preview passthrough, instanceId/shutdown, Cyrillic+spaces prodServer, строгий full backup, атомарный откат БД+файлов, multipart/gzip restore > 33 МБ).
- Живой smoke-тест скомпилированного сервера (`node dist-server/server/prodServer.js` из CWD `/tmp` с путём с пробелами и кириллицей): пройден (health 200, instanceId совпал, dist/index.html отдан, чужой Origin получил 403, /api/v1/internal/shutdown завершил процесс с кодом 0, buildplan.sqlite создан).
- npm run lint (tsc --noEmit && eslint .): пройден без ошибок.
- Проверка Google AI Studio Preview (http://127.0.0.1:3000): GET /, GET /api/v1/health, GET /api/v1/mvp/bootstrap -> 200 OK.
Что не проверено / блокеры:
- Компиляция C#/.NET 10 (`dotnet build` / `dotnet publish`) и запуск xUnit-тестов (`dotnet test`) НЕ выполнялись: в Linux-контейнере отсутствует .NET SDK.
- Workflow `.github/workflows/windows-build.yml` и скрипт `scripts/build-portable-windows.ps1` НЕ запускались в GitHub Actions / на Windows.
- Запуск `BuildPlan.exe`, Microsoft Edge App Mode, системного трея, single-instance и миграции данных на физической ОС Windows НЕ проверялся.
Решения и допущения (ссылка на ADR):
- ADR-022 (Windows-лаунчер на C#/.NET 10 WinForms + Edge App Mode, standalone production-сервер, localApiGuard, атомарное восстановление и multipart/gzip restore >32 МБ).
Следующий шаг / кому передано:
- Пользователю: синхронизировать изменения в GitHub, запустить workflow «Build Windows Portable Distribution» (Actions → Run workflow или тег `v*`) и проверить собранный `BuildPlan-AI-Windows-x64-Portable.zip` на Windows.
```

---

### 2026-12-17 — P7.2 Windows CI Cross-Platform Lockfile & Audit Fix (после Run ID 50129682502)

```text
Дата / ветка / агент: 2026-12-17 / main / AI Studio Build
Фаза и задача: Исправление падения первой Windows-сборки GitHub Actions (Run ID 50129682502: Cannot find module @rollup/rollup-win32-x64-msvc из-за npm/cli#4828), усиление Windows CI и разбор npm audit без --force
Что сделано:
- Кроссплатформенный `package-lock.json`: перегенерирован в полностью чистом каталоге без `node_modules` (`npm install --package-lock-only`), подтверждено наличие всех 8 платформенных optionalDependencies для Linux x64 и Windows x64 (`@rollup/rollup-win32-x64-msvc`, `@esbuild/win32-x64`, `@tailwindcss/oxide-win32-x64-msvc`, `lightningcss-win32-x64-msvc` и их Linux-аналогов).
- Pre-flight проверка нативных зависимостей (`scripts/verify-platform-deps.mjs`): проверяет полноту lock-файла (Linux + Windows x64) и физическое наличие нативных бинарников Rollup, esbuild, Tailwind Oxide и Lightning CSS для текущей ОС после строгого `npm ci`.
- Обновлён `.github/workflows/windows-build.yml`: добавлен автоматический запуск на `push` в `main` (сохранены `workflow_dispatch` и теги `v*`), добавлен `concurrency` с отменой устаревших сборок ветки, строгий `npm ci` без fallback, проверки версий PowerShell/Node 22.14.0 (`node:sqlite`)/.NET 10, `scripts/verify-platform-deps.mjs`, без отключения тестов и без `continue-on-error`.
- Усилен `scripts/build-portable-windows.ps1`: совместимость с Windows PowerShell 5.1 и `pwsh` 7 (безопасная проверка `$_.Exception.Response` под `Set-StrictMode -Version Latest`, асинхронное чтение stdout/stderr при smoke-тесте без риска блокировки буфера, строгий `npm ci --omit=dev --ignore-scripts`, проверка `node:sqlite` у скопированного `runtime\node\node.exe`, удаление лишнего `package-lock.json` из упакованного `app/`).
- Разбор `npm audit` (без `npm audit fix --force`, без изменения функциональности):
  - Безопасные SemVer-совместимые обновления: `express` `4.21.2 → 4.22.3` (закрыты все 4 production-уязвимости `express`/`body-parser`/`path-to-regexp`/`qs`), `vite` `6.1.1 → 6.4.6`, `vitest` `3.0.6 → 3.2.7`, `eslint` / `@eslint/js` `9.20.0 → 9.39.5`, `typescript-eslint` `8.24.0 → 8.76.0`; `@types/multer` и `@types/pdfkit` перенесены в `devDependencies`.
  - Итог аудита снижен с 28 (3 critical, 7 high) до 13 (2 critical dev-only, 4 high):
    - Production (`npm audit --omit=dev`): 0 critical, 3 high, 6 moderate (9 всего; осталось только `exceljs@4.4.0` → транзитивные `archiver`/`unzipper`/`glob`/`uuid`, где audit предлагает разрушительный даунгрейд до `exceljs@1.7.0`, при том что BuildPlan AI использует `exceljs` только в памяти через буфер без распаковки на диск; и `zod@3.24.2`, где фикс требует мажорного breaking-перехода на `zod@4.x`).
    - Dev-only (не попадают в портативный Windows-архив из-за `npm ci --omit=dev`): 2 critical + 1 high + 1 moderate (`vitest@3.2.7` → `tinypool`/`@vitest/mocker` и `tar`, требуют мажорного перехода на `vitest@5.x`).
Изменённые модули:
- package.json, package-lock.json
- scripts/verify-platform-deps.mjs, scripts/build-portable-windows.ps1
- .github/workflows/windows-build.yml
- tests/p7_2_distribution.test.ts, docs/WINDOWS_INSTALL.md, docs/STATUS.md
Команды проверки и результаты (Linux-контейнер):
- npm ci && node scripts/verify-platform-deps.mjs: OK (8/8 записей lockfile + 4/4 Linux x64 бинарника).
- npm run build:prod && npm test && npm run lint: пройдено (6 файлов, 64/64 тестов).
- Google AI Studio Preview (http://127.0.0.1:3000): GET /, /api/v1/health, /api/v1/mvp/bootstrap -> 200 OK.
Что НЕ проверено (критерий завершения НЕ закрыт до прогона в GitHub Actions):
- Повторный прогон `.github/workflows/windows-build.yml` на `windows-latest` в GitHub Actions (установка Windows x64 нативных бинарников, `dotnet test`, компиляция `BuildPlan.exe`, smoke-тест на Windows, публикация `BuildPlan-AI-Windows-x64-Portable.zip`).
Следующий шаг / кому передано:
- Пользователю: запушить изменения в `main` — workflow запустится автоматически; задача считается завершённой только после зелёного прогона GitHub Actions и скачивания/проверки `BuildPlan-AI-Windows-x64-Portable.zip`.
```

---

### 2026-12-17 — P7.2 Pin .NET 10 SDK via `global.json` (после Run ID 50133889632)

```text
Дата / ветка / агент: 2026-12-17 / main / AI Studio Build
Фаза и задача: Устранение выбора предустановленного .NET 11 SDK (`11.0.101`) вместо установленного .NET 10 SDK (`10.0.405`) на `windows-latest` в GitHub Actions
Что сделано:
- Создан корневой `global.json` (`version: "10.0.100"`, `rollForward: "latestFeature"`, `allowPrerelease: false`), привязывающий `dotnet --version`, `dotnet test` и `dotnet publish` к ветке SDK `10.0.x`.
- Проверена согласованность `global.json`, `actions/setup-dotnet@v4` (`dotnet-version: '10.0.x'`), `launcher/BuildPlan.Launcher.csproj` (`net10.0-windows`), `launcher/BuildPlan.Launcher.Tests/BuildPlan.Launcher.Tests.csproj` (`net10.0-windows`) и `scripts/build-portable-windows.ps1`; усилена диагностика активного SDK в CI и скрипте сборки.
- Сохранён кроссплатформенный `package-lock.json`; добавлена проверка `global.json` и `TargetFramework` в `tests/p7_2_distribution.test.ts`.
Команды проверки и результаты (Linux-контейнер):
- node scripts/verify-platform-deps.mjs && npm test && npm run lint && compile_applet: пройдено (64/64 тестов).
Что НЕ проверено:
- Повторный прогон `.github/workflows/windows-build.yml` в GitHub Actions (`windows-latest`) после синхронизации с GitHub — задача остаётся незавершённой до зелёного прогона workflow и выпуска `BuildPlan-AI-Windows-x64-Portable.zip`.
```

---

### 2026-12-17 — P7.2 Windows SQLite Lifecycle Closure, Packager Hardening & Parallel CI Jobs (после Run ID 50136945709)

```text
Дата / ветка / агент: 2026-12-17 / main / AI Studio Build
Фаза и задача: Устранение EBUSY при удалении временных SQLite-каталогов на Windows (Run ID 50136945709), аудит оставшихся Windows-рисков и разделение Windows CI на параллельные джобы Node.js и .NET
Что сделано:
- Корректное закрытие SQLite во всех тестах (без подавления EBUSY, без отключения тестов и без замены SQLite на MemoryMvpStorage):
  - `tests/api.test.ts`, `tests/mvp.test.ts`, `tests/p7_hardening.test.ts`, `tests/p7_1_corrections.test.ts`, `tests/p7_2_distribution.test.ts` переведены на `createApiAppWithLifecycle` с гарантированным `closeStorage()` / `store.close()` / `sqlite.close()` в `finally` и `afterAll` до `fs.rmSync`, включая повторно открываемые экземпляры БД.
  - Добавлен регрессионный тест в `tests/p7_2_distribution.test.ts`: создание БД, запись, закрытие, повторное открытие, проверка данных, закрытие и строгое удаление каталога (`fs.rmSync(dir, { recursive: true, force: false })`).
- Надёжное закрытие SQLite и запуск на Windows в приложении:
  - `src/server/storage/sqliteStorage.ts`: `PRAGMA wal_checkpoint(TRUNCATE)` перед `db.close()` для сброса `-wal`/`-shm` на Windows и закрытие дескриптора при ошибке в `openAndMigrate()`.
  - `src/server/prodServer.ts`: страховочный `process.once('exit', () => closeStorage())` и регистронезависимое сравнение буквы диска в `isEntryPoint` на `win32`.
- Превентивный аудит `scripts/build-portable-windows.ps1` и лаунчера C#/.NET 10:
  - В `scripts/build-portable-windows.ps1` исправлено создание родительского каталога `"Папка с пробелами"` до `Copy-Item` в smoke-тесте.
  - Заменены обработчики `DataReceivedEventHandler` (падающие на ThreadPool без PowerShell Runspace) на асинхронное чтение `$proc.StandardOutput.ReadToEndAsync()` / `$proc.StandardError.ReadToEndAsync()` с ожиданием завершения процесса до очистки временного каталога.
- Разделение `.github/workflows/windows-build.yml` на 3 джобы:
  - Параллельные `verify-node` (Node 22.14.0, `node:sqlite`, `npm ci`, `verify-platform-deps.mjs`, `npm run lint`, `npm test`, `npm run build:prod`) и `verify-launcher` (.NET 10 через `global.json`, `dotnet test`, `dotnet build`).
  - Итоговый `package-windows-portable` (`needs: [verify-node, verify-launcher]`): сборка `BuildPlan.exe`, smoke-тест с кириллицей и пробелами, публикация `BuildPlan-AI-Windows-x64-Portable.zip` + `.sha256` и релиз на тегах `v*`.
Что НЕ проверено (критерий завершения НЕ закрыт до зелёного прогона GitHub Actions):
- Повторный прогон `.github/workflows/windows-build.yml` на `windows-latest` (Vitest на Windows без EBUSY, `dotnet test`, `dotnet publish`, smoke-тест PowerShell и публикация `BuildPlan-AI-Windows-x64-Portable.zip`).
```

---

### 2026-12-17 — P7.2 C# Launcher CS1503 Fix (после Run ID 50139979736)

```text
Дата / ветка / агент: 2026-12-17 / main / AI Studio Build
Фаза и задача: Устранение ошибки компиляции C# CS1503 в `launcher/Services/ServerHostManager.cs` и аудит всего C#-кода лаунчера после Run ID 50139979736 (в котором `verify-node` на Windows полностью прошёл: 65/65 тестов, lint и production-сборка)
Что сделано:
- `launcher/Services/ServerHostManager.cs`: в обработчиках `proc.OutputDataReceived` и `proc.ErrorDataReceived` параметр `_` заменён на `sender`, что устранило конфликт с `out _` в `_recentErrors.TryDequeue(out _)` (CS1503).
- Аудит всего каталога `launcher/`: дополнительно убрано затенение discard `_` параметром лямбды в `launcher/TrayApplicationContext.cs` (`_uiContext.Post(state => ...)`), а также переименован параметр `_` на `sender` в `launcher/Program.cs` (`Application.ThreadException`). Проверены все `using`, nullable-аннотации, xUnit-тесты и совместимость с `net10.0-windows` и `PublishSingleFile`.
- Компоненты Node.js, тесты Vitest, расчётное ядро и параллельный workflow CI не изменялись.
Что НЕ проверено (критерий завершения НЕ закрыт до зелёного прогона GitHub Actions):
- Компиляция C#, прохождение xUnit-тестов (`verify-launcher`), упаковка `BuildPlan.exe` и публикация `BuildPlan-AI-Windows-x64-Portable.zip` (`package-windows-portable`) на `windows-latest` после синхронизации с GitHub.
```


---

### 2026-12-31 · Задача А: Windows-кандидат и запуск из исходников

**База и поставка.** Ветка `feat/windows-acceptance-2026-12-20`, HEAD `1a611a42a95163f957ffc9ce898781aa1c3bc83d`. [CI №50141848341](https://github.com/eshera125/BuildPlan-AI/actions/runs/50141848341) успешен, артефакт `BuildPlan-AI-Windows-x64-Portable`, ID `17158131330`, `99045255` байт, срок хранения до `2027-01-16T19:49:05Z`. Стадийный smoke запускает **комплектный Node + сервер до создания ZIP**; запуска EXE из распакованного ZIP, Edge, трея и сохранности реальных данных эта проверка не доказывает. Релиза по тегу в этом прогоне не было; браузерный E2E и живой OpenRouter не подтверждены.

**Что изменено.** Добавлено [исходное ТЗ](TZ-2026-12-20-windows-acceptance.md); обновлены эта сводка, `README.md`, `START.md` и [Windows-инструкция](WINDOWS_INSTALL.md). В `scripts/setup.ps1` проверяются минимальная версия 22.14.0 и запрос SQLite в памяти, установка идёт строго через `npm ci`. `scripts/start.ps1 -Prod` собирает и запускает именно `dist-server/server/prodServer.js`; обычный режим вызывает `npm run dev`. Нативные ошибки не игнорируются; в упаковщике добавлены проверки команд определения версий Node/.NET.

**Что проверено локально (только синтетика).** Windows 11 x64, Windows PowerShell **5.1.26100.10248** и PowerShell **7.7.0**. Для каждой оболочки использовалась отдельная исходная копия без `node_modules`, Node **22.14.0**, npm **10.9.2**, временные БД/настройки и отдельные порты. Оба `setup` завершились кодом 0: lockfile без изменений, по **65/65** Vitest. Оба production- и оба dev-старта отдали **200** на `/` и `/api/v1/health`. Различены собранный HTML и dev-клиент Vite, проверены идентификатор своего экземпляра и локальный SQLite. После завершения все четыре порта освобождены. Запуск из исходников не заменяет проверку распакованного лаунчера.

**Финальная проверка рабочей копии:** `npm run lint` → 0, `npm test` → 0 (**65/65**, 6 файлов), `npm run build:prod` → 0. На минимальных независимых фикстурах обе оболочки корректно прервали выполнение при ошибках (14/14 ожидаемых отказов). Следующая независимая задача: физическая Windows-приёмка и проверка безопасного переключения папок. Коммита, тега и публикации в задаче А нет.

---

### 2026-12-31 · Повторная проверка А (R1): проектный `.env` в production

`scripts/start.ps1 -Prod` при отсутствии `APP_ROOT_DIR` передаёт дочернему автономному серверу абсолютный корень исходников; явно заданный путь сохраняется. После штатного завершения и ошибки запуска переменная и текущий каталог вызывающей оболочки остаются прежними. Dev-ветка, `build:prod → start:prod`, лаунчер и упаковка не менялись в R1. Уточнения для запуска без скрипта внесены в `README.md` и `docs/WINDOWS_INSTALL.md`.

В `tests/windows-source-start.test.ts` добавлены три сценария для Windows: исходный `.env`, приоритет отдельного корня, возврат среды при ошибке. Они проходят через настоящий PowerShell и production-код загрузки `.env`/SQLite; сборку клиентского пакета в этой узкой проверке заменяет фикстура. На предыдущей версии скрипта получены 2 ожидаемых падения из 3; после исправления 3/3 проходят.

На **отдельной чистой копии для каждой оболочки** (Windows 11 x64, Windows PowerShell 5.1.26100.10248 и PowerShell 7.7.0, Node 22.14.0, npm 10.9.2) выполнены настоящий `setup.ps1`, dev и `-Prod`. Параметр `APP_BACKUPS_DIR` существовал только в синтетическом `.env`: оба режима создали указанную папку, резервная `data/backups` не использовалась. Дополнительно `-Prod` с другим явно заданным корнем выбрал его `.env`, а при намеренно отсутствующем `dist` вернул ошибку без загрязнения среды. На шести успешных запусках `/` и `/api/v1/health` вернули 200, подтверждены идентификатор, SQLite, тип клиента и освобождение порта. `npm ci` отработал офлайн в тестовых копиях, lockfile не изменился. В рабочей копии `npm run lint`, `npm test` (68/68) и `npm run build:prod` завершились кодом 0. Нового тега, ZIP или проверки Edge/трея не было.

---

### 2026-12-31 · Задача А, R2: каталоги Windows с коротким именем (8.3)

У интегратора упали 2 из 3 сценариев `tests/windows-source-start.test.ts`. На синтетическом коротком `TEMP` это воспроизведено с Node 22.14.0 и 26.13.1: PowerShell разворачивал имя папки, а тест сравнивал строки, хотя обе указывали на один каталог. Исправлен тест, а не работающий сервер: проверяется реальный каталог, для явно переданного `APP_ROOT_DIR` сохраняется и его исходное написание. Для нештатного запуска теперь проверяется, что ошибка относится именно к отсутствующему `dist/index.html`. При прежнем скрипте без передачи корня тест по-прежнему ловит ошибку (2/3 красные).

В том же коротком `TEMP` на каждой версии Node: узкий тест **3/3**, в рабочей копии `npm run lint`, `npm test` (**68/68**, 7 файлов), `npm run build:prod` — код 0. На двух отдельных чистых копиях с Node 22.14.0 и npm 10.9.2: setup, dev и standalone production проверены в Windows PowerShell 5.1.26100.10248 и PowerShell 7.7.0. И для dev, и для production `/` и `/api/v1/health` вернули HTTP 200; проверены SQLite, проектный и переопределённый корень, ожидаемый отказ при отсутствии клиента и освобождение портов. Только синтетика. Лаунчер, ZIP, браузерный E2E и внешние сервисы в R2 не испытывались; нового коммита, тега и публикации нет.

---

### 2026-12-31 · Задача В: сквозной тест сметы в реальном Chromium

Ветка `feat/windows-acceptance-2026-12-20`, HEAD до незакоммиченных изменений `8229f22c8d07f3ff958fac8bfec9ed458de3e86c`. Команда `npm run test:e2e` заново собирает production и запускает зарегистрированный тест Playwright. У каждого теста свой каталог SQLite/настроек и порт, выделенный ОС; тест не использует существующий сервер, проектный `.env` или ключи ИИ. В Windows CI добавлена отдельная проверка с Chromium и отчётом, обязательная до упаковки. В `README.md` указаны команды.

Первый запуск обнаружил реальный дефект: в режиме «Без НДС» форма объекта передавала `vatRatePct: null`, а сервер возвращал HTTP 422. Импорт передавал то же некорректное значение в свой API. У обеих форм и типов клиента исправлено представление отсутствующей ставки: поле не отправляется. Контракты сервера, база и расчётное ядро не менялись.

**Проверено локально:** на Windows x64, Node 22.14.0, Playwright 1.66.1, Chromium 161.0.8219.4 все четыре команды прошли: `npm run lint`, `npm test` (68/68 в 7 файлах), `npm run build:prod`, `npm run test:e2e` (1/1, 6 именованных шагов, без повторов и пропусков). Через UI импортирован синтетический XLSX с ручным выбором колонки, подтверждена версия, заданы норма и бригада. При выручке 30 000 ₽ проверены 1/2/3 бригады: 08/03/02 февраля 2027 г., прибыль 16 560 / 17 085 / 17 190 ₽. Утверждён **второй** полностью рассчитанный сценарий; после штатной остановки процесса, старта другого процесса и открытия в чистом контексте сверены ID, даты, суммы и полный сохранённый снимок. Оба отрицательных контроля дали код 1: ноль обнаруженных тестов и неверная ожидаемая прибыль. Файл теста после мутации восстановлен, подтверждено совпадение SHA-256. Ключ ИИ отсутствовал; приложение могло загружать только внешние шрифты. Проверка не имитирует полностью отключённый интернет.

**Граница результата:** это приёмка браузерного пути задачи В, не Windows Portable ZIP/EXE, Edge/трей, выгрузки U04 или живой ИИ. Новая CI-джоба локально разобрана как YAML, на GitHub не запускалась. Следующий шаг — независимая проверка и, после разрешённой интеграции, первый запуск джобы на финальном SHA.

### 2026-12-31 · Задача В, R1: повторяемый запуск без отдельного кэша исполнителя

В обычной Windows-сессии воспроизведено падение `npm run test:e2e`: требовалась ревизия Chromium 1260, а в пользовательском кэше была только 1255. Теперь раннер предпочитает установленную ревизию Chromium из lockfile, а при её отсутствии на Windows запускает установленный Edge с временным профилем. В CI канал Chromium задан явно: ошибка запуска не переключает браузер и не пропускает тест. В отчёте указаны фактический канал и версия. Глобальный кэш браузеров не изменялся.

На системном Node 26.13.1 (Windows 11 x64) четыре команды прошли: типы и ESLint, 68/68 Vitest, production-сборка и 1/1 E2E на Edge 159.0.4402.78 без настройки браузера. Тот же тест на закреплённом Chromium 161.0.8219.4 также прошёл 1/1. Три отрицательных контроля дали код 1: ноль обнаруженных тестов, ожидаемая прибыль на 1 копейку выше фактической и явно запрошенный, но отсутствующий Chromium при наличии Edge. После возврата ожидания исходник побайтово совпал. Тест действительно перезапустил процесс на том же порту и проверил неизменившиеся идентификаторы, сроки и суммы в отдельной SQLite. Отчёты относятся к HEAD `8229f22c8d07f3ff958fac8bfec9ed458de3e86c` **с незакоммиченными изменениями**. Запуск GitHub Actions и приёмка portable ZIP не выполнялись.

### 2026-12-31 · Задача Г: предпросмотр, подтверждение записи и выгрузка (U02/U04)

Правки сценария отделены от подтверждённого сервером снимка. С первого ввода, в том числе в течение debounce, показывается «Пересчитывается…». При отказе записи виден несохранённый ввод и доступен повтор; подтверждение «Изменения сохранены» относится только к снимку принятого ответа. При смене объекта/сценария поздний ответ не заменяет выбранные значения. Повторный запуск читает SQLite. Сервер отслеживает порядковые номера PUT в пределах экземпляра редактора и сценария, не блокируя новую сессию.

Выгрузка требует показанную ревизию сценария: несовпадение до или во время формирования файла даёт 409 без регистрации артефакта. Базовый план выгружается независимо от состояния текущего сценария. Публичный номер редакции файла не обрезается, черновики маркируются. В рабочем XLSX видны вехи; в договорной файл не переносятся внутренние ставки и ответственные за вехи. Подробнее — [EXPORT.md](EXPORT.md).

Локальная приёмка на синтетике (Windows x64, Node 26.13.1): `npm run lint`, `npm test` (77/77, 9 файлов), `npm run build:prod`, `npm run test:e2e` (4/4 в Edge 159.0.4402.78). Контрольный полностью рассчитанный план утверждён через API без разрешения предварительного расчёта. Из одного неизменяемого снимка проверены договорной и рабочий XLSX/PDF: 30 операций, 29 групп, веха и разрыв между февралем 2027 и июнем 2028. После правки сценарий завершался 15.06.2028, все базовые файлы сохранили 03.06.2028. XLSX повторно открыты и проверены вместе с содержимым ZIP и свойствами, текст и свойства PDF проверены Poppler, страницы A3/A4 просмотрены после рендеринга. Три новых браузерных теста покрывают задержку/отказ ответа, конфликт снимка, переключение объекта/сценария, сохранность после перезапуска. При первом общем запуске обнаружена и исправлена регрессия в повторном открытии уже выбранного объекта; предыдущий сквозной тест не ослаблялся.

Файлы реализации: `src/App.tsx`, `src/utils/scenarioSaveQueue.ts`, `src/api/mvpClient.ts`, компоненты `EconomicsScenariosTab`, `EstimateTab`, `ExportTab`, `mvpContracts.ts`, `mvpRouter.ts`, `exporters.ts`. Проверки: `tests/scenarioSaveQueue.test.ts`, `tests/mvp.test.ts`, `tests/exportFormats.test.ts`, `tests/e2e/previewExport.spec.ts`. Нет установки или обновления продукта, публикации или прогона GitHub Actions; portable ZIP и сторонние AI-сервисы в этой задаче не проверялись. Следующий шаг — независимая проверка и отдельное решение об интеграции.

### 2026-12-31 · Задача Г, R1: объект выгрузки, зафиксированные работы и печать Excel

1. Вкладки и отложенные действия привязаны к выбранному объекту и поколению интерфейса. После импорта или корректировки расценок не выполняется лишний PATCH выбора сметы: версия уже выбрана транзакцией сервера. При смене объекта прежний ответ не подменяет предпросмотр, не стирает черновик и не скачивает старый файл в новом объекте. При явном открытии архивного объекта он остаётся виден в переключателе с пометкой «архив».
2. После фиксации нет зелёного статуса прежнего сохранения. На «Работах» доступны просмотр, переходы и создание редактируемой копии, но не операции записи. В «Экономике» вариант нельзя применить к зафиксированному сценарию.
3. Реквизиты, номер редакции, дата и статус XLSX занимают отдельные объединённые строки с переносом, рассчитанной высотой и повтором шапки. Исправлено отображение названия производственной вехи. В Microsoft Excel 16.0 build 17932 штатно напечатаны и визуально сверены на A4 два базовых и два черновых XLSX, а также узкий пример с длинным названием и заказчиком. Во всех пяти книгах реквизиты полностью видны.

На Windows 11 x64, Node 26.13.1: `npm run lint`, `npm test` (78/78 в 9 файлах), `npm run build:prod`, `npm run test:e2e -- --workers=2` (8/8 в Edge 159.0.4402.78, без повторов и пропусков). Четыре новых браузерных контроля отдельно падают на предыдущей сборке по своим причинам. Интегральный синтетический комплект: утверждённая редакция `snap_7eef3bb9-2` заканчивается 03.06.2028, веха 01.06.2028; после изменения сценарий `snap_a4a03a7b-6` заканчивается 15.06.2028, без изменения четырёх базовых файлов. Договорной снимок проверен на отсутствие контрольных закрытых значений, включая структуру XLSX и метаданные PDF. Коммитов и публикации не было; это проверка задачи Г, не приёмка portable EXE.

### 2026-12-31 · Задача Г, R2: четыре замечания независимой приёмки

- При клонировании и фиксации запись в старый редактор блокируется с нажатия до получения подтверждённого workspace; только после этого можно править копию. Два теста в Edge задерживают именно реальные ответы GET/POST и проверяют значения в SQLite, отсутствие ошибочного PUT и итоговый активный сценарий.
- Новый снимок содержит редакцию строк нормализованной сметы. После правки той же черновой версии и после перезапуска прежний базовый план выгружает прежние строки. Новый пересчёт включает изменения. Из старого снимка без сохранённых строк нормализованный XLSX не строится (409 с объяснением, без артефакта); остальные виды выгрузки не затрагиваются. Предпросмотр нормализованной сметы и скачанный XLSX проверены в Edge.
- Размер горизонтальной полосы PDF определяется доступной шириной листа и метриками подписей. На двухмесячном примере A4 книжной ориентации край мартовской заливки 561,28 pt при ширине листа 595,28 pt; рабочий график и договорной с суммами/без сумм помещаются на одну страницу. Проверены 12 комбинаций A3/A4, обеих ориентаций и трёх представлений, дополнительно недельная и дневная шкалы.
- Проверка §4 на утверждённой редакции `8352a0d6-8`: четыре основных файла сверены с расчётом. 30 операций, 29 групп, веха 01.06.2028, окончание 03.06.2028. У группы с перерывом заняты только февраль 2027 и июнь 2028. Договорной XLSX содержит один видимый лист без внутренних полей; проверены ZIP/XML, формулы, комментарии, свойства и текст PDF. Договорной и рабочий альбомные PDF A4 — 4 и 6 страниц.

Windows x64, Node 26.13.1, Microsoft Edge 159.0.4402.78: `npm run lint`, `npm test` (81/81 в 10 файлах), `npm run build:prod`, `npm run test:e2e` (11/11 без повторов и пропусков) прошли. Тестовые данные синтетические; portable EXE и реальная смета в эту проверку не входят. Без коммитов и push; далее независимая приёмка незакоммиченных изменений.

### 2026-12-31 · Задача Г, R3: утверждение проверенной редакции и полный дневной ГПР

- Утверждение больше не запускает повторный расчёт: требуются ID сценария и показанного снимка. Устаревший ID даёт 409 без создания базового плана, предпросмотр обновляется для повторной проверки. В Edge: зафиксирована строка А; после переименования в исходной смете в Б в **ячейке** нормализованного XLSX нового утверждённого плана остаётся А. Файлы ранее утверждённых планов не меняются.
- Договорной и рабочий XLSX продолжают все периоды на пронумерованных листах, PDF — на следующих страницах. На снимке `31b85eec-3` проверены 516 календарных колонок, 74 недели, пустые промежутки и работа 01–03.06.2028. На отдельном примере единственная работа попадала точно на последний, 97-й день в обоих XLSX и PDF. Если даты в самом снимке неполны, выгрузка отклоняется до создания файла: отдельно учитываются месячная ось и зависимость рабочей численности от дневных данных.
- После перезапуска из SQLite возобновляется явно открытый неархивный объект и выбранный в нём сценарий, а не первый объект из списка. Это проверено с двумя объектами, копией сценария и новым браузерным контекстом: значение 35467.89 и ID сохранились. Дополнительная запись метаданных использует существующую таблицу, миграций данных нет.
- Windows x64, Node 26.13.1: `npm run lint`, `npm test` (**86/86**, 11 файлов), `npm run build:prod` — код 0. Полный Playwright в установленном Edge 159.0.4402.78, production/SQLite, **15/15**, 0 повторов/пропусков. Проверены четыре файла §4, кириллица, скрытые данные/формулы/комментарии/свойства договорных файлов, сроки и разрывы. На месячном комплекте A4 у PDF четыре и шесть страниц; на A3 по три. На дневном примере в обеих PDF явно видны все три поздние полосы в июне 2028.
- Только синтетика, без установки, внешних сервисов, коммитов и публикации. Это не приёмка portable ZIP/EXE или реального проекта. Далее — независимое ревью и решение об интеграции.

### 2026-12-31 · Задача Г (U02): варианты только для проверенного расчёта

- Экономика скрывает старый подбор с первой правки сценария или условий поиска. Запоздалый ответ не возвращает строки и не заменяет новый результат. Подбор и применение указывают исходный `snapshotId`; при конкурентной записи сервер отклоняет старый вариант без изменения текущего сценария.
- На синтетике при накладных 100 000 → 950 000 ₽ три подходящих варианта (маржа 89%) сменились нулём (4% при цели 20%). Проверены успешная запись, отказ с повтором, смена параметров и применение заново рассчитанного варианта.
- Локально на Windows: lint, 87/87 Vitest, production-сборка и 19/19 браузерных тестов в Edge. Изменения не закоммичены; результат относится к этому исправлению, не к приёмке portable EXE.

### 2026-12-31 · Задача Г (U02), исправление после ревью: изменяемая смета

- Один ID сметы больше не считается подтверждением её содержимого. Подбор и применение сверяют редакцию строк, сохранённую при расчёте снимка; расхождение даёт 409 без записи сценария. После изменения черновика прежние варианты скрываются. Явный пересчёт обновляет снимок, не меняя операции и бригады; следующая попытка подбора использует новый снимок. Прежние базовые планы и выгрузки остаются неизменными.
- Два браузерных воспроизведения до правки вернули 200 вместо ожидаемого 409. После правки проверены изменение в соседней вкладке, исключение/возврат строки в одной вкладке и попытка применить устаревшие две бригады без получения уведомления. После перезапуска производственного сервера из тестовой SQLite читается тот же снимок с одной бригадой. Также проверены исторический снимок без метки, расхождение при неизменной сумме и повтор записи тех же строк.
- Поверх `36a7d086` на Windows x64, Node 26.13.1 и Edge 159.0.4402.78: lint и production-сборка прошли, Vitest 88/88, Playwright 22/22 без пропусков или повторных попыток. Только синтетика, без миграции, установки, коммита и публикации. Следующий шаг — независимое ревью; это не итоговая приёмка portable-сборки.

### 2026-12-31 · Задача Г (U02): редакция сценария между окнами и черновик при сбое связи

- Обычное сохранение сценария без сметы теперь извещает соседнюю вкладку. Возврат фокуса независимо проверяет редакцию, даже если окна не обмениваются сообщениями. Во время проверки выдача не видна и неприменима. Для нового снимка подбор нужен заново; если сервер подтвердил прежний снимок и параметры не менялись, лишнего запроса подбора нет.
- Неудачный фоновый GET не заменяет открытый редактор экраном ошибки. На тесте с привязанной сметой после отказа записи и чтения сумма 950 000 ₽ осталась в поле; «Повторить сохранение» записала её после восстановления связи без перезагрузки. Также проверен отдельный повтор только чтения без записи.
- Windows x64, Edge 159.0.4402.78, Node 26.13.1, рабочее дерево поверх 36a7d086: lint и production-сборка прошли; Vitest 88/88, Playwright 26/26, четыре новых регрессии по три дополнительных прогона 12/12. Проверки на синтетических объектах, отдельных SQLite и портах; серверный контракт и расчётное ядро в этом исправлении не менялись. Без коммитов и push; не приёмка portable-сборки.

### 2026-12-31 · Задача Г (U02): новая редакция во время утверждения базового плана

- Ранее при сохранении B в соседней вкладке запоздалый ответ с A мог снова показать три подтверждённых варианта A. Теперь уведомление сразу скрывает выдачу; ответ на запрос, начатый до этого уведомления, не разблокирует её. Запрос повторяется, в том числе если за время повторного чтения пришла ещё одна редакция. Неизменяемый базовый план сохраняет именно утверждённый снимок A.
- Два штатных E2E проверяют A → B и A → B → C в двух вкладках, задерживая только доставку подлинных ответов. На B себестоимость 960 000 ₽, маржа 4%; на C — 980 000 ₽ и 2%. При цели 20% в обоих случаях 0 подтверждённых вместо 3 на A.
- `src/App.tsx`, `tests/e2e/explorerWorkspaceSync.spec.ts`. Без изменения API, схемы БД и расчёта. Windows x64 / Edge: lint и production-сборка прошли, Vitest 88/88, полный Playwright 28/28. Отдельно: 6/6 повторов новых тестов и 6/6 повторов двух неизменённых проверок из предшествующего независимого ревью (включая реальный HTTP 409 при запоздалом применении). Дальше — независимое ревью рабочего дерева; это не приёмка portable EXE.


## 2026-12-31 · Задача Д: Windows U05, offline и I04

- На Windows 11 x64 / Node 22.14.0: 2 000 строк XLSX → 200 операций; импорт 245,531 мс, полный пересчёт через API с SQLite p95 396,292 мс, отдельно ядро p95 150,796 мс при цели 2 000 мс. [Среда, методика и результаты](./BENCH-2026-12-windows.md).
- Повторное открытие SQLite без ключа и с имитацией отключённой внешней сети, пересчёт сроков/прибыли, договорные XLSX/PDF и ручная работа при отказах AI проверены. Убрана выдача сырых ошибок транспорта. `scripts/bench-windows.ts`, `scripts/smoke-openrouter.ts`, `tests/windowsLoadAi.test.ts`, `tests/openRouterSmoke.test.ts`.
- `npm run lint`, `npm test` (109/109), `npm run build:prod`, `npm run bench:windows` прошли. Живой OpenRouter не использован; только по отдельному разрешению с моделью и лимитом. Следующий шаг — проверка куратором на финальном SHA; это не итоговая приёмка Windows-дистрибутива.

### 2026-12-31 · Задача Д, R1: доступ к локальному объекту при недоступных резервных копиях

- Сервер SQLite и Windows-лаунчер больше не создают и не проверяют папку копий при открытии локального объекта. Подтверждённая миграция и восстановление по-прежнему прерываются, если защитная копия не записана. Отказ не изменил существующий проект и исходный JSON; после возврата доступа миграция завершилась штатно.
- Два варианта внешнего APP_BACKUPS_DIR: 15/15 + 15/15, без создания внешних каталогов. Без ключа и внешней сети при недоступной папке копий выпущены оба договорных файла. Vitest 112/112, xUnit лаунчера 21/21, lint и production-сборка прошли.
- На Windows 11 x64 / Node 22.14.0: импорт 2 000 строк — 241,433 мс; 200 операций через API/SQLite: медиана 330,226 мс, p95 378,127 мс при цели 2 000 мс. [Отчёт, границы проверки, JSON и SHA](./BENCH-2026-12-windows.md). Следующий шаг — независимое ревью; реальный OpenRouter и portable EXE не запускались.

### 2026-12-31 · Задача Е: финальный протокол Windows-кандидата

- Код-кандидат `3bacc0b472d1365753e7c95497c5916a6f407ff2`, ветка `feat/windows-acceptance-2026-12-20`. История спринта: `1a611a4` (база) → `a9ddb5a` (А, инструкции/запуск) → `8229f22` (Б, лаунчер) → `17a5ed1` (В, браузерный путь) → `36a7d08` + `9f537bd` (Г, редакция снимка и экспорт) → `5fc83cd` (Д, нагрузка/офлайн/AI) → `3bacc0b` (исправление таймаута Vitest `onTaskUpdate`: асинхронный `execFile` вместо `spawnSync` в `tests/windows-source-start.test.ts`). Ветка кандидата запушена; `main` остаётся на базе, теги и релизы не менялись.
- [Протокол приёмки](./PROTOCOL-2026-12-31-windows-acceptance.md) разделяет CI, фактический запуск скачанного ZIP, автоматические расчёты и экспорт, независимые замеры и два ранее согласованных внешних вызова. В [отчёте Д](./BENCH-2026-12-windows.md) уточнена привязка замеров к коммиту без изменения их первичных данных.
- В задаче Е менялись только документация и гигиена репозитория (`.gitignore`, удаление служебного файла `.commandcode/taste/taste.md`); код, тесты, workflow и конфигурация сборки не менялись. Возможный последующий коммит документации не будет новым проверенным бинарным артефактом.
- Контроль задачи Е на SAY-Book, Node 22.14.0: `npm run lint` — 0, `npm test` — 112/112 в 14 файлах, `npm run build:prod` — 0. В протоколе отдельно указан диагностический запуск с нестандартным каталогом копий.
- Статус: **готов к приёмке; решение пользователя не получено**. Следующий шаг за пользователем: принять, принять с перечисленными ограничениями или не принять и назвать нужные повторные проверки.

### 2027-01-01 · Решение пользователя по Windows MVP

- После итогового отчёта пользователь выбрал «MVP принят». Границы проверки сохраняются: см. §6 [протокола приёмки](./PROTOCOL-2026-12-31-windows-acceptance.md). Решение относится к Windows-кандидату `3bacc0b`; слияния в `main`, тега и релиза не было.
