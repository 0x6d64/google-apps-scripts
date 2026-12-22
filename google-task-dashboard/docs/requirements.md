# Google Tasks Dashboard

Living document. No version number — edit in place.

## Purpose

Track Google Tasks health over time. Apps Script ingests tasks periodically,
stores aggregate metrics in a Google Sheet, HTML dashboard plots trends.
Personal use, single user, all task lists aggregated (no per-list breakdown).

## Components

- **Apps Script**: reads task lists (including tasks assigned from Docs and Chat), aggregates
  metrics, appends snapshot row
  to Sheet. Serves dashboard via `doGet()`. Time-driven trigger every 3h.
- **Google Sheet**: storage, no logic. `Metrics` rows are appended (maintenance
  may delete old ones); `Top Overdue` and `Counters` are overwritten in place.
- **HTML dashboard**: reads Sheet data, renders interactive time-series chart.
  `Index.html`, `Styles.html`, `JavaScript.html` (data, KPIs, chart) and
  `Landscape.html` (background landscape).
- **Backend files**: `Code.js` (all logic), `Version.js` (build stamp written by
  `deploy.sh`), `appsscript.json` (scopes, web app access).

## Auth

Personal use only. Apps Script has Tasks scope. The web app must stay set to
`access: MYSELF` (`appsscript.json`); that setting is the whole security
model. No server function checks who is calling, and the spreadsheet ID and
the auto-sync and auto-delete switches are script properties shared by every
user. If access is ever widened, add an owner check to every function the
page calls first. The deployment URL being hard to guess is not protection.

Only functions the page, the trigger or the editor need are public:
`doGet`, `include`, `getDashboardData`, `syncNow`, `ingestTaskMetrics`,
`setTriggerEnabled`, `setAutoDeleteEnabled`, `pruneDataOlderThan1Year`,
`downsampleLastYearToHourly`, `getScriptProjectId`, `getBuildInfo`,
`dryRunAutoDelete`. Every other function ends in `_`, because the page can
call any function without that suffix. A test checks this list.

## Requirements

### Metrics (per snapshot)

- `timestamp`, `open`, `completed`, `overdue`, `overdue_severity`,
  `subtasks_open`, `subtasks_completed`
- `open`, `completed`, `overdue` and the subtask counts are sums of task weights
  (1 + number of leading `!`, at most 5), not plain counts
- `open`: incomplete tasks, excluding due-date >6mo in future (undated tasks
  always included)
- `overdue`: open tasks with a due date whose effective overdue deadline has
  passed. Because the Tasks API does not expose the time-of-day component, the
  effective deadline is 21:00 on the due calendar date, using the Apps Script
  project timezone (`Europe/Bucharest` in `appsscript.json`).
- The deadline lookup works for time zones from UTC-2 eastwards (21:00 local must fall on the
  due date in UTC), which includes `Europe/Bucharest`; zones further west are not supported.
- Tasks due today are not overdue before 21:00; tasks due on an earlier
  calendar date are overdue throughout the current day. Tasks without a due
  date are never overdue.
- `overdue_severity`: `Σ weight × sqrt(days_overdue)` across overdue open tasks, with
  `days_overdue` calculated from the effective 21:00 deadline and fractional
  days retained (sublinear penalty, dampens outliers)
- Stacked/chart decomposition: `on_time_open = open - overdue` (mutually
  exclusive with `overdue`, avoids double-counting)

### Apps Script backend

- Auto-create Sheet on first run if `SPREADSHEET_ID` property missing;
  header row: `timestamp, open, completed, overdue, overdue_severity,
  subtasks_open, subtasks_completed`
- Auto-install 3h trigger on first run if `AUTO_SYNC_ENABLED` unset (default
  `'true'`); `setTriggerEnabled(bool)` toggles trigger + property
- `ingestTaskMetrics()` — live pull from Tasks API, append row. Aborts (no
  snapshot row written) if any task list fails to load, so partial data never
  lands in the sheet. Task lists and tasks are read page by page. Failures are
  thrown, so Apps Script records a background run as failed.
- `getDashboardData()` — reads the Sheet, no Tasks API call, except the first call on
  an empty Sheet, which runs one ingest (under the lock, never deleting). Also returns
  `triggerActive`, `autoDeleteActive`, `deletedTaskCount` and `sheetUrl`
- Auto-delete (see below); `dryRunAutoDelete()` from the script editor logs
  what the next run would delete, without changing anything
- `downsampleLastYearToHourly()` — collapse last-365-day rows using the
  configured age-based downsampling policy, latest-wins
- During `ingestTaskMetrics()`, calculate the top 20 overdue open tasks
  and store them in a dedicated "Top Overdue" sheet in the same Google Sheets
  file. Include task ID, task list ID, task list name, title, due date,
  overdue duration, individual severity, and parent task ID. Sheet is retained
  for human inspection and future extensibility.
- `getDashboardData()` reads the top 10 overdue tasks from the Top Overdue
  sheet (display limit) for dashboard rendering. If no overdue tasks exist,
  the section is hidden. Sheet may contain up to 20 tasks.
- Top Overdue sheet updates on every `ingestTaskMetrics()` call: one write stores the fresh
  top 20 and blanks any rows left over, so a page load never sees an empty list.
- `pruneDataOlderThan1Year()` — collapse >365-day rows to 1/calendar-day
  (script timezone, first row of the day in sheet order is kept, unlike the
  downsample, which keeps the latest); abort if >80% of rows would be deleted;
  return stats (`totalBefore`, `totalAfter`, `totalRemoved`, `percentageRemoved`,
  `durationMs`). Both maintenance functions read, write and delete in one call each,
  so a large sheet does not run into the 6-minute limit

### Auto-delete of old completed tasks

- Switch in the Danger Zone, script property `AUTO_DELETE_OLD_ENABLED`, off
  by default; enabling asks for confirmation
- When on, the 3h trigger and "Ingest From Tasks" delete tasks completed more
  than 8 weeks ago, at most 50 per run: tasks without remaining subtasks and
  subtasks first (oldest first), then eligible parents. The first-load ingest
  never deletes
- Tasks assigned from Docs or Chat are counted but never deleted, because deleting one also
  deletes the original there
- A parent is only deleted when every subtask it still has is deleted in the
  same run, subtasks first
- Nothing is deleted if any task list fails to load or any page is unreadable
  (task pages are followed by token, also when a page has no items)
- Just before deleting, the tasks are scanned again and only tasks that are still
  old and completed, and whose parents have no new subtasks, are deleted
- If a delete call throws, Google is asked whether the task is gone; if so it is
  counted as deleted
- No new deletes start after 3.5 minutes and deleting stops after 4.5 minutes, to
  stay within the Apps Script 6-minute limit
- `Counters` sheet (`key, value, updated_at`): `deleted_completed_units` and
  `deleted_subtask_units` (priority-weighted), `deleted_task_count`,
  `last_run_deleted_count`. Rows are found by key. A missing, duplicated or unreadable
  entry stops the ingest
- So does a `Counters` tab that existed and is gone (property
  `COUNTERS_SPREADSHEET_ID`). Restore the tab, or remove the property to restart at zero
- Snapshots store `completed = present + deleted_completed_units` (same for
  `subtasks_completed`), so completion statistics survive deletion
- Counters are written before the snapshot. If a run dies between deleting and
  writing them, that interval's completions can be lost
- A deleted task that is restored would be counted twice

### Concurrency & locking

- All mutation operations (`ingestTaskMetrics`, prune / downsample, `syncNow`, the
  first-load fill and the default trigger setup) use
  `LockService.getScriptLock()` for true mutual exclusion across all execution
  contexts (manual triggers, automated cron, maintenance operations). The trigger
  setup only locks when work is needed and checks again inside the lock.
- Lock acquisition uses `tryLock(timeoutMs)` with two timeout tiers:
  - **Interactive operations** (`syncNow`, prune, downsample, first-load fill): 5000ms
  - **`ingestTaskMetrics`** (background cron, also callable from the page): 10000ms
- On lock timeout, interactive operations return `{success: false, error: "..."}`;
  automated triggers skip silently and retry on the next scheduled cycle (3h).
- Lock is released in a `finally` block after `SpreadsheetApp.flush()` to
  ensure all Sheet writes are committed while the lock is still held.
- Internal logic functions (e.g., `ingestTaskMetricsInternal()`) are unlocked
  and assume the caller holds the lock, preventing reentrancy issues.

### Dashboard — KPIs

- Cards: Open Work Units, Completed in Range, Overdue Work Units, Overdue Severity
  (1 decimal, backend value unaffected), Backlog ETA
- The Completed card shows completions within the selected range, with the
  stored total (including deleted tasks) in small text
- Totals and rates of a range count from the last snapshot before it, if that is at most
  6 hours older than the range start
- The background weather has its own calculation: no earlier snapshot, and neutral if the
  range's snapshots span less than 12 hours
- Velocity and ETA need snapshots spanning at least 12 hours, otherwise "-" is shown
- Velocity: 24h / 3d / 7d completion throughput. Sum positive deltas only
  (ignore drops from purge/delete). Use actual elapsed time between
  snapshots, not fixed interval.
- Top Overdue section: displays the 5 most severe overdue tasks from the
  Top Overdue sheet (which stores up to 20); a "more" button shows 10. Ordered by
  individual severity (weight × √days), not by duration. Each task shows title,
  due date, list name, overdue duration, and a "Severity" label with the score.
  The title opens the task's `webViewLink` (stored in column 9 of the sheet) in a new
  tab; only https links on google.com are used, otherwise the title is plain text. Section is hidden when no overdue tasks are
  available.
- Backlog ETA card uses status colors: green (<=14 days), yellow (<=30 days),
  red (>30 days).
- Backlog ETA card: hidden when `open = 0`. Otherwise it shows the estimate if
  `completion_rate > addition_rate`, else "Cannot estimate" with both rates. The
  added/completed sub-line only shows when an estimate exists. Recalculates on
  range change. The value is labelled as days left.
- `tasks_added = max(0, open_end - open_start + completed_in_window)`;
  `addition_rate = tasks_added / elapsed_days`.
- A warning banner shows when auto-sync is on and the last snapshot was more than 7 hours
  old when fetched
- Snapshot age and sheet-fetch age shown separately, both self-updating
  every 10s without backend calls. Resolution: minutes <1h, decimal hours
  1–24h (e.g. "1.2 hr ago"), whole days ≥24h.

### Dashboard — chart

- Primary chart: stacked area (Overdue → On-Time Open → Completed, in that
  order) + Severity as independent line on secondary axis
- Series toggle checkboxes control visibility of all 4 series independently; a
  fifth toggle switches the trend line
- Completed is drawn relative to the selected range: it counts from the start of the range and adds
  positive changes only. For "All" it therefore ends below the card's total
- Range filter: 1D / 3D / 7D / 14D / 30D / All, client-side (no backend call), default 30D
- Below 500px wide the chart uses a bottom legend, short date ticks, no axis titles and
  small margins
- Downsampling: long ranges binned to ~50 buckets for render only; KPIs use
  full data
- Rolling average / trend line (optional toggle): dotted, reduced opacity.
  Window size scales with row count. For stacked series (Overdue, Open,
  Completed) the average must use the **same cumulative stacking** as the
  raw series — sum raw per-series averages, don't restack already-stacked
  values (see gotcha below). Severity average stays independent.

### Dashboard — actions & Danger Zone

- View Sheet (link), Launch Google Tasks (link), Fetch Data From Sheet
  (Sheet only), Ingest From Tasks (Tasks API + append + refresh)
- Danger Zone: collapsed by default, ordered by destructive impact
  (highest→lowest): Downsample Last Year → Prune Old Data (>1y). The
  auto-delete switch sits above these buttons
- Auto-fetch (Sheet only, never Tasks API): toggle + interval (15/30/60min),
  default on, 30 min. Pauses when tab hidden. On refocus, fetch immediately if
  interval elapsed while hidden, then resume timer.
- Confirmation dialogs + result stat modals for destructive/bulk actions
- A failed auto-sync toggle restores the checkbox; a failed refresh after
  maintenance is shown in the status banner

### Dashboard — background landscape

- Decorative, behind all content; weather reflects completion pace and light
  reflects time of day
- Details in `design-brief-background/landscape-extension-design-brief.md`

### Responsive / UI

- 768px and below: hide KPI cards (a deliberate choice; the chart and range controls
  stay), header buttons use responsive stacking layout
- 480px and below: the Admin, View Sheet and Launch Google Tasks buttons show icons only
- Header buttons wrap to further rows instead of overflowing
- All header buttons: consistent min-height, centered content, no
  layout shift from label wrapping
- Danger Zone arrow: 90° rotation (→ collapsed, ↓ expanded), no text
  selection cursor on summary row

## Implementation notes (gotchas)

- **Velocity**: naive `newest - oldest` breaks across purges (count can
  drop). Always sum positive deltas between consecutive snapshots only.
- **Weighted task-priority velocity** (`!`, `!!`, `!!!`, `!!!!` prefixes):
  weight = prefix_count + 1 (no prefix → 1, `!` → 2, `!!` → 3, `!!!` → 4,
  `!!!!` → 5). Calculated live during ingestion by summing
  `getTaskWeight(title)` for each task. Weights are stored in the snapshot
  rows themselves, so historical weighted velocity survives reloads;
  pre-weighting snapshots remain unweighted.
- Subtask counts (`subtasks_open`, `subtasks_completed`) are stored
  alongside the aggregates; the Top Overdue sheet carries a `parent` column.
- **Stacked average double-counting**: when accumulating a running
  `stackBase` across layers, add the *raw* per-layer average each time —
  not the already-stacked cumulative value. Adding the stacked value back
  into the base compounds every prior layer on each subsequent layer.
- **Chart instance reuse**: recreate the ComboChart instance (clear
  container, `new google.visualization.ComboChart(...)`) on every render
  rather than reusing one across draws with changing series/column counts.
  Reuse can leave stale series config cached, so toggles only visibly apply
  after an unrelated structural change (e.g. adding trend columns). Dispose the old
  chart first (`removeAllListeners` and `clearChart`), or every redraw leaks
  about 0.2 MB.
- **Auto-fetch never triggers Tasks API** — only reads Sheet via
  `getDashboardData()`. Keeps background polling free.
- Historical Sheet rows are immutable snapshots; deleting/purging tasks
  never rewrites past rows, only affects the next snapshot's counts.
- `Top Overdue` text columns are stored as plain text, so a title starting with `=`
  is not a formula and `3/4` is not a date.
- A configured `SPREADSHEET_ID` that cannot be opened stops the run with an error; a
  new spreadsheet is only created when the property is missing.
- A missing `Metrics` tab stops the run unless the first tab is empty or has the metrics header,
  so snapshots are never written into `Top Overdue` or `Counters`.

## Local preview

`python preview/build.py` builds the real frontend with a mocked backend
into `preview/preview.html`. See `preview/README.md`.

## Tests

Run `npm test` in `google-task-dashboard/` (Node 22 or newer, no dependencies to install).

- Backend tests run the real [`../webhook/Code.js`](../webhook/Code.js) in a `node:vm` context
  against in-memory fakes of the Apps Script services with a fixed clock
  ([`../tests/support/gas-fakes.js`](../tests/support/gas-fakes.js)).
- Frontend tests check that the inline scripts parse and test `calculateMetricForRange` from
  [`../webhook/Landscape.html`](../webhook/Landscape.html), range totals and rates, the old-snapshot
  banner and the timeline clouds.
- CI runs the same command on push and pull request
  ([`../../.github/workflows/tests.yml`](../../.github/workflows/tests.yml)).

## Deployment

- Deploy with `./deploy.sh`. It stamps the git commit hash (suffix `-dirty` if `webhook/`
  or untracked files) and build time into `webhook/Version.js`, runs `clasp push -f`,
  and restores the placeholder afterwards. `-f` overwrites the remote manifest, so
  scope or web app changes made only in the Apps Script console are lost.
- `clasp push` only updates the HEAD version. A versioned `/exec` deployment keeps serving
  its old version until it is redeployed in the console.
- The deployed build is shown in the dashboard footer and returned by `getBuildInfo()`.
- Commit before deploying so the stamped hash matches the deployed code.
