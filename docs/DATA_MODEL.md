# Доменная модель и версии

Это концептуальная схема, не финальный DDL. Нормализовать разумно, не превращать MVP в ERP. ID — стабильный, created_at/updated_at для изменяемых записей, source/provenance для числовых норм. Все даты календарные, часы/смены явные. Единицы нормализуются с сохранением оригинала.

| Сущность | Ключевые поля и связи |
|---|---|
| Project | id, name, currency, timezone/calendar, planned_start, contractual_finish, tax_basis, default_supply_mode, archive flag |
| SourceFile | id, project_id, original_name, content_hash, private storage path, import timestamp; неизменяемая копия |
| ImportProfile | шаблон заголовков, листы/диапазоны, mapping колонок, распознавание итогов, версии |
| EstimateVersion | id, project_id, parent_id, source_file_id, number, status draft/confirmed, basis, comment, import profile snapshot, totals, created_at |
| EstimateLine | version_id, stable logical_line_key, source sheet/row, original code/description/unit, normalized unit, section/front, row_type, quantity, contract labor/material unit prices and totals, combined total if applicable, supply_mode, tax basis, confidence/warnings |
| WorkType | code, section, label, base unit, aliases, trade, description, active |
| Norm | work_type_id, method/conditions, crew_size, quantity_per_shift OR person_hours_per_unit, shift_hours, source, status, effective_from/to, notes |
| ResourceType / Crew | id, trade, name, headcount, payment_mode, availability calendar, max units, applicable work types, productivity overrides |
| Rate | resource/work_type_id, rate type salary/month or piece/unit or other, amount, unit, included charges, validity, source, status |
| DependencyTemplate | predecessor/successor work type, relation, lag/lag_calendar, context, status |
| WorkFront | project_id, code/name, release_date, capacity, optional zone/section/floor, notes |
| Operation | scenario input revision, work_type, front, volume/unit, norm snapshot, cost mapping, method, constraints, label |
| LineAllocation | operation_id, estimate_line_id, quantity share, contract value share, role (work/material/linked), explicit conversion, source mapping decision |
| Dependency | predecessor/successor operation or milestone, relation FS in MVP, lag, calendar, status/source |
| Milestone | release/arrival/acceptance date, kind, responsible party optional; no work/crew |
| Scenario | project_id, estimate_version_id, parent scenario optional, name, mode, editable draft or frozen input revision |
| ScenarioInputRevision | immutable version of operations, allocation mappings, catalog/rate snapshots, resources, assignments, calendar, overhead, reserve, target margin, constraints; hash/version |
| ResourceAssignment / Candidate | operation, resource pool, crew type, number of crews, payment mode, allocated scope, calendar; avoid overlapping allocation of same pool |
| CalculationSnapshot | input_revision_id, engine_version, created_at, input_hash, status complete/preliminary/infeasible, warnings, results, total breakdown |
| ScheduledOperation / DailyLoad | snapshot_id, operation_id, start/end, work dates, crew assignments, productive/paid hours, scheduled volume; daily load by trade and resource |
| Baseline | project_id, snapshot_id, approved_at, title/version; reference immutable snapshot |
| ExportArtifact | snapshot_id, mode, format, settings, file hash/path, created_at |

## Rules

1. Version confirmed → immutable. Any reimport/change to prices/quantities creates new EstimateVersion from parent. Draft may be edited with revision guard. `SourceFile` never overwritten. Reimport tries exact stable ID (code + context), then proposes fuzzy mapping; ambiguous matches require review; row number alone not a stable key. Report inserted/deleted/changed rows. Existing scenarios retain original estimate_version_id; recalc on new version creates a new scenario/input revision; no silent updates.
2. A smeta line can allocate across multiple fronts, and one operation can reference many lines. For each eligible source line verify allocation quantity/value conservation; no duplication. Material-only rows linked to operations for money/supply, not labor effort. If one smeta line combines work/material and split unknown, mark combined revenue and prohibit fictional split; ask for actual purchase costs. Rows of subtotals/excluded lines retained for audit with reason, not included in calculation.
3. An operation = homogeneous unit, work method, trade, normative basis, constraints/front. Display group can contain heterogeneous operations; volume roll-up only for comparable units and measurement semantics. No aggregation of 100 m of cable + 100 m conduit into 200 m cable. If unit conversion (100 m → m), record explicit factor. If physical measurements incompatible, omit aggregate volume or show separate totals. Grouping and underlying normative calculations independent.
4. Store current catalog plus history. Copy exact norm, rates, crew composition, tax treatment, and source flags into ScenarioInputRevision; future updates to catalog do not change frozen calculations. Scope local modifications: scenario-only vs save to catalog (explicit user action).
5. Keep `null` for unknown, explicit 0 for confirmed zero. Statuses: confirmed, estimated_from_analog, ai_suggested, missing; users can override with note. A valid calendar may be computed with preliminary norms but contract export must warn and require confirmation. Mark invalid/infeasible separately.
6. Schedule stores dates and actual workday allocations rather than deriving resource counts from visual bars. Graph daily counts aggregate each assigned crew/person once per day; part-time allocation semantics separate headcount and FTE. Do not mix durations in calendar days with productive shifts. Record workday calendar/holiday exceptions and effective date.
7. Canonical decimal representations: quantity precision per unit, unit rate sufficient decimal scale, money round to kopecks per agreed rule. Use Decimal throughout calculation and deterministic rounding documented in CALCULATIONS. Do not serialize Decimal as binary float.
8. Archive object rather than hard-delete by default. Local uploads/exports outside Git; optional future anonymized fixtures generated from real source only by explicit user consent.
