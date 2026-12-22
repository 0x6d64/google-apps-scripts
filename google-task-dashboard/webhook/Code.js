/**
 * Google Tasks Dashboard - Backend Code
 */

const SPREADSHEET_PROP_KEY = 'SPREADSHEET_ID';
const AUTO_SYNC_PROP_KEY = 'AUTO_SYNC_ENABLED';
const PAGE_FETCH_LIMIT = 100; // Tasks API maximum per page
const SHEET_HEADERS = ['timestamp', 'open', 'completed', 'overdue', 'overdue_severity', 'subtasks_open', 'subtasks_completed'];
const TOP_OVERDUE_STORAGE_ITEMS = 20; // Rows retained in Top Overdue sheet
const TOP_OVERDUE_DISPLAY_ITEMS = 10; // Tasks sent to the dashboard (it shows 5 until "more")
const TOP_OVERDUE_HEADERS = ['taskId', 'taskListId', 'taskListName', 'title', 'dueDate', 'overdueDuration', 'severity', 'parent', 'webViewLink'];
const OVERDUE_HOUR = 21;
const DEFAULT_TIMEZONE = 'Europe/Bucharest';
const TIMEOUT_INTERACTIVE_MS = 5000; // 5s for user-clicked operations
const TIMEOUT_TRIGGER_MS = 10000; // 10s for automated triggers
const RECENT_MAX_AGE_DAYS = 3;
const RECENT_INTERVAL_MINUTES = 30;
const NEAR_TERM_MAX_AGE_DAYS = 7;
const NEAR_TERM_INTERVAL_MINUTES = 60;
const HISTORICAL_MAX_AGE_DAYS = 365;
const HISTORICAL_INTERVAL_HOURS = 3;
const AUTO_DELETE_PROP_KEY = 'AUTO_DELETE_OLD_ENABLED'; // missing means off
const DELETE_CUTOFF_WEEKS = 8;
const DELETE_MAX_PER_RUN = 50;
// Apps Script kills runs after 6 minutes; stop deleting well before that.
const DELETE_START_LIMIT_MS = 3.5 * 60 * 1000;
const DELETE_STOP_LIMIT_MS = 4.5 * 60 * 1000;
// Top Overdue columns that hold text: ids, list name, title, due date, parent.
const TOP_OVERDUE_TEXT_COLUMNS = [1, 2, 3, 4, 5, 8, 9];
const COUNTERS_SHEET_NAME = 'Counters';
const COUNTERS_HEADERS = ['key', 'value', 'updated_at'];
// Id of the spreadsheet known to have a Counters tab, so a lost tab is noticed.
const COUNTERS_PROP_KEY = 'COUNTERS_SPREADSHEET_ID';
const COUNTER_KEYS = [
  'deleted_completed_units', // priority-weighted, added to `completed`
  'deleted_subtask_units', // priority-weighted, added to `subtasks_completed`
  'deleted_task_count',
  'last_run_deleted_count'
];

/**
 * Serves the web dashboard HTML interface.
 */
function doGet() {
  // Ensure default auto-sync setting & trigger exist
  ensureAutoSyncDefault_();

  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Google Tasks Dashboard')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Rejects anything but a real boolean. "false" is truthy and must not switch a
 * setting on.
 * @param {*} value
 * @param {string} name
 */
function requireBoolean_(value, name) {
  if (typeof value !== 'boolean') {
    throw new Error(name + ' must be true or false');
  }
}

/**
 * Helper to include HTML fragments (Styles, JavaScript).
 * @param {string} filename
 * @return {string}
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// True while this execution holds the script lock (the lock is not re-entrant).
let lockHeld_ = false;

/**
 * Executes a callback while holding a script-level mutex lock.
 * Uses LockService for true mutual exclusion across all executions.
 * Automatically flushes spreadsheet before releasing the lock.
 * @param {number} timeoutMs - Timeout in milliseconds for lock acquisition
 * @param {Function} callback - Function to execute while holding the lock
 * @return {Object} - {success: true, result: callback_result} or {success: false, error: string}
 */
function withScriptLock_(timeoutMs, callback) {
  const lock = LockService.getScriptLock();

  if (!lock.tryLock(timeoutMs)) {
    return {
      success: false,
      busy: true,
      error: 'Another sync or maintenance operation is already running. Try again shortly.'
    };
  }

  lockHeld_ = true;
  try {
    const result = callback();
    // Flush any pending Spreadsheet operations before releasing the lock
    SpreadsheetApp.flush();
    return {
      success: true,
      result: result
    };
  } catch (err) {
    Logger.log('Error during locked operation: ' + err);
    return {
      success: false,
      error: (err && (err.message || err.toString())) || 'Unknown error during operation'
    };
  } finally {
    lockHeld_ = false;
    lock.releaseLock();
  }
}

// The spreadsheet opened in this execution, so it is not opened again for every call.
let cachedSpreadsheet_ = null;
let cachedSpreadsheetId_ = null;

/**
 * Retrieves existing spreadsheet or automatically creates and initializes a new one.
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateSheet_() {
  const scriptProps = PropertiesService.getScriptProperties();
  let spreadsheetId = scriptProps.getProperty(SPREADSHEET_PROP_KEY);
  let spreadsheet = null;

  if (spreadsheetId) {
    try {
      // Opening is slow and a request calls this several times; open once per run.
      if (cachedSpreadsheetId_ !== spreadsheetId) {
        cachedSpreadsheet_ = SpreadsheetApp.openById(spreadsheetId);
        cachedSpreadsheetId_ = spreadsheetId;
      }
      spreadsheet = cachedSpreadsheet_;
    } catch (e) {
      // Never replace a configured spreadsheet: a temporary error would cut off the
      // history and reset the deleted-task counters. To start over, remove the
      // SPREADSHEET_ID script property.
      Logger.log('Configured spreadsheet could not be opened: ' + e);
      throw new Error('Could not open the configured spreadsheet: ' + e);
    }
  }

  if (!spreadsheet) {
    spreadsheet = SpreadsheetApp.create('Google Tasks Metrics Storage');
    spreadsheetId = spreadsheet.getId();
    scriptProps.setProperty(SPREADSHEET_PROP_KEY, spreadsheetId);
    cachedSpreadsheet_ = spreadsheet;
    cachedSpreadsheetId_ = spreadsheetId;

    const sheet = spreadsheet.getActiveSheet();
    sheet.setName('Metrics');
    sheet.appendRow(SHEET_HEADERS);
    sheet.setFrozenRows(1);
    return sheet;
  }

  let sheet = spreadsheet.getSheetByName('Metrics');
  if (!sheet) {
    // Only take a tab that is empty or already holds metrics: writing into another tab
    // (e.g. Top Overdue, which is cleared on every ingest) would destroy data.
    sheet = spreadsheet.getActiveSheet();
    if (sheet.getLastRow() > 0 && sheet.getRange(1, 1).getValue() !== SHEET_HEADERS[0]) {
      throw new Error('The Metrics sheet is missing. Restore or rename it back to "Metrics".');
    }
  }

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(SHEET_HEADERS);
    sheet.setFrozenRows(1);
  }

  return sheet;
}

/**
 * Retrieves or creates the Top Overdue sheet for storing top overdue tasks.
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateTopOverdueSheet_() {
  const metricsSheet = getOrCreateSheet_();
  const spreadsheet = metricsSheet.getParent();
  let topOverdueSheet = spreadsheet.getSheetByName('Top Overdue');

  if (!topOverdueSheet) {
    topOverdueSheet = spreadsheet.insertSheet('Top Overdue');
    topOverdueSheet.appendRow(TOP_OVERDUE_HEADERS);
    topOverdueSheet.setFrozenRows(1);
  } else if (topOverdueSheet.getLastRow() === 0) {
    topOverdueSheet.appendRow(TOP_OVERDUE_HEADERS);
    topOverdueSheet.setFrozenRows(1);
  }

  return topOverdueSheet;
}

/**
 * Returns the spreadsheet URL for direct viewing in Google Drive.
 * @return {string}
 */
function getSpreadsheetUrl_() {
  const sheet = getOrCreateSheet_();
  return sheet.getParent().getUrl();
}

/**
 * Extracts task weight from title prefix.
 * Prefix rules: no prefix = 1, "!" = 2, "!!" = 3, "!!!" = 4, "!!!!" = 5.
 * Longer prefixes are capped at 5. Prefix must be at the beginning of the title only.
 * @param {string} title - Task title
 * @return {number} - Weight (1-5)
 */
function getTaskWeight_(title) {
  if (!title || typeof title !== 'string') return 1;

  const match = title.match(/^!{1,4}/);
  if (!match) return 1;

  const prefixLen = match[0].length;
  return prefixLen + 1; // 1 "!" → 2, 2 "!" → 3, etc.
}

/**
 * Retrieves timezone from account settings with fallback to default.
 * @return {string} - IANA timezone string
 */
function getTimezone_() {
  try {
    return Session.getScriptTimeZone();
  } catch (e) {
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Reads every page of task lists.
 * @return {Array<Object>|null} null if not all of them could be read
 */
function getAllTaskLists_() {
  const taskLists = [];
  let pageToken = null;

  do {
    let response;
    try {
      response = Tasks.Tasklists.list({ maxResults: PAGE_FETCH_LIMIT, pageToken: pageToken });
    } catch (err) {
      Logger.log('Failed to fetch task lists: ' + err);
      return null;
    }

    if (!response) break;
    if (Array.isArray(response.items)) taskLists.push(...response.items);

    const nextToken = response.nextPageToken || null;
    if (nextToken && nextToken === pageToken) {
      Logger.log('Task lists returned the same page token twice.');
      return null;
    }
    pageToken = nextToken;
  } while (pageToken);

  return taskLists;
}

/**
 * Iterates over all tasks across all lists with pagination support.
 * Calls callback(task, listId, listTitle) for each task.
 * Handles rate limits and malformed responses gracefully.
 * @param {Function} callback - Called with (task, listId, listTitle) for each task
 * @return {boolean} - true if completed successfully, false if encountered errors
 */
function forEachTaskInAllLists_(callback) {
  const taskLists = getAllTaskLists_();
  if (!taskLists) return false;
  let hadErrors = false;

  for (let i = 0; i < taskLists.length; i++) {
    const listId = taskLists[i].id;
    const listTitle = taskLists[i].title || 'Untitled';
    let pageToken = null;

    do {
      let response;
      try {
        response = Tasks.Tasks.list(listId, {
          showCompleted: true,
          showHidden: true,
          maxResults: PAGE_FETCH_LIMIT,
          pageToken: pageToken
        });
      } catch (err) {
        Logger.log('Error fetching tasks for list ' + listId + ': ' + err);
        hadErrors = true;
        break;
      }

      if (!response) break;

      // A page can come back without items but still carry a next page token.
      const tasks = Array.isArray(response.items) ? response.items : [];
      for (let j = 0; j < tasks.length; j++) {
        const task = tasks[j];
        if (!task) continue;
        callback(task, listId, listTitle);
      }

      const nextToken = response.nextPageToken || null;
      if (nextToken && nextToken === pageToken) {
        Logger.log('Task list ' + listId + ' returned the same page token twice.');
        hadErrors = true;
        break;
      }
      pageToken = nextToken;
    } while (pageToken);
  }

  return !hadErrors;
}

/**
 * Calculates the UTC time corresponding to overdueHour:00:00 on a given calendar date
 * in the specified timezone.
 * @param {string} dueDateStr - Calendar date in YYYY-MM-DD format (from Tasks API)
 * @param {string} timezone - IANA timezone string (e.g., 'Europe/Bucharest')
 * @param {number} overdueHour - Hour of day (0-23) when task becomes overdue in target timezone
 * @return {Date} - UTC time representing that deadline
 */
function getOverdueDeadline_(dueDateStr, timezone, overdueHour) {
  // Tasks API returns RFC 3339 ("2024-01-31T00:00:00.000Z"); keep the date part only
  const parts = String(dueDateStr).substring(0, 10).split('-');
  const year = parseInt(parts[0], 10);
  const month = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);

  // Find which UTC hour on this date corresponds to overdueHour in the target timezone
  for (let utcHour = 0; utcHour < 24; utcHour++) {
    const candidateUTC = new Date(Date.UTC(year, month, day, utcHour, 0, 0));
    const formattedInTZ = Utilities.formatDate(candidateUTC, timezone, 'HH:mm');
    const [tzHour] = formattedInTZ.split(':').map(Number);

    if (tzHour === overdueHour) {
      return candidateUTC;
    }
  }

  // Fallback (should not reach here for valid inputs)
  return new Date(Date.UTC(year, month, day, overdueHour, 0, 0));
}

/**
 * Creates a fresh metrics accumulator for a single task scan.
 * @param {Date} now - Snapshot timestamp
 * @return {Object} Accumulator object
 */
function newMetricsAccumulator_(now) {
  const sixMonthsCutoff = new Date(now);
  sixMonthsCutoff.setMonth(sixMonthsCutoff.getMonth() + 6);
  return {
    now: now,
    sixMonthsCutoff: sixMonthsCutoff,
    timezone: getTimezone_(),
    deadlineCache: {}, // Map of dueDateStr -> overdueDeadline
    totalOpen: 0,
    totalCompleted: 0,
    totalOverdue: 0,
    totalOverdueSeverity: 0.0,
    totalSubtasksOpen: 0,
    totalSubtasksCompleted: 0,
    overdueTasksList: []
  };
}

/**
 * Accumulates a single task into the metrics accumulator.
 */
function accumulateTask_(acc, task, listId, listTitle) {
  const weight = getTaskWeight_(task.title);
  const isSubtask = !!task.parent;

  if (task.status === 'completed') {
    acc.totalCompleted += weight;
    if (isSubtask) {
      acc.totalSubtasksCompleted += weight;
    }
  } else if (task.status === 'needsAction') {
    if (!task.due) {
      acc.totalOpen += weight;
      if (isSubtask) {
        acc.totalSubtasksOpen += weight;
      }
    } else {
      const dueDateStr = task.due;
      const dueDateObj = new Date(dueDateStr);

      if (!isNaN(dueDateObj.getTime()) && dueDateObj <= acc.sixMonthsCutoff) {
        acc.totalOpen += weight;
        if (isSubtask) {
          acc.totalSubtasksOpen += weight;
        }

        // Memoize deadline calculation by due date
        if (!acc.deadlineCache[dueDateStr]) {
          acc.deadlineCache[dueDateStr] = getOverdueDeadline_(dueDateStr, acc.timezone, OVERDUE_HOUR);
        }
        const overdueDeadline = acc.deadlineCache[dueDateStr];

        if (acc.now >= overdueDeadline) {
          acc.totalOverdue += weight;
          const diffMs = acc.now.getTime() - overdueDeadline.getTime();
          const daysOverdue = diffMs / (1000 * 60 * 60 * 24);
          const severity = weight * Math.sqrt(daysOverdue);
          acc.totalOverdueSeverity += severity;

          acc.overdueTasksList.push({
            taskId: task.id,
            taskListId: listId,
            taskListName: listTitle,
            title: task.title || '',
            dueDate: dueDateStr,
            overdueDuration: daysOverdue,
            severity: Number(severity.toFixed(2)),
            parent: task.parent || '',
            webViewLink: task.webViewLink || ''
          });
        }
      }
    }
  }
}

/**
 * Builds the snapshot object from a filled accumulator (no persistence).
 * @return {Object} Snapshot object
 */
function snapshotFromAccumulator_(acc) {
  return {
    timestamp: acc.now.toISOString(),
    open: acc.totalOpen,
    completed: acc.totalCompleted,
    overdue: acc.totalOverdue,
    overdue_severity: Number(acc.totalOverdueSeverity.toFixed(2)),
    subtasks_open: acc.totalSubtasksOpen,
    subtasks_completed: acc.totalSubtasksCompleted
  };
}

/**
 * Persists an accumulator as a new snapshot row + top overdue sheet.
 * Completed columns include the work already deleted from Google Tasks.
 * @param {Object} acc - Filled accumulator
 * @param {Object} counters - Counter values by key
 * @return {Object} Snapshot object
 */
function persistSnapshot_(acc, counters) {
  const snapshot = snapshotFromAccumulator_(acc);
  snapshot.completed += counters.deleted_completed_units;
  snapshot.subtasks_completed += counters.deleted_subtask_units;

  const sheet = getOrCreateSheet_();
  sheet.appendRow([
    snapshot.timestamp,
    snapshot.open,
    snapshot.completed,
    snapshot.overdue,
    snapshot.overdue_severity,
    snapshot.subtasks_open,
    snapshot.subtasks_completed
  ]);

  acc.overdueTasksList.sort((a, b) => b.severity - a.severity);
  const topOverdue = acc.overdueTasksList.slice(0, TOP_OVERDUE_STORAGE_ITEMS);
  updateTopOverdueSheet_(topOverdue);

  return snapshot;
}

/**
 * Checks whether a completed task is older than the cutoff date.
 * Tasks without parseable completed/updated timestamps are never old.
 * @return {boolean}
 */
function isOldCompletedTask_(task, cutoffDate) {
  if (task.status !== 'completed') return false;

  if (task.completed) {
    const completedDate = new Date(task.completed);
    if (!isNaN(completedDate.getTime()) && completedDate < cutoffDate) {
      return true;
    }
  } else if (task.updated) {
    const updatedDate = new Date(task.updated);
    if (!isNaN(updatedDate.getTime()) && updatedDate < cutoffDate) {
      return true;
    }
  }
  return false;
}

/**
 * Retrieves or creates the Counters sheet, initialized with zeros. A tab that
 * existed before and is gone throws: new zeros would silently lower `completed`.
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateCountersSheet_() {
  const spreadsheet = getOrCreateSheet_().getParent();
  let sheet = spreadsheet.getSheetByName(COUNTERS_SHEET_NAME);
  const props = PropertiesService.getScriptProperties();

  if (!sheet) {
    if (countersSheetLost_(spreadsheet)) {
      throw new Error('The Counters sheet is missing. Restore it (spreadsheet version ' +
        'history), or remove the ' + COUNTERS_PROP_KEY + ' script property to restart at zero.');
    }
    sheet = spreadsheet.insertSheet(COUNTERS_SHEET_NAME);
    sheet.appendRow(COUNTERS_HEADERS);
    COUNTER_KEYS.forEach(key => sheet.appendRow([key, 0, '']));
    sheet.setFrozenRows(1);
  }

  if (props.getProperty(COUNTERS_PROP_KEY) !== spreadsheet.getId()) {
    props.setProperty(COUNTERS_PROP_KEY, spreadsheet.getId());
  }

  return sheet;
}

/**
 * @return {boolean} Whether this spreadsheet had a Counters tab that is now gone.
 */
function countersSheetLost_(spreadsheet) {
  return !spreadsheet.getSheetByName(COUNTERS_SHEET_NAME) &&
    PropertiesService.getScriptProperties().getProperty(COUNTERS_PROP_KEY) === spreadsheet.getId();
}

/**
 * Maps each counter key to its row. Rows are found by key, so inserted or
 * reordered rows do not matter. A missing or duplicated key throws: guessing
 * would silently change `completed`.
 * @return {Object} Row number by key
 */
function findCounterRows_(sheet) {
  const rowsByKey = {};
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, 1).getValues().forEach(([key], i) => {
      if (COUNTER_KEYS.indexOf(key) === -1) return;
      if (rowsByKey[key]) throw new Error('Counters sheet: duplicate key ' + key);
      rowsByKey[key] = i + 2;
    });
  }
  COUNTER_KEYS.forEach(key => {
    if (!rowsByKey[key]) throw new Error('Counters sheet: missing key ' + key);
  });
  return rowsByKey;
}

/**
 * Reads the counters. A missing, duplicated or unreadable entry throws,
 * because treating it as 0 would silently lower `completed`.
 * @return {Object} Counter values by key
 */
function readCounters_() {
  const sheet = getOrCreateCountersSheet_();
  const rowsByKey = findCounterRows_(sheet);
  const counters = {};

  COUNTER_KEYS.forEach(key => {
    const value = sheet.getRange(rowsByKey[key], 2).getValue();
    if (value === '' || !isFinite(Number(value)) || Number(value) < 0) {
      throw new Error('Counters sheet: invalid value for ' + key + ': "' + value + '"');
    }
    counters[key] = Number(value);
  });

  return counters;
}

/**
 * Writes all counters, each into the row of its key, and flushes immediately.
 * @param {Object} counters - Counter values by key
 * @param {Date} now
 */
function writeCounters_(counters, now) {
  const sheet = getOrCreateCountersSheet_();
  const rowsByKey = findCounterRows_(sheet);
  COUNTER_KEYS.forEach(key => {
    sheet.getRange(rowsByKey[key], 2, 1, 2).setValues([[counters[key], now.toISOString()]]);
  });
  SpreadsheetApp.flush();
}

/**
 * Scans all tasks. With a cutoff, old completed tasks are returned as deletion
 * candidates and NOT accumulated; the caller accumulates those that survive.
 * @param {Object} acc - Accumulator to fill
 * @param {Date|null} cutoffDate - null accumulates everything
 * @return {Object} {complete, candidates, childCounts}
 */
function scanTasks_(acc, cutoffDate) {
  const candidates = [];
  const childCounts = {}; // 'listId/parentId' -> number of subtasks present

  const complete = forEachTaskInAllLists_((task, listId, listTitle) => {
    if (task.deleted) return;
    if (task.parent) {
      const key = listId + '/' + task.parent;
      childCounts[key] = (childCounts[key] || 0) + 1;
    }
    if (cutoffDate && isOldCompletedTask_(task, cutoffDate)) {
      candidates.push({ task: task, listId: listId, listTitle: listTitle });
      return;
    }
    accumulateTask_(acc, task, listId, listTitle);
  });

  return { complete: complete, candidates: candidates, childCounts: childCounts };
}

/**
 * Picks at most `max` candidates, oldest first. A parent is only picked when
 * every subtask it still has is picked too, and comes after all subtasks, so it
 * never matters whether deleting a parent also deletes its subtasks.
 * @return {Array<Object>} Candidates in deletion order
 */
function selectTasksToDelete_(candidates, childCounts, max) {
  const age = item => new Date(item.task.completed || item.task.updated).getTime();
  const sorted = candidates.slice().sort((a, b) => age(a) - age(b));
  const isParent = item => !!childCounts[item.listId + '/' + item.task.id];

  const selected = sorted.filter(item => !isParent(item)).slice(0, max);

  const pickedChildren = {};
  selected.forEach(item => {
    if (!item.task.parent) return;
    const key = item.listId + '/' + item.task.parent;
    pickedChildren[key] = (pickedChildren[key] || 0) + 1;
  });

  const parents = sorted.filter(item => {
    const key = item.listId + '/' + item.task.id;
    return isParent(item) && pickedChildren[key] === childCounts[key];
  });

  return selected.concat(parents.slice(0, max - selected.length));
}

/**
 * True when Google no longer has the task (used after a remove call threw).
 * Any other error means we do not know, so the task counts as still present.
 */
function isTaskGone_(listId, taskId) {
  try {
    const task = Tasks.Tasks.get(listId, taskId);
    return !task || task.deleted === true;
  } catch (err) {
    return /not found|404/i.test(String(err));
  }
}

/**
 * Deletes old completed tasks and accumulates every candidate that remains.
 * The scan can be minutes old and the user may have edited tasks since, so the
 * selection is made again from a fresh scan. Only tasks that were candidates in
 * both scans are deleted.
 * @return {Object} {count, units, subtaskUnits} actually deleted
 */
function deleteOldTasks_(acc, scan, startMs, cutoffDate) {
  const deleted = { count: 0, units: 0, subtaskUnits: 0 };
  const removed = new Set();
  let selected = [];
  let childrenLeft = {};

  if (scan.candidates.length > 0 && Date.now() - startMs < DELETE_START_LIMIT_MS) {
    const fresh = scanTasks_(newMetricsAccumulator_(new Date()), cutoffDate);
    if (fresh.complete) {
      const keyOf = item => item.listId + '/' + item.task.id;
      const scanned = new Set(scan.candidates.map(keyOf));
      const stillOld = fresh.candidates.filter(item => scanned.has(keyOf(item)));
      selected = selectTasksToDelete_(stillOld, fresh.childCounts, DELETE_MAX_PER_RUN);
      childrenLeft = Object.assign({}, fresh.childCounts);
    } else {
      Logger.log('Fresh scan before deleting was incomplete; deleting nothing this run.');
    }
  }

  for (let i = 0; i < selected.length; i++) {
    if (Date.now() - startMs > DELETE_STOP_LIMIT_MS) break;
    const item = selected[i];
    // A subtask failed to delete: keep its parent.
    if (childrenLeft[item.listId + '/' + item.task.id]) continue;

    try {
      Tasks.Tasks.remove(item.listId, item.task.id);
    } catch (err) {
      Logger.log('Failed to delete task ' + item.task.id + ': ' + err);
      // The call can throw after Google deleted the task (timeout). Counting it
      // as present would lower `completed` for good.
      if (!isTaskGone_(item.listId, item.task.id)) continue;
    }

    removed.add(item.listId + '/' + item.task.id);
    const weight = getTaskWeight_(item.task.title);
    deleted.count++;
    deleted.units += weight;
    if (item.task.parent) {
      deleted.subtaskUnits += weight;
      childrenLeft[item.listId + '/' + item.task.parent]--;
    }
  }

  scan.candidates
    .filter(item => !removed.has(item.listId + '/' + item.task.id))
    .forEach(item => accumulateTask_(acc, item.task, item.listId, item.listTitle));

  return deleted;
}

/**
 * @return {Date} Tasks completed before this are old enough to delete.
 */
function getDeleteCutoff_(now) {
  return new Date(now.getTime() - DELETE_CUTOFF_WEEKS * 7 * 24 * 60 * 60 * 1000);
}

/**
 * Internal metrics ingestion logic (assumes caller holds the lock).
 * Fetches all tasks, deletes old completed tasks if allowed and switched on,
 * then persists the snapshot and top overdue.
 * Tasks due more than 6 months in the future are intentionally excluded
 * from all counts to keep metrics focused on actionable work.
 * @param {Object} [options] - {allowDelete: boolean}; only pass true under the lock
 * @return {Object} - snapshot object plus deletedThisRun
 */
function ingestTaskMetricsInternal_(options) {
  const startMs = Date.now();
  const now = new Date();
  const counters = readCounters_();
  const deleting = !!(options && options.allowDelete) && isAutoDeleteEnabled_();

  const acc = newMetricsAccumulator_(now);
  const scan = scanTasks_(acc, deleting ? getDeleteCutoff_(now) : null);
  if (!scan.complete) {
    // Never persist partial data: it would show up as a bogus drop in the charts.
    throw new Error('Could not read all task lists; snapshot skipped.');
  }

  let deletedThisRun = 0;
  if (deleting) {
    const deleted = deleteOldTasks_(acc, scan, startMs, getDeleteCutoff_(now));
    deletedThisRun = deleted.count;

    if (deleted.count > 0 || counters.last_run_deleted_count > 0) {
      counters.deleted_completed_units += deleted.units;
      counters.deleted_subtask_units += deleted.subtaskUnits;
      counters.deleted_task_count += deleted.count;
      counters.last_run_deleted_count = deleted.count;
      // Logged first so the totals can be restored by hand if the write fails.
      Logger.log('[AUTO_DELETE] Deleted ' + deleted.count + ' tasks. Counters: ' +
        JSON.stringify(counters));
      // Saved before the snapshot: it is the record of what is really gone.
      writeCounters_(counters, now);
    }
  }

  const snapshot = persistSnapshot_(acc, counters);
  snapshot.deletedThisRun = deletedThisRun;
  return snapshot;
}

/**
 * Public entry point for metrics ingestion (locking wrapper).
 * Used by the automated background sync. Failures are thrown so that Apps Script
 * records the run as failed; a busy lock is not a failure.
 * @return {Object} - {success: true, result: snapshot} or {success: false, busy: true, error}
 */
function ingestTaskMetrics() {
  const result = withScriptLock_(TIMEOUT_TRIGGER_MS,
    () => ingestTaskMetricsInternal_({ allowDelete: true }));
  if (!result.success && !result.busy) throw new Error(result.error);
  return result;
}

/**
 * Run from the script editor: logs what auto-delete would remove on the next
 * ingest. Changes nothing and works whether or not the switch is on.
 */
function dryRunAutoDelete() {
  const now = new Date();
  const scan = scanTasks_(newMetricsAccumulator_(now), getDeleteCutoff_(now));
  if (!scan.complete) throw new Error('Could not read all task lists.');

  const selected = selectTasksToDelete_(scan.candidates, scan.childCounts, DELETE_MAX_PER_RUN);
  Logger.log('[DRY_RUN] ' + scan.candidates.length + ' old completed tasks, ' +
    selected.length + ' would be deleted in the next run.');
  selected.forEach(item => {
    Logger.log('[DRY_RUN] ' + item.listTitle + ' | ' + (item.task.completed || item.task.updated) +
      (item.task.parent ? ' | subtask | ' : ' | ') + item.task.title);
  });
}

/**
 * @return {boolean} Whether ingests delete old completed tasks.
 */
function isAutoDeleteEnabled_() {
  return PropertiesService.getScriptProperties().getProperty(AUTO_DELETE_PROP_KEY) === 'true';
}

/**
 * Switches automatic deletion of old completed tasks on or off.
 * @param {boolean} enable
 * @return {boolean} New state
 */
function setAutoDeleteEnabled(enable) {
  requireBoolean_(enable, 'enable');
  PropertiesService.getScriptProperties()
    .setProperty(AUTO_DELETE_PROP_KEY, enable ? 'true' : 'false');
  return !!enable;
}

/**
 * Stores the top overdue tasks in the Top Overdue sheet.
 * The sheet retains TOP_OVERDUE_STORAGE_ITEMS tasks for human inspection.
 * @param {Array<Object>} topOverdueTasks - Array of top overdue task objects
 */
function updateTopOverdueSheet_(topOverdueTasks) {
  const sheet = getOrCreateTopOverdueSheet_();
  const lastRow = sheet.getLastRow();
  const columnCount = TOP_OVERDUE_HEADERS.length;

  // Sheets created before the link column existed only have 8 headers.
  sheet.getRange(1, 1, 1, columnCount).setValues([TOP_OVERDUE_HEADERS]);

  // Clear previous rows instead of deleting them: deleteRows permanently shrinks
  // the sheet grid, eventually leaving no non-frozen rows to delete (Sheets
  // rejects that with "not possible to delete all non-frozen rows").
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, columnCount).clearContent();
  }

  // Batch build rows instead of loop append
  const rows = topOverdueTasks.map(task => [
    task.taskId,
    task.taskListId,
    task.taskListName,
    task.title,
    task.dueDate,
    Number(task.overdueDuration.toFixed(2)),
    task.severity,
    task.parent || '',
    task.webViewLink || ''
  ]);

  if (rows.length > 0) {
    // Grow the grid if a previous shrink left too few rows available
    const requiredRows = rows.length + 1;
    if (sheet.getMaxRows() < requiredRows) {
      sheet.insertRowsAfter(sheet.getMaxRows(), requiredRows - sheet.getMaxRows());
    }
    // Text columns are stored as plain text. Otherwise a title starting with "=" becomes a
    // formula and one like "3/4" becomes a date.
    TOP_OVERDUE_TEXT_COLUMNS.forEach(column => {
      sheet.getRange(2, column, rows.length, 1).setNumberFormat('@');
    });
    sheet.getRange(2, 1, rows.length, columnCount).setValues(rows);
  }
}

/**
 * Fetches all historical time series metrics from the spreadsheet.
 * Includes data validation and type coercion. Also fetches top overdue tasks.
 * @return {Object} { headers: string[], rows: Array<Array<any>>, sheetUrl: string, triggerActive: boolean, topOverdueTasksTopX: Array<Object> }
 */
function getDashboardData(isRetry) {
  const sheet = getOrCreateSheet_();
  const sheetUrl = sheet.getParent().getUrl();
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();

  if (lastRow <= 1) {
    if (isRetry) {
      throw new Error('Metrics sheet is still empty after initial ingestion.');
    }
    // Auto-init. Never deletes tasks. Takes the lock (unless the caller holds it) and
    // checks again inside it, so two tabs cannot both write the first row.
    const fillIfEmpty = () => {
      if (getOrCreateSheet_().getLastRow() <= 1) ingestTaskMetricsInternal_();
    };
    if (lockHeld_) {
      fillIfEmpty();
    } else {
      const locked = withScriptLock_(TIMEOUT_INTERACTIVE_MS, fillIfEmpty);
      if (!locked.success) throw new Error(locked.error);
    }
    return getDashboardData(true);
  }

  const rawValues = sheet.getRange(1, 1, lastRow, Math.max(7, lastCol)).getValues();
  const headers = rawValues[0];
  const validRows = [];

  for (let i = 1; i < rawValues.length; i++) {
    const row = rawValues[i];
    if (!row || !row[0]) continue;

    let isoTimestamp;
    if (row[0] instanceof Date && !isNaN(row[0].getTime())) {
      isoTimestamp = row[0].toISOString();
    } else {
      const parsed = new Date(row[0]);
      isoTimestamp = !isNaN(parsed.getTime()) ? parsed.toISOString() : new Date().toISOString();
    }

    const open = isNaN(Number(row[1])) ? 0 : Math.max(0, Number(row[1]));
    const completed = isNaN(Number(row[2])) ? 0 : Math.max(0, Number(row[2]));
    const overdue = isNaN(Number(row[3])) ? 0 : Math.max(0, Number(row[3]));
    const severity = isNaN(Number(row[4])) ? 0 : Math.max(0, Number(Number(row[4]).toFixed(2)));
    const subtasksOpen = isNaN(Number(row[5])) ? 0 : Math.max(0, Number(row[5]));
    const subtasksCompleted = isNaN(Number(row[6])) ? 0 : Math.max(0, Number(row[6]));

    validRows.push([isoTimestamp, open, completed, overdue, severity, subtasksOpen, subtasksCompleted]);
  }

  // Fetch top overdue tasks for dashboard display (limited to TOP_OVERDUE_DISPLAY_ITEMS)
  const topOverdueTasksForDisplay = getTopOverdueTasksForDisplay_();

  return {
    headers: headers,
    rows: validRows,
    sheetUrl: sheetUrl,
    triggerActive: isTriggerActive_(),
    autoDeleteActive: isAutoDeleteEnabled_(),
    deletedTaskCount: getDeletedTaskCount_(),
    topOverdueTasksTopX: topOverdueTasksForDisplay
  };
}

/**
 * Number of tasks deleted so far, without creating the Counters sheet.
 * @return {number|null} null if it cannot be read
 */
function getDeletedTaskCount_() {
  try {
    const spreadsheet = getOrCreateSheet_().getParent();
    // A lost tab goes to readCounters_, which throws.
    return spreadsheet.getSheetByName(COUNTERS_SHEET_NAME) || countersSheetLost_(spreadsheet)
      ? readCounters_().deleted_task_count
      : 0;
  } catch (e) {
    Logger.log('Error reading counters: ' + e);
    return null;
  }
}

/**
 * Returns the top overdue tasks for dashboard display.
 * Limited to TOP_OVERDUE_DISPLAY_ITEMS tasks.
 * Reads from the Top Overdue sheet, which may contain more tasks for human inspection.
 * @return {Array<Object>} Top overdue tasks to display or empty array if none exist
 */
function getTopOverdueTasksForDisplay_() {
  try {
    const sheet = getOrCreateTopOverdueSheet_();
    const lastRow = sheet.getLastRow();

    if (lastRow <= 1) {
      return [];
    }

    const rawValues = sheet.getRange(2, 1, Math.min(TOP_OVERDUE_DISPLAY_ITEMS, lastRow - 1), TOP_OVERDUE_HEADERS.length).getValues();
    const tasks = [];

    for (let i = 0; i < rawValues.length; i++) {
      const row = rawValues[i];
      if (!row || !row[0]) continue;

      tasks.push({
        taskId: String(row[0]),
        taskListId: String(row[1] || ''),
        taskListName: String(row[2] || ''),
        title: String(row[3] || ''),
        // Older rows may hold a real date; the page needs a plain value.
        dueDate: row[4] instanceof Date
          ? Utilities.formatDate(row[4], getTimezone_(), 'yyyy-MM-dd')
          : String(row[4] || '').substring(0, 10), // the API sends a full timestamp
        overdueDuration: isNaN(Number(row[5])) ? 0 : Number(row[5]),
        severity: isNaN(Number(row[6])) ? 0 : Number(row[6]),
        parent: String(row[7] || ''),
        webViewLink: String(row[8] || '')
      });
    }

    return tasks;
  } catch (e) {
    Logger.log('Error fetching top overdue tasks: ' + e);
    return [];
  }
}

/**
 * Concurrency-safe manual sync (interactive entry point).
 * @return {Object} {success: true, data: dashboard, deletedThisRun: number}
 *   or {success: false, error: string}.
 */
function syncNow() {
  const result = withScriptLock_(TIMEOUT_INTERACTIVE_MS, () => {
    const snapshot = ingestTaskMetricsInternal_({ allowDelete: true });
    return { data: getDashboardData(), deletedThisRun: snapshot.deletedThisRun };
  });

  // Unwrap the lock result
  if (!result.success) {
    return {
      success: false,
      error: result.error
    };
  }

  return {
    success: true,
    data: result.result.data,
    deletedThisRun: result.result.deletedThisRun
  };
}

/**
 * Extracts calendar date in 'YYYY-MM-DD' format using the script timezone,
 * consistent with overdue deadline calculations.
 * @param {string|Date} timestamp
 * @return {string|null}
 */
function extractCalendarDate_(timestamp) {
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return null;
  return Utilities.formatDate(d, getTimezone_(), 'yyyy-MM-dd');
}

/**
 * Unified compression function for sheet data cleanup.
 * Mode "daily": Reduces old data (>1 year) to 1 snapshot per calendar day.
 * Mode "hourly": Age-based downsampling within the last 365 days
 * (latest wins per bucket): 0-3 days keep 1 per 30 minutes, 3-7 days keep
 * 1 per 60 minutes, 7-365 days keep 1 per 3 hours. Data older than 365
 * days is untouched (see pruneDataOlderThan1Year).
 * @param {string} mode - Either "daily" or "hourly"
 * @return {Object} { success: boolean, totalBefore: number, totalAfter: number, totalRemoved: number, percentageRemoved: number, durationMs: number, message?: string, error?: string }
 */
function compressSheetData_(mode) {
  const startTime = Date.now();
  
  const result = withScriptLock_(TIMEOUT_INTERACTIVE_MS, () => {
    const isDaily = mode === 'daily';
    const logPrefix = isDaily ? '[PRUNE]' : '[DOWNSAMPLE]';

    const sheet = getOrCreateSheet_();
    const lastRow = sheet.getLastRow();
    const totalDataRowsBefore = Math.max(0, lastRow - 1);

    if (totalDataRowsBefore < 10) {
      return {
        success: false,
        error: 'Insufficient rows (' + totalDataRowsBefore + ' total). No action taken.',
        totalBefore: totalDataRowsBefore,
        totalAfter: totalDataRowsBefore,
        totalRemoved: 0,
        percentageRemoved: 0,
        durationMs: Date.now() - startTime
      };
    }

    const now = Date.now();
    const oneYearMs = 365 * 24 * 60 * 60 * 1000;
    const cutoffTimestamp = now - oneYearMs;
    const rangeValues = sheet.getRange(2, 1, totalDataRowsBefore, 1).getValues();

    const rowsToDelete = [];
    const seenBuckets = {}; // Map of bucketKey -> rowNumber (last seen in bucket)

    // For hourly: collect rows with their timestamps
    let candidateRows = null;
    if (!isDaily) {
      candidateRows = [];
      for (let i = 0; i < rangeValues.length; i++) {
        const rawDate = rangeValues[i][0];
        if (!rawDate) continue;
        const dateObj = new Date(rawDate);
        if (isNaN(dateObj.getTime())) continue;
        const rowNumber = i + 2;
        const timestampMs = dateObj.getTime();
        if (timestampMs >= cutoffTimestamp) {
          candidateRows.push({ rowNumber: rowNumber, timestampMs: timestampMs });
        }
      }
      if (candidateRows.length > 0) {
        candidateRows.sort((a, b) => a.timestampMs - b.timestampMs);
      }
    }

    // Identify rows to delete
    if (isDaily) {
      // Daily mode: old data (>1 year), keep 1 per calendar day
      for (let i = 0; i < rangeValues.length; i++) {
        const rawDate = rangeValues[i][0];
        if (!rawDate) continue;
        const dateObj = new Date(rawDate);
        if (isNaN(dateObj.getTime())) continue;
        const rowNumber = i + 2;
        if (dateObj.getTime() >= cutoffTimestamp) continue; // Skip recent data
        const dateKey = extractCalendarDate_(dateObj);
        if (!dateKey) continue;
        if (seenBuckets[dateKey]) {
          rowsToDelete.push(rowNumber);
        } else {
          seenBuckets[dateKey] = rowNumber;
        }
      }
    } else {
      // Hourly mode: age-based policy within the last 365 days (latest wins).
      // Bucket keys are namespaced by bucket size so different bucket widths
      // can never collide on the same key.
      const bucketMsForAge = (ageMs) => {
        if (ageMs <= RECENT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
          return RECENT_INTERVAL_MINUTES * 60 * 1000;
        }
        if (ageMs <= NEAR_TERM_MAX_AGE_DAYS * 24 * 60 * 60 * 1000) {
          return NEAR_TERM_INTERVAL_MINUTES * 60 * 1000;
        }
        return HISTORICAL_INTERVAL_HOURS * 60 * 60 * 1000;
      };

      if (candidateRows && candidateRows.length > 0) {
        for (let i = 0; i < candidateRows.length; i++) {
          const current = candidateRows[i];
          const bucketMs = bucketMsForAge(now - current.timestampMs);
          const key = bucketMs + ':' + Math.floor(current.timestampMs / bucketMs);

          if (Object.prototype.hasOwnProperty.call(seenBuckets, key)) {
            // A row is already kept for this bucket; since candidateRows is sorted
            // ascending, the current row is newer — replace the kept row and mark
            // the stale one for deletion.
            rowsToDelete.push(seenBuckets[key]);
            seenBuckets[key] = current.rowNumber;
          } else {
            seenBuckets[key] = current.rowNumber;
          }
        }
      }
    }

    Logger.log(logPrefix + ' Total rows before: ' + totalDataRowsBefore + ', Marked for deletion: ' + rowsToDelete.length);

    if (rowsToDelete.length === 0) {
      return {
        success: true,
        totalBefore: totalDataRowsBefore,
        totalAfter: totalDataRowsBefore,
        totalRemoved: 0,
        percentageRemoved: 0,
        durationMs: Date.now() - startTime,
        message: 'No cleanup needed.'
      };
    }

    // Safety threshold: abort if >80% would be removed
    if ((rowsToDelete.length / totalDataRowsBefore) > 0.80) {
      return {
        success: false,
        error: 'Would remove ' + ((rowsToDelete.length / totalDataRowsBefore) * 100).toFixed(1) + '% of data. Aborting.',
        totalBefore: totalDataRowsBefore,
        totalAfter: totalDataRowsBefore,
        totalRemoved: 0,
        percentageRemoved: 0,
        durationMs: Date.now() - startTime
      };
    }

    // One read, one write and one delete. Deleting row by row takes hundreds of
    // slow calls and can run into the 6-minute limit on a large sheet.
    const deleteSet = new Set(rowsToDelete);
    const lastColumn = sheet.getLastColumn();
    const allRows = sheet.getRange(2, 1, totalDataRowsBefore, lastColumn).getValues();
    const keptRows = allRows.filter((_, i) => !deleteSet.has(i + 2));
    sheet.getRange(2, 1, keptRows.length, lastColumn).setValues(keptRows);
    sheet.deleteRows(2 + keptRows.length, deleteSet.size);
    SpreadsheetApp.flush();

    const totalDataRowsAfter = Math.max(0, sheet.getLastRow() - 1);
    const totalRemoved = totalDataRowsBefore - totalDataRowsAfter;
    const percentageRemoved = totalDataRowsBefore > 0 ? Number(((totalRemoved / totalDataRowsBefore) * 100).toFixed(1)) : 0;
    const durationMs = Date.now() - startTime;

    Logger.log(logPrefix + ' Finished in ' + durationMs + 'ms. Rows remaining: ' + totalDataRowsAfter);

    return {
      success: true,
      totalBefore: totalDataRowsBefore,
      totalAfter: totalDataRowsAfter,
      totalRemoved: totalRemoved,
      percentageRemoved: percentageRemoved,
      durationMs: durationMs,
      message: 'Removed ' + totalRemoved + ' rows. Kept ' + totalDataRowsAfter + '.'
    };
  });

  // Unwrap the withScriptLock_ result
  if (!result.success) {
    return {
      success: false,
      error: result.error,
      totalBefore: 0,
      totalAfter: 0,
      totalRemoved: 0,
      percentageRemoved: 0,
      durationMs: Date.now() - startTime
    };
  }

  return result.result;
}

/**
 * Reduces all rows older than 1 year (365 days) to 1 snapshot per calendar day.
 * Public wrapper for compressSheetData_('daily').
 * @return {Object}
 */
function pruneDataOlderThan1Year() {
  return compressSheetData_('daily');
}

/**
 * Downsamples the last 365 days of snapshot rows with an age-based policy
 * (latest wins): 1 entry per 30 minutes (0-3 days), per 60 minutes (3-7
 * days), per 3 hours (7-365 days). Public wrapper for
 * compressSheetData_('hourly').
 * @return {Object}
 */
function downsampleLastYearToHourly() {
  return compressSheetData_('hourly');
}

/**
 * Returns the script project ID for admin access link.
 */
function getScriptProjectId() {
  return ScriptApp.getScriptId();
}

/**
 * Checks if the automated background trigger is installed and property enabled.
 * @return {boolean}
 */
function isTriggerActive_() {
  const scriptProps = PropertiesService.getScriptProperties();
  const propVal = scriptProps.getProperty(AUTO_SYNC_PROP_KEY);
  if (propVal !== null) {
    return propVal === 'true';
  }

  // Fallback to checking project triggers directly (property uninitialized)
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'ingestTaskMetrics') {
      return true;
    }
  }
  return false; // No property and no trigger found
}

/**
 * Ensures AUTO_SYNC_ENABLED property and background trigger are initialized by default.
 */
function ensureAutoSyncDefault_() {
  if (!autoSyncSetupNeeded_()) return; // common case: no lock, no delay while an ingest runs

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(TIMEOUT_INTERACTIVE_MS)) return; // the next page load retries
  try {
    // Another tab may have finished the setup while we waited.
    if (!autoSyncSetupNeeded_()) return;

    const scriptProps = PropertiesService.getScriptProperties();
    if (scriptProps.getProperty(AUTO_SYNC_PROP_KEY) === null) {
      // First time setup: set property to 'true' and install trigger
      scriptProps.setProperty(AUTO_SYNC_PROP_KEY, 'true');
      setTriggerEnabled(true);
    } else {
      ScriptApp.newTrigger('ingestTaskMetrics')
        .timeBased()
        .everyHours(3)
        .create();
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * @return {boolean} True if the default auto-sync setting or its trigger is missing.
 */
function autoSyncSetupNeeded_() {
  const propVal = PropertiesService.getScriptProperties().getProperty(AUTO_SYNC_PROP_KEY);
  if (propVal === null) return true;
  if (propVal !== 'true') return false;
  return !ScriptApp.getProjectTriggers()
    .some(trigger => trigger.getHandlerFunction() === 'ingestTaskMetrics');
}

/**
 * Sets the auto-sync property and updates the project trigger.
 * @param {boolean} enable
 * @return {boolean} New active state
 */
function setTriggerEnabled(enable) {
  requireBoolean_(enable, 'enable');
  const scriptProps = PropertiesService.getScriptProperties();
  scriptProps.setProperty(AUTO_SYNC_PROP_KEY, enable ? 'true' : 'false');

  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'ingestTaskMetrics') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }

  if (enable) {
    ScriptApp.newTrigger('ingestTaskMetrics')
      .timeBased()
      .everyHours(3)
      .create();
    return true;
  }
  return false;
}
