'use strict';
// In-memory fakes for the Apps Script services used by webhook/Code.js.
// Code.js runs unchanged inside a node:vm context with these fakes as globals.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE_PATH = path.join(__dirname, '..', '..', 'webhook', 'Code.js');
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// On a 3-hour boundary, so downsampling buckets in tests are predictable.
const FIXED_NOW = Date.UTC(2026, 5, 15, 12, 0, 0);

/**
 * A Date replacement whose "now" only moves when the test says so.
 */
function createClock(startMs = FIXED_NOW) {
  let current = startMs;
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(current);
      else super(...args);
    }

    static now() {
      return current;
    }
  }
  return {
    Date: FakeDate,
    now: () => current,
    advance: (ms) => { current += ms; }
  };
}

function createSheet(name, parent) {
  const rows = [];
  const sheet = {
    name,
    rows,
    failWrites: false,
    formats: [], // setNumberFormat calls, in order
    writes: 0, // setValues calls so far
    getName: () => sheet.name,
    setName: (newName) => { sheet.name = newName; },
    getParent: () => parent,
    appendRow: (row) => { rows.push([...row]); },
    setFrozenRows: () => {},
    getLastRow: () => {
      for (let i = rows.length; i > 0; i--) {
        if (rows[i - 1].some((v) => v !== '')) return i;
      }
      return 0;
    },
    getLastColumn: () => Math.max(0, ...rows.map((r) => r.length)),
    getMaxRows: () => Math.max(1000, rows.length),
    insertRowsAfter: () => {},
    structuralCalls: 0, // deleteRow / deleteRows calls; each is slow in real Sheets
    deleteRow: (rowNumber) => {
      sheet.deleteRows(rowNumber, 1);
    },
    deleteRows: (start, count) => {
      sheet.structuralCalls++;
      if (start < 1 || count < 1 || start - 1 + count > rows.length) {
        throw new Error('deleteRows out of range: ' + start + ', ' + count);
      }
      rows.splice(start - 1, count);
    },
    getRange: (row, col, numRows = 1, numCols = 1) => ({
      setNumberFormat: (format) => {
        sheet.formats.push({ col, numRows, format, writesBefore: sheet.writes });
      },
      getValue: () => (rows[row - 1] || [])[col - 1] ?? '',
      getValues: () => Array.from({ length: numRows }, (_, i) =>
        Array.from({ length: numCols }, (_, j) => (rows[row - 1 + i] || [])[col - 1 + j] ?? '')),
      setValues: (values) => {
        if (sheet.failWrites) throw new Error('write failed');
        sheet.writes++;
        values.forEach((v, i) => {
          rows[row - 1 + i] = rows[row - 1 + i] || [];
          v.forEach((x, j) => { rows[row - 1 + i][col - 1 + j] = x; });
        });
      },
      clearContent: () => {
        for (let i = 0; i < numRows; i++) {
          const target = rows[row - 1 + i];
          if (!target) continue;
          for (let j = 0; j < numCols; j++) target[col - 1 + j] = '';
        }
      }
    })
  };
  return sheet;
}

function createSpreadsheet(id, firstSheetName) {
  const spreadsheet = {
    id,
    sheets: [],
    getId: () => id,
    getUrl: () => 'https://example.invalid/' + id,
    getSheetByName: (n) => spreadsheet.sheets.find((s) => s.name === n) || null,
    getActiveSheet: () => spreadsheet.sheets[0],
    insertSheet: (n) => {
      const sheet = createSheet(n, spreadsheet);
      spreadsheet.sheets.push(sheet);
      return sheet;
    }
  };
  spreadsheet.insertSheet(firstSheetName);
  return spreadsheet;
}

/**
 * Loads Code.js against fresh fakes.
 * @param {Object} [options]
 * @param {Array<Object>} [options.tasks] - Tasks in the single task list 'L'
 * @param {boolean} [options.withSpreadsheet=true] - false: no SPREADSHEET_ID configured
 * @param {Array<Array<any>>} [options.metricsRows] - Initial Metrics sheet rows
 * @param {string} [options.timezone='UTC'] - Script time zone (IANA name)
 * @param {Object} [options.clock] - From createClock(); defaults to FIXED_NOW
 */
function createWorld(options = {}) {
  const clock = options.clock || createClock();
  const props = { AUTO_SYNC_ENABLED: 'true' };
  const w = {
    clock,
    tasks: (options.tasks || []).slice(),
    props,
    removed: [],
    failRemove: new Set(),
    failRemoveAfterDelete: new Set(), // deleted for real, but the call still throws
    failList: false,
    onList: null,
    pageOverride: null,
    listPages: null, // task list pages by page token
    onRemove: null,
    logs: [],
    timezone: options.timezone || 'UTC',
    html: null, // what doGet rendered
    triggers: [], // handler names of installed triggers
    lockHeld: false,
    lockHeldByOther: false,
    onTryLock: null,
    spreadsheet: null,
    created: 0,
    opened: 0 // SpreadsheetApp.openById calls
  };

  if (options.withSpreadsheet !== false) {
    w.spreadsheet = createSpreadsheet('existing', 'Metrics');
    props.SPREADSHEET_ID = 'existing';
    (options.metricsRows || []).forEach((r) => w.spreadsheet.sheets[0].appendRow(r));
  }

  const ctx = {
    Date: clock.Date,
    Math, JSON, Object, Set, Number, String, Array, Error, isFinite, isNaN, parseInt,
    Logger: { log: (msg) => w.logs.push(String(msg)) },
    SpreadsheetApp: {
      openById: (id) => {
        w.opened++;
        if (!w.spreadsheet || w.spreadsheet.id !== id) throw new Error('not found: ' + id);
        return w.spreadsheet;
      },
      create: () => {
        w.created++;
        w.spreadsheet = createSpreadsheet('created-' + w.created, 'Sheet1');
        return w.spreadsheet;
      },
      flush: () => {}
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = v; }
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (w.onTryLock) w.onTryLock();
          if (w.lockHeldByOther) return false;
          if (w.lockHeld) throw new Error('lock is not re-entrant');
          w.lockHeld = true;
          return true;
        },
        releaseLock: () => { w.lockHeld = false; }
      })
    },
    Session: { getScriptTimeZone: () => w.timezone },
    // Only the patterns Code.js uses. Uses Intl, so real time zones and DST work.
    Utilities: {
      formatDate: (d, tz, pattern) => {
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat('en-CA', {
            timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit'
          }).formatToParts(d).map((p) => [p.type, p.value])
        );
        if (pattern === 'HH:mm') return parts.hour + ':' + parts.minute;
        if (pattern === 'yyyy-MM-dd') return parts.year + '-' + parts.month + '-' + parts.day;
        throw new Error('Unsupported pattern in fake: ' + pattern);
      }
    },
    HtmlService: {
      createTemplateFromFile: (name) => ({
        evaluate: () => {
          const page = { template: name, title: null, meta: {} };
          w.html = page;
          const output = {
            setTitle: (t) => { page.title = t; return output; },
            addMetaTag: (k, v) => { page.meta[k] = v; return output; }
          };
          return output;
        }
      }),
      createHtmlOutputFromFile: (name) => ({ getContent: () => '<!-- ' + name + ' -->' })
    },
    ScriptApp: {
      getProjectTriggers: () => w.triggers.map((fn) => ({ getHandlerFunction: () => fn, fn })),
      deleteTrigger: (t) => { w.triggers.splice(w.triggers.indexOf(t.fn), 1); },
      newTrigger: (fn) => ({
        timeBased: () => ({ everyHours: () => ({ create: () => { w.triggers.push(fn); } }) })
      })
    },
    Tasks: {
      Tasklists: {
        list: (params = {}) => (w.listPages
          ? w.listPages[params.pageToken || '']
          : { items: [{ id: 'L', title: 'List' }] })
      },
      Tasks: {
        list: (listId, params) => {
          if (w.onList) w.onList();
          if (w.failList) throw new Error('list failed');
          if (w.pageOverride) return w.pageOverride(params);
          const start = Number(params.pageToken || 0);
          const end = start + params.maxResults;
          // Like the real API, assigned tasks are only listed on request.
          const listed = w.tasks.filter((t) => params.showAssigned || !t.assignmentInfo);
          const page = { items: listed.slice(start, end) };
          if (end < listed.length) page.nextPageToken = String(end);
          return page;
        },
        get: (listId, id) => {
          const task = w.tasks.find((t) => t.id === id);
          if (!task) throw new Error('API call to tasks.tasks.get failed with error: Not Found');
          return task;
        },
        remove: (listId, id) => {
          if (w.onRemove) w.onRemove(id);
          if (w.failRemove.has(id)) throw new Error('remove failed');
          w.removed.push(id);
          w.tasks = w.tasks.filter((t) => t.id !== id);
          if (w.failRemoveAfterDelete.has(id)) throw new Error('timeout after delete');
        }
      }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE_PATH, 'utf8'), ctx, { filename: CODE_PATH });

  w.run = (code) => vm.runInContext(code, ctx);
  w.sheet = (name) => (w.spreadsheet ? w.spreadsheet.getSheetByName(name) : null);
  w.metricsRows = () => w.sheet('Metrics').rows;
  w.lastRow = () => w.metricsRows().at(-1);
  w.counters = () =>
    Object.fromEntries((w.sheet('Counters')?.rows || []).slice(1).map((r) => [r[0], r[1]]));
  return w;
}

/** ISO timestamp `days` (fractional allowed) before the fixed clock. */
const ago = (days) => new Date(FIXED_NOW - days * DAY_MS).toISOString();

module.exports = {
  DAY_MS, HOUR_MS, MINUTE_MS, FIXED_NOW, ago, createClock, createWorld
};
