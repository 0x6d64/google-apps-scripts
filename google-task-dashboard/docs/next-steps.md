# Next implementation items

## How to work with this document
When editing this doc, use the following guidelines:

**How to plan or refine items:**
- ingest the section "feature requests"
- for each item: create a new numbered section in "Done and planned items"
  using the template below
- mark the item with the status `📋 **planned**`
- remove the item from "feature requests"

**How to document an implemented item:**
- find the appropriate section in "Done and planned items"
- document the changes done in the section "Changes", be very brief
- check if the section "Files" needs to be updated, update if needed
- change the status from "planned" to "DONE".

**Template for a new section:**

```markdown
### 1. [summary of the feature]

[status icon] **[status]**

**Implementation:** [add implementation details]

**Changes:**
- [list changes here once implemented]

**Files:** [files that are planned to be changed or were changed]

**Effort:** [effort as tshirt size: S, M, L, XL]
```

## Done and planned items
### 1. Display task addition and completion counts alongside backlog ETA

✅ **DONE**

**Implementation:** Backlog ETA card displays raw completion + addition numbers when completion_rate
> addition_rate and open > 0. Counts update on range change, using actual elapsed time between
snapshots.

**Changes:**
- Added `backlogCountsNote` display element in Index.html
- Added `getWindowRows()` helper to filter snapshots to time window
- Added `calculateTasksAdded()` function using formula: `(open_end - open_start + completed)`
- Refactored `calculateAdditionRate()` to reuse helpers
- Updated `updateBacklogEstimate()` to calculate and display counts conditionally

**Files:** Index.html, JavaScript.html

**Effort:** S ✓

### 2. Auto-refresh dashboard after any destructive sheet action

✅ **DONE**

**Implementation:** Every action modifying the Google Sheet (ingest, downsample, prune)
automatically fetches latest data from Sheet without user clicking "Fetch Data From Sheet".

**Changes:**
- Added `refreshDashboardData()` helper that calls `getDashboardData()` (Sheet only, never Tasks
  API)
- Updated `handlePruneOldData()` to call `refreshDashboardData()` after success
- Updated `handleDownsampleLastYear()` to call `refreshDashboardData()` after success
- Sync already had refresh logic. The delete-old action was later replaced by auto-delete (item 18)

**Files:** JavaScript.html

**Effort:** S ✓

### 3. Weight task metrics by priority prefix in task title

✅ **DONE**

**Implementation:** Parse task `title` (the main summary line; not `notes`) for `!` prefix at the
beginning only. No prefix = weight 1, `!` = weight 2, `!!` = weight 3, `!!!` = weight 4, `!!!!` =
weight 5. Apply weights to stored snapshot values at ingestion time: `open`, `completed`, `overdue`,
`overdue_severity`. Derived metrics (addition rate, completion rate, velocity) are computed
client-side from snapshot deltas and naturally reflect weights once weighted snapshots are present.
Historical snapshots store unweighted aggregates — visible metric jump at first weighted ingestion
expected and accepted.

**Changes:**
- Added `getTaskWeight(title)` function in Code.js to extract prefix weight
- Modified metric accumulation (now `accumulateTask()` in Code.js) to apply weights: `totalOpen +=
  weight`, `totalCompleted += weight`, `totalOverdue += weight`, `totalOverdueSeverity += weight *
  sqrt(daysOverdue)`
- Added a frontend copy of `getTaskWeight(title)`; removed again in item 15

**Files:** Code.js

**Effort:** M ✓

### 4. Persist dashboard UI preferences to localStorage

📋 **Planned**

**Implementation:** Save user preferences to browser localStorage to restore state across sessions:
range filter (1D/3D/7D/14D/30D/All), series visibility toggles
(Open/Overdue/Completed/Severity/Trend), auto-fetch interval, auto-trigger enabled state. Load and
apply saved values on page init. No performance gain — UX convenience only.

**Changes:**
- [pending implementation]

**Files:** JavaScript.html

**Effort:** S

### 5. Adaptive historical snapshot downsampling

✅ **DONE**

**Implementation:** Replaced the uniform hourly downsampling with the
age-based policy below. `downsampleLastYearToHourly()` now buckets the
last 365 days latest-wins (bucket keys namespaced by width so different
bucket sizes cannot collide); `pruneDataOlderThan1Year()` (>1 year,
1/day) is unchanged. Frontend confirm dialog, button title, and
notifications updated to describe the policy.

**Changes:**

* Added constants: `RECENT_MAX_AGE_DAYS = 3`,
  `RECENT_INTERVAL_MINUTES = 30`, `NEAR_TERM_MAX_AGE_DAYS = 7`,
  `NEAR_TERM_INTERVAL_MINUTES = 60`, `HISTORICAL_MAX_AGE_DAYS = 365`,
  `HISTORICAL_INTERVAL_HOURS = 3`
* `compressSheetData('hourly')` applies the three-tier bucketing;
  `compressSheetData('daily')` untouched
* Updated `downsampleLastYearToHourly()` JSDoc, danger-zone button
  title, confirm dialog, status, and notification texts

**Files:** Code.js, Index.html, JavaScript.html

**Effort:** M ✓

### 6. Rework overdue calculation

✅ **DONE**

**Implementation:** Replaced timestamp-based overdue calculation with
calendar-date-based overdue handling. Tasks are overdue starting at
OVERDUE_HOUR (configurable constant, default 21:00) on their due calendar
date, using the account's timezone from Apps Script project settings.
Applied consistently to aggregate overdue count and severity.

**Changes:**

- Define effective overdue deadline as OVERDUE_HOUR:00 on task's due date (YYYY-MM-DD).
- Read timezone from `Session.getScriptTimeZone()` with fallback to `DEFAULT_TIMEZONE`.
- `OVERDUE_HOUR` is a module-level constant (currently 21).
- Helper function `getOverdueDeadline(dueDateStr, timezone, overdueHour)`
  calculates UTC deadline by iterating UTC hours 0–23 and finding which maps
  to OVERDUE_HOUR in target timezone.
- Tasks due today are not overdue before 21:00; overdue at/after 21:00.
- Tasks due on earlier calendar dates are overdue.
- Tasks without due date excluded from overdue count.
- Severity recalculates per snapshot: `weight * sqrt(daysOverdue)` from
  deadline to snapshot time, drifting forward as snapshots age.
- No property storage; timezone auto-detected from account.

**Test cases (behaviour to preserve):**
- Today before 21:00 → not overdue
- Today at/after 21:00 → overdue (severity ≥ 0)
- Yesterday → overdue with severity ≥ 1
- Earlier dates → overdue with increasing severity
- No due date → excluded

**Files:** Code.js

**Effort:** M

### 7. Add top overdue tasks

✅ **DONE**

**Implementation:** During the existing Tasks API ingestion, identify the
20 currently open tasks with the highest individual severity. Use the overdue
calculation defined in item 6. Calculate individual overdue severity using the
same `sqrt(days_overdue)` formula as the aggregate metric. Store the Top 20 in
a dedicated sheet in the same Google Sheets file, replacing the previous
cache-based approach. The sheet is human-readable and exposes the current
overdue task ranking. The dashboard reads the Top 20 from the sheet as part
of the dashboard data request and displays only the Top 5.

**Changes:**

- Maintain the 20 most overdue tasks during ingestion.
- Include task ID, task list ID, task list name, title, due date, overdue
  duration, and individual severity.
- Store the Top 20 in a dedicated sheet in the same Google Sheets file.
- Replace the previous `CacheService` storage (if it exists) with sheet storage.
- Read the Top 20 from the sheet as part of the dashboard data request.
- Display only the Top 5 overdue tasks on the dashboard as defined by the
  requirements.
- Expose the full Top 20 in the sheet for human readers.
- Hide the Top 5 section when the sheet contains no overdue tasks.
- Keep Top 20 overdue calculations consistent with the aggregate overdue
  metrics.

**Files:** requirements.md, Code.js, JavaScript.html

**Effort:** M ✓

### 8. Copyable 7-day day-summary text field

📋 **Planned**

**Implementation:** Text field at bottom of dashboard, copy button included. Lines formatted
`YYYY-MM-DD: open/overdue/completed/overdue_severity` with a `Delta:` sub-line vs prior day. Current
day shown as "today so far". Data computed during ingestion loop, not client-side. If persistence
beyond existing snapshots is needed, add a dedicated sheet storing 14 days; UI shows most recent 7.
Retention (14) and displayed count (7) are configurable constants.

**Changes:**
- [pending implementation]

**Files:** requirements.md, Code.js, Index.html, JavaScript.html

**Effort:** M

### 9. ETA/velocity status coloring (green/yellow/red)

✅ **DONE**

**Implementation:** Threshold-based status on Backlog ETA card: ETA ≤14d good/green, >14d and ≤30d
caution/yellow, >30d warning/red. Same thresholds drive velocity coloring: velocity implying ETA
≤14d is green, implying caution range is yellow, otherwise red. Thresholds as named constants,
reused for both ETA and velocity.

**Changes:**
- Added `ETA_THRESHOLD_GOOD = 14`, `ETA_THRESHOLD_CAUTION = 30` constants in JavaScript.html.
- Updated `updateBacklogEstimate()` to calculate status class: `status-good` (≤14), `status-caution`
  (≤30), `status-warning` (>30).
- Applied status class to backlog ETA card and value element; cascading color via CSS.
- Updated the 24h, 3d and 7d velocity displays to calculate implied ETA from velocity and apply the
  same status coloring.
- Added CSS classes `.status-good` (green), `.status-caution` (yellow), `.status-warning` (red) with
  foreground color override.

**Files:** Index.html, JavaScript.html, Styles.html

**Effort:** S ✓

### 10. Replace timestamp debounce with LockService mutex

✅ **DONE**

**Implementation:** Replaced the fake timestamp-based `acquireSyncLock()` cooldown with a real
`LockService.getScriptLock()` mutual exclusion lock. Uses `tryLock(timeoutMs)` with explicit timeout
checks and structured error returns (no exceptions), matching existing `{success, error}` response
shape. Split `ingestTaskMetrics()` into an unlocked internal version to avoid reentrancy risk when a
delete function called it after deleting. Applied locking to all mutation entry points:
`ingestTaskMetrics()`, a delete function (removed in item 18), `compressSheetData()`
(prune/downsample). Two timeout tiers: 5s for interactive operations (user-clicked), 10s for
automated triggers (auto-sync cron).

**Changes:**
- Created `withScriptLock(timeoutMs, callback)` helper: acquires lock via `tryLock()`, executes
  callback in try/finally, calls `SpreadsheetApp.flush()` before release, returns structured
  response on timeout.
- Split `ingestTaskMetrics()` into:
  - `ingestTaskMetricsInternal()` — unlocked core logic, assumes caller holds the lock
  - `ingestTaskMetrics()` — thin public wrapper calling `withScriptLock(TIMEOUT_TRIGGER_MS,
    ingestTaskMetricsInternal)`
- Wrapped `syncNow()` and `compressSheetData()` bodies with `withScriptLock()` (the delete function
  was wrapped too until item 18 removed it)
- Defined constants: `TIMEOUT_INTERACTIVE_MS = 5000`, `TIMEOUT_TRIGGER_MS = 10000`
- Auto-trigger: on lock timeout, skips without logging (retries next cycle in 3 hours)
- Removed old debounce code: `acquireSyncLock()`, `releaseSyncLock()`, `LAST_SYNC_PROP_KEY`,
  `SYNC_LOCK_COOLDOWN_MS`

**Files:** Code.js

**Effort:** M ✓

### 11. Explicit top-overdue storage vs display separation

✅ **DONE**

**Implementation:** Clarified the distinction between how many overdue tasks are retained in the
sheet (20, for human inspection and extensibility) versus how many are displayed on the dashboard
(5, for UI real estate). Two independent constants with clear semantics prevent future confusion
between storage capacity and display limits.

**Changes:**
- Replaced ambiguous `const TOP_OVERDUE_ITEMS = 5` with:
  - `const TOP_OVERDUE_STORAGE_ITEMS = 20` — rows retained in Top Overdue sheet
  - `const TOP_OVERDUE_DISPLAY_ITEMS = 5` — tasks shown on dashboard
- Updated the ingest (now `persistSnapshot()`) to slice to `TOP_OVERDUE_STORAGE_ITEMS`
- Renamed `getTopOverdueTasksTopX()` → `getTopOverdueTasksForDisplay()` for clarity
- Updated `getTopOverdueTasksForDisplay()` to limit display reads to `TOP_OVERDUE_DISPLAY_ITEMS`
- Updated JSDoc comments to reflect storage vs display responsibilities
- Call site in `getDashboardData()` updated to use renamed function

**Files:** Code.js

**Effort:** S ✓

### 12. Optimize getDashboardData for historic data

✅ **DONE**

**Implementation:** Reduced per-row processing overhead in `getDashboardData()` by fixing column
range, eliminating redundant number conversions, and caching the trigger check. This keeps dashboard
load times flat as the sheet grows toward 500+ historic snapshots.

**Changes:**
- Read at least the 7 metrics columns: `getRange(1, 1, lastRow, Math.max(7, lastCol))`
- Not done: severity is still parsed with `Number(Number(row[4]).toFixed(2))`, and the trigger check
  is still called inline in the return object
- The auto-init path takes the lock since item 19

**Files:** Code.js

**Effort:** S ✓

### 13. Track subtasks separately from parent tasks

✅ **DONE**

**Decision:** Subtasks are counted through the existing pipeline (open/completed/overdue/severity)
exactly like top-level tasks, same weighting rules. In parallel, subtasks are tagged with their
`parent` task ID so they can be queried/reported separately later. Existing KPI cards, velocity,
ETA, and landscape weather stay parent-and-subtask-combined — no separate top-level totals for now
(kept out of scope to limit surface area; can be split later if the combined number turns out to be
misleading).

**Rationale:** Google Tasks API returns a `parent` field (task ID string, omitted for top-level
tasks) on every task from `Tasks.Tasks.list()` — no extra API call or `fields` param needed, it's
already in the default task resource. One level of nesting only, enforced by the API itself.

**Implementation:**

- `Code.js` — `SHEET_HEADERS`: add `subtasks_open`, `subtasks_completed` columns (append-only,
  historical rows blank/0 for these two new columns).
- `Code.js` — `TOP_OVERDUE_HEADERS`: add `parent` column (task ID or empty string for top-level) for
  future extensibility; subtasks normally have no due date, so they rarely appear in Top Overdue
  (not enforced).
- `Code.js` — `ingestTaskMetricsInternal()`:
  - Detect `task.parent` (truthy = subtask).
  - Accumulate `totalSubtasksOpen` / `totalSubtasksCompleted` in addition to existing `totalOpen` /
    `totalCompleted` (subtasks currently also count toward `totalOpen`/`totalCompleted` — the new
    counters are additive bookkeeping, not a re-route).
  - Existing `totalOverdue` / `totalOverdueSeverity` accumulation unchanged — subtasks without due
    dates skip overdue logic entirely.
  - Include `parent: task.parent || ''` when pushing to `overdueTasksList` (only top-level tasks
    reach here since subtasks have no due date).
  - Update `snapshot` object and the `sheet.appendRow([...])` call to include the two new numeric
    fields.
  - Update `updateTopOverdueSheet()` row mapping and column count from 7 to 8 for `parent`.
- `Code.js` — `getDashboardData()`: change `getRange(1, 1, lastRow, Math.max(5, lastCol))` to a
  7-column minimum, parse/validate the two new numeric columns same pattern as `open`/`completed`.
- `Code.js` — `getTopOverdueTasksForDisplay()`: extend range read from 7 to 8 columns, include
  `parent` in returned task objects (passthrough only, no display logic).
- `JavaScript.html` — No changes. Subtask counters remain backend-only bookkeeping.
- `Index.html` — No changes.

**Files:** Code.js

**Effort:** S

### 14. Fix "Sync failed: not possible to delete all non-frozen rows"

✅ **DONE**

**Implementation:** `updateTopOverdueSheet()` used `deleteRows(2, lastRow - 1)` on every sync.
`deleteRows()` permanently shrinks the sheet grid, so after enough syncs the sheet held only
header + data rows; the next deletion tried to remove every non-frozen row and Sheets rejected
it. Replaced deletion with `clearContent()` so the grid keeps its size. Added a grid-growth guard
in case the sheet was already shrunk by earlier runs.

**Changes:**
- Replaced `sheet.deleteRows(2, lastRow - 1)` with
  `sheet.getRange(2, 1, lastRow - 1, columnCount).clearContent()`
- Added `insertRowsAfter()` guard when the grid is smaller than header + new rows
- Replaced hard-coded column count `8` with `TOP_OVERDUE_HEADERS.length`

**Files:** Code.js

**Effort:** S ✓

### 15. Redraw landscape background and clean up frontend

✅ **DONE**

**Implementation:** Moved the landscape into its own include, replaced the
day/night washes with blended palettes, redrew cabin and clouds, and fixed
frontend bugs found in review.

**Changes:**
- New `Landscape.html` with one `update(rows, range)` entry point
- Linear-time cloud metrics, single animation frame chain
- Cabin and fire in the left margin; range metric drives sun and sky
- Fixed ETA font and unit, trigger toggle revert, refresh error banner
- Removed the unused frontend `getTaskWeight()` added in item 3
- Header buttons wrap; per-task "Open Google Tasks" requirement dropped
- Local preview harness in `preview/`

**Files:** Landscape.html, JavaScript.html, Index.html, Styles.html

**Effort:** L ✓

### 16. Fix inverted task addition formula

✅ **DONE**

**Implementation:** The backlog ETA computed tasks added with swapped
operands, under-counting a growing backlog.

**Changes:**
- `tasks_added = open_end - open_start + completed`

**Files:** JavaScript.html

**Effort:** S ✓

### 17. Range weather baseline longer than the range

✅ **DONE**

**Implementation:** The range metric compared with a fixed 14 days, so 14D
was always neutral and 30D/All read backwards.

**Changes:**
- Baseline is `max(14 days, 2 × range)`, limited by available history
- Preview sample data covers 75 days

**Files:** Landscape.html, preview/mock.html

**Effort:** S ✓

### 18. Delete old completed tasks automatically

✅ **DONE**

**Implementation:** Ingestion deletes completed tasks older than 8 weeks when
switched on. A `Counters` sheet keeps the deleted totals, which are added to
`completed` so completion statistics are unaffected.

**Changes:**
- Switch (off by default), 50 deletions per run, subtask-safe selection
- `dryRunAutoDelete()` for checking from the script editor
- Removed the manual delete button and `deleteOldCompletedTasks()`
- Chart and Completed card show completions within the selected range

**Files:** Code.js, JavaScript.html, Index.html, preview/mock.html

**Effort:** M ✓

### 19. Audit fixes (data safety, stability, phones, accessibility, docs)

✅ **DONE**

**Implementation:** Six reviews (auto-delete, tests, security, accessibility, performance, docs)
produced an action plan. Everything except the KPI cards on phones, which stay hidden by decision,
and the owner check, which is deferred until access is widened, was done test-first.

**Changes:**
- Auto-delete: follow page tokens through empty pages, scan again before deleting, count removes
  that
  threw, counters found by key
- Internal functions end in `_` (12 public functions, checked by a test); switches reject
  non-booleans; a configured spreadsheet that fails to open is never replaced
- Prune and downsample use one read, one write and one delete; Top Overdue text stored as text;
  trigger setup and first-load fill take the lock
- Chart leak fixed; the spreadsheet is opened once per run; Tasks page size 100; fire loop at 12 fps
- Phone chart layout, contrast, focus rings, reduced motion, screen reader announcements and dialogs
- `tests/` (node:test, no dependencies) and a GitHub Actions workflow

**Files:** Code.js, JavaScript.html, Index.html, Styles.html, Landscape.html, preview/build.py,
tests/, package.json, .github/workflows/tests.yml

**Effort:** L ✓

### 20. Review follow-ups

✅ **DONE**

**Implementation:** Fixes and improvements from a code review.

**Changes:**
- Assigned tasks are counted, never deleted
- Range totals start at the snapshot before the range; velocity and ETA need 12 hours of data
- Banner when the last snapshot is old although auto-sync is on
- Top Overdue is replaced in one write; a missing `Metrics` tab stops the run
- Smaller fixes (due date, severity tooltip, clouds, unreadable timestamps) and cleanup

**Files:** Code.js, JavaScript.html, Index.html, Styles.html, Landscape.html, tests/

**Effort:** M ✓

## Feature requests

_None._
