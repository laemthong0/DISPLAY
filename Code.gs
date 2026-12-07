const KEY_META = 'TV_DISPLAY_META_V1';
const KEY_CMD = 'TV_DISPLAY_CMD_V1';
const KEY_CMD_HISTORY = 'TV_DISPLAY_CMD_HISTORY_V1';
const KEY_SHEET_ID = 'TV_DISPLAY_SHEET_ID';
const KEY_AUTH_TOKEN = 'TV_DISPLAY_AUTH_TOKEN';
const KEY_ALLOWED_SHEET_IDS = 'TV_DISPLAY_ALLOWED_SHEET_IDS';
const DEFAULT_SPREADSHEET_ID = '166Ija7H3Dal4qA4ZokEJVEBXGY1BhW1DWb1pIXw_OgI';
const HIDDEN_SHEET_NAMES = ['price'];
const GAS_CACHE_TTL_SECONDS = 30;
const COMMAND_MAX_AGE_MS = 60000;

function doGet(e) {
  const mode = ((e && e.parameter && e.parameter.mode) || '').trim();
  const callback = ((e && e.parameter && e.parameter.callback) || '').trim();
  const sheetId = ((e && e.parameter && e.parameter.sheetId) || '').trim();

  if (!isAuthorized_(getRequestToken_(e))) {
    return asJsonp(callback, { ok: false, error: 'unauthorized' });
  }

  if (mode === 'pull_meta') {
    const values = PropertiesService.getScriptProperties().getProperties();
    const meta = heartbeatDirectory_(values);
    // Keep the control heartbeat fast. The display already publishes the
    // current page list in meta; scanning the spreadsheet here can block the
    // request long enough for the control page's JSONP timeout to expire.
    return asJsonp(callback, e.parameter.assist === '2'
      ? { ok: true, meta, assistProtocol: 2, pair: safeParseJson_(values[PAIR_KEY], null), serverNow: Date.now() }
      : { ok: true, meta: meta });
  }

  if (mode === 'pull_sheet_pages') {
    return asJsonp(callback, {
      ok: true,
      sheetPages: getLiveSheetPages_(sheetId)
    });
  }

  if (mode === 'pull_sheet_rows') {
    const sheetName = ((e && e.parameter && e.parameter.sheetName) || '').trim();
    const result = getSheetRows_(sheetId, sheetName);
    return asJsonp(callback, {
      ok: result.ok,
      rows: result.rows,
      error: result.error || ''
    });
  }

  if (mode === 'pull_command') {
    const lastId = ((e && e.parameter && e.parameter.lastId) || '').trim();
    const properties = PropertiesService.getScriptProperties();
    const current = safeParseJson_(properties.getProperty(KEY_CMD), null);
    // Multi-device controls must always receive the newest command.
    // Replaying history makes the display process stale commands one by one.
    const assist = readAssist_(properties, e.parameter);
    const reply = assist ? { ok: true, command: null, assist: assist } : { ok: true, command: null };
    if (e.parameter.protocol === '2') reply.serverNow = Date.now();
    const receivedAt = Number(current && current.serverReceivedAt || 0);
    if (!current || !current.id || current.id === lastId ||
        !receivedAt || Date.now() - receivedAt > COMMAND_MAX_AGE_MS) {
      return asJsonp(callback, reply);
    }
    reply.command = current;
    return asJsonp(callback, reply);
  }

  return asJsonp(callback, { ok: false, error: 'invalid mode' });
}

function doPost(e) {
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    const mode = (body.mode || '').trim();

    if (!isAuthorized_(body.token || '')) {
      return asJson({ ok: false, error: 'unauthorized' });
    }

    if (mode === 'push_meta') {
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(3000)) {
        return asJson({ ok: false, error: 'busy' });
      }

      try {
        if (body.sheetId) {
          const nextSheetId = normalizeSpreadsheetId_(body.sheetId);
          if (!isAllowedSpreadsheetId_(nextSheetId)) {
            return asJson({ ok: false, error: 'sheet id not allowed' });
          }
          PropertiesService.getScriptProperties().setProperty(KEY_SHEET_ID, nextSheetId);
        }
        return asJson(storeHeartbeat_(PropertiesService.getScriptProperties(), body.meta));
      } finally {
        lock.releaseLock();
      }
    }

    if (mode === 'push_pair') return asJson(storePair_(body.command));

    if (mode === 'push_command') {
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(3000)) {
        return asJson({ ok: false, error: 'busy' });
      }

      try {
        // Use server time so different device clocks cannot revive old clicks.
        const nextCommand = body.command && typeof body.command === 'object'
          ? Object.assign({}, body.command, { serverReceivedAt: Date.now() })
          : null;
        const properties = PropertiesService.getScriptProperties();
        const currentCommand = safeParseJson_(properties.getProperty(KEY_CMD), null);
        const history = safeParseJson_(properties.getProperty(KEY_CMD_HISTORY), []);

        // Retries from an older control device must never overwrite a newer
        // command that arrived after it. Command id is the retry identity.
        if (nextCommand && nextCommand.id && Array.isArray(history) && history.some(function(item) {
          return item && item.id === nextCommand.id;
        })) {
          return asJson({ ok: true, ignored: true, reason: 'duplicate command' });
        }

        if (!shouldStoreCommand_(currentCommand, nextCommand)) {
          return asJson({ ok: true, ignored: true, reason: 'duplicate or older command' });
        }

        properties.setProperty(KEY_CMD, JSON.stringify(nextCommand));
        appendCommandHistory_(properties, nextCommand);
        return asJson({ ok: true, ignored: false });
      } finally {
        lock.releaseLock();
      }
    }

    if (mode === 'set_sheet_id') {
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(3000)) {
        return asJson({ ok: false, error: 'busy' });
      }

      try {
        const nextSheetId = normalizeSpreadsheetId_(body.sheetId);
        if (!isAllowedSpreadsheetId_(nextSheetId)) {
          return asJson({ ok: false, error: 'sheet id not allowed' });
        }
        PropertiesService.getScriptProperties().setProperty(KEY_SHEET_ID, nextSheetId);
        return asJson({ ok: true });
      } finally {
        lock.releaseLock();
      }
    }

    return asJson({ ok: false, error: 'invalid mode' });
  } catch (err) {
    return asJson({ ok: false, error: String(err) });
  }
}

// KEY_META used to be the entire response. It now holds only the latest slot number;
// rebuild the wire representation on read, never duplicate pages/health in storage.
const SLOT_PREFIX = 'TV_DISPLAY_SLOT_V2_';
const CLAIM_MS = 90000;
function publicSnapshot_(slot, now) {
  if (!slot || !slot.snapshot) return null;
  const tv = Object.assign({}, slot.snapshot);
  if (slot.otherUntil >= now) tv.assistConflict = true;
  if (tv.assistConflict || !(now - slot.seen <= CLAIM_MS) || tv.health?.online !== true ||
      tv.assist?.v !== 2 || tv.assist.instance !== slot.owner) delete tv.assist;
  tv.assistSeenAt = slot.seen || 0;
  return tv;
}

function heartbeatDirectory_(values) {
  const latest = safeParseJson_(values[KEY_META], null);
  if (!Number.isInteger(latest)) {
    // A pre-upgrade aggregate is useful to ordinary controls but cannot prove uniqueness.
    if (latest) {
      delete latest.assist;
      Object.values(latest.screens || {}).forEach(tv => { if (tv) delete tv.assist; });
    }
    return latest;
  }
  const screens = {}, now = Date.now();
  for (let n = 1; n <= 4; n++) {
    const tv = publicSnapshot_(safeParseJson_(values[SLOT_PREFIX + n], null), now);
    if (tv) screens[n] = tv;
  }
  return screens[latest] ? Object.assign({}, screens[latest], {screens}) : null;
}

// Called under the same script lock as push_assist. Only two times are needed:
// newest online claim and expiry of the newest *different* claimant. Repeated
// beats from one owner never extend the other's lease, even with 3+ claimants.
function storeHeartbeat_(props, meta) {
  const snapshot = Object.assign({}, meta);
  const screen = Number(snapshot.wall?.screen ?? 1);
  if (!Number.isInteger(screen) || screen < 1 || screen > 4) return {ok:false, error:'invalid screen'};
  delete snapshot.screens; delete snapshot.assistConflict; delete snapshot.assistSeenAt;
  const key = SLOT_PREFIX + screen, now = Date.now(), writes = {};
  const marker = safeParseJson_(props.getProperty(KEY_META), null);
  let slot;
  if (Number.isInteger(marker)) slot = safeParseJson_(props.getProperty(key), null);
  else if (marker) {
    // Preserve old status. No trustworthy server lease history exists at upgrade:
    // quarantine previously occupied numbers for one window, including legacy TVs.
    for (let n = 1; n <= 4; n++) {
      const old = marker.screens?.[n] || (Number(marker.wall?.screen || 1) === n ? marker : null);
      const seed = old ? {snapshot:Object.assign({}, old), otherUntil:now + CLAIM_MS} : null;
      if (seed) delete seed.snapshot.screens;
      writes[SLOT_PREFIX + n] = JSON.stringify(seed);
      if (n === screen) slot = seed;
    }
  }
  slot = slot || {};
  if (snapshot.health?.online === true) {
    const id = snapshot.assist?.instance;
    const owner = typeof id === 'string' && /^[a-f0-9]{24}$/.test(id) ? id : 'legacy';
    if ((slot.owner && slot.owner !== owner) || (slot.seen && now - slot.seen > CLAIM_MS)) {
      slot.otherUntil = Math.max(slot.otherUntil || 0, slot.seen + CLAIM_MS);
      revokePairMember_(props, writes, screen);
    }
    slot.owner = owner; slot.seen = now;
  }
  if (!snapshot.health?.online || snapshot.assist?.managed !== screen) revokePairMember_(props, writes, screen);
  slot.snapshot = snapshot;
  writes[key] = JSON.stringify(slot);
  writes[KEY_META] = String(screen);
  props.setProperties(writes);
  return {ok:true};
}

// One server-owned session. Members are frozen on start and can only be revoked,
// never reassigned. Legacy polls and the ordinary command mailbox are separate.
const PAIR_KEY = 'TV_ASSIST_PAIR_V2';
const ASSIST_DELIVERY_MS = 15000;
function revokePairMember_(props, writes, screen) {
  if (screen !== 1 && screen !== 2) return;
  const pair = safeParseJson_(props.getProperty(PAIR_KEY), null);
  if (!pair?.members[screen-1]) return;
  pair.members[screen-1] = null;
  writes[PAIR_KEY] = JSON.stringify(pair);
}
function pairSlot_(props, n, now) {
  const tv = publicSnapshot_(safeParseJson_(props.getProperty(SLOT_PREFIX+n), null), now);
  return tv?.wall?.enabled && tv.wall.screens === 2 && tv.wall.screen === n && tv.assist?.managed === n &&
    tv.sheetId && typeof tv.assist.instance === 'string' && /^[a-f0-9]{24}$/.test(tv.assist.instance) ? tv : null;
}
function readAssist_(props, p) {
  if (p.protocol !== '2' || !/^[12]$/.test(p.assistScreen)) return null;
  const now = Date.now(), n = Number(p.assistScreen), pair = safeParseJson_(props.getProperty(PAIR_KEY), null);
  if (!pair || pair.id === p.lastAssist || !pair.members[n-1] || pair.members[n-1] !== p.instance ||
      now - pair.at >= ASSIST_DELIVERY_MS || (pair.op !== 'exit' && now >= pair.until) ||
      pairSlot_(props,n,now)?.assist.instance !== p.instance) return null;
  return {id:pair.id, op:pair.op, session:pair.session, screen:n, target:p.instance, at:pair.at,
    until:pair.until, sheet:pair.sheet, row:pair.row, hash:pair.hash, serverNow:now};
}
function storePair_(cmd) {
  const invalid = {ok:false,error:'pair unavailable'};
  if (!cmd || !['start','extend','exit'].includes(cmd.op) ||
      ![cmd.id,cmd.session].every(v => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v))) return invalid;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return invalid;
  try {
    const props = PropertiesService.getScriptProperties(), now = Date.now();
    if (!Number.isFinite(cmd.sentAt) || Math.abs(now-cmd.sentAt) >= ASSIST_DELIVERY_MS) return invalid;
    let pair = safeParseJson_(props.getProperty(PAIR_KEY), null);
    if (pair?.id === cmd.id) return {ok:true}; // opaque POST may have succeeded
    if ((pair?.id || '') !== cmd.previous) return invalid; // stale or concurrent controller
    const live = pair && pair.until > now && pair.op !== 'exit';
    if (cmd.op === 'start') {
      const slots = [1,2].map(n => pairSlot_(props,n,now));
      const members = slots.map(tv => tv?.assist.instance || null);
      if (live || cmd.id !== cmd.session || !slots.some(Boolean) ||
          (members[0] && members[0] === members[1]) || JSON.stringify(cmd.members) !== JSON.stringify(members) ||
          typeof cmd.sheet !== 'string' || !cmd.sheet || cmd.sheet.length > 100 ||
          !Number.isSafeInteger(cmd.row) || cmd.row < 0 || typeof cmd.hash !== 'string' || !/^[a-f0-9]{64}$/.test(cmd.hash) ||
          slots.some(tv => tv && (tv.assist.session || tv.sheetId !== cmd.sheetId || !tv.pages?.some(p => p.name === cmd.sheet)))) return invalid;
      pair = {session:cmd.id, members, sheet:cmd.sheet, row:cmd.row, hash:cmd.hash, until:now+60000};
    } else {
      if (!live || cmd.session !== pair.session) return invalid;
      if (cmd.op === 'extend') {
        // Never overwrite a start while another member can still pick it up.
        const reports = [1,2].map(n => pairSlot_(props,n,now)?.assist)
          .filter((a,i) => a && a.instance === pair.members[i]);
        if (!reports.some(a => a.session === pair.session) ||
            (now-pair.at < ASSIST_DELIVERY_MS && reports.some(a => a.last !== pair.id || a.result === 'checking'))) return invalid;
        pair.until += 60000;
      }
    }
    Object.assign(pair,{id:cmd.id, op:cmd.op, at:now});
    props.setProperty(PAIR_KEY, JSON.stringify(pair));
    return {ok:true};
  } finally { lock.releaseLock(); }
}

function withLiveSheetPages_(meta, sheetId) {
  const liveNames = getLiveSheetPages_(sheetId);
  if (!liveNames.length) return meta;

  const nextMeta = meta && typeof meta === 'object' ? meta : {};
  const currentPages = Array.isArray(nextMeta.pages) ? nextMeta.pages : [];
  const currentByName = {};

  currentPages.forEach(function(page) {
    if (page && page.name) currentByName[normalizeName_(page.name)] = page;
  });

  nextMeta.pages = liveNames.map(function(name, index) {
    const existing = currentByName[normalizeName_(name)] || {};
    return {
      index: index,
      name: name,
      subCategories: Array.isArray(existing.subCategories) ? existing.subCategories : [],
      activeSubIndex: Number(existing.activeSubIndex || 0),
      productCount: Number(existing.productCount || 0)
    };
  });

  if (Number(nextMeta.currentPageIndex || 0) >= nextMeta.pages.length) {
    nextMeta.currentPageIndex = 0;
  }

  nextMeta.updatedAt = nextMeta.updatedAt || Date.now();
  nextMeta.currentPageIndex = Number(nextMeta.currentPageIndex || 0);
  nextMeta.currentMotherSubIndex = Number(nextMeta.currentMotherSubIndex || 0);
  nextMeta.currentSubPageIndex = Number(nextMeta.currentSubPageIndex || 0);
  nextMeta.viewCount = Number(nextMeta.viewCount || 0);
  nextMeta.totalSubPages = Number(nextMeta.totalSubPages || 1);
  nextMeta.autoPlay = nextMeta.autoPlay && typeof nextMeta.autoPlay === 'object'
    ? { enabled: nextMeta.autoPlay.enabled === true }
    : { enabled: false };
  nextMeta.wall = nextMeta.wall || { mode: 'single', enabled: false };

  return nextMeta;
}

function getLiveSheetPages_(sheetId) {
  const spreadsheetId = getSpreadsheetId_(sheetId);
  if (!spreadsheetId) return [];

  const cache = CacheService.getScriptCache();
  const cacheKey = 'pages:' + spreadsheetId;
  const cached = cache.get(cacheKey);
  if (cached) {
    const cachedPages = safeParseJson_(cached, null);
    if (Array.isArray(cachedPages)) return cachedPages;
  }

  try {
    const pages = SpreadsheetApp
      .openById(spreadsheetId)
      .getSheets()
      .map(function(sheet) { return sheet.getName(); })
      .filter(function(name) { return isDisplaySheetName_(name); });
    try {
      cache.put(cacheKey, JSON.stringify(pages), GAS_CACHE_TTL_SECONDS);
    } catch (cacheErr) {}
    return pages;
  } catch (err) {
    return [];
  }
}

function getSheetRows_(sheetId, sheetName) {
  const spreadsheetId = getSpreadsheetId_(sheetId);
  if (!spreadsheetId) return { ok: false, rows: [], error: 'missing spreadsheet id' };
  if (!sheetName) return { ok: false, rows: [], error: 'missing sheet name' };

  const cache = CacheService.getScriptCache();
  const cacheKey = 'rows-v2:' + spreadsheetId + ':' + encodeURIComponent(sheetName);
  const cached = cache.get(cacheKey);
  if (cached) {
    const cachedRows = safeParseJson_(cached, null);
    if (Array.isArray(cachedRows)) return { ok: true, rows: cachedRows, error: '' };
  }

  try {
    const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    const sheet = spreadsheet.getSheetByName(sheetName);
    if (!sheet) return { ok: false, rows: [], error: 'sheet not found: ' + sheetName };

    const lastRow = sheet.getLastRow();
    if (!lastRow) return { ok: true, rows: [], error: '' };

    const maxCols = Math.min(Math.max(sheet.getLastColumn(), 1), 9);
    const result = {
      ok: true,
      rows: sheet.getRange(1, 1, lastRow, maxCols).getDisplayValues(),
      error: ''
    };
    try {
      cache.put(cacheKey, JSON.stringify(result.rows), GAS_CACHE_TTL_SECONDS);
    } catch (cacheErr) {}
    return result;
  } catch (err) {
    return { ok: false, rows: [], error: String(err) };
  }
}

function getSpreadsheetId_(sheetId) {
  const candidate = normalizeSpreadsheetId_(
    sheetId ||
    PropertiesService.getScriptProperties().getProperty(KEY_SHEET_ID) ||
    DEFAULT_SPREADSHEET_ID ||
    ''
  );

  return isAllowedSpreadsheetId_(candidate) ? candidate : '';
}

function normalizeSpreadsheetId_(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : raw;
}

function getRequestToken_(e) {
  return String((e && e.parameter && e.parameter.token) || '').trim();
}

function getConfiguredAuthToken_() {
  return String(PropertiesService.getScriptProperties().getProperty(KEY_AUTH_TOKEN) || '').trim();
}

function isAuthorized_(token) {
  const expected = getConfiguredAuthToken_();
  return Boolean(expected) && String(token || '').trim() === expected;
}

function getAllowedSpreadsheetIds_() {
  const raw = String(PropertiesService.getScriptProperties().getProperty(KEY_ALLOWED_SHEET_IDS) || '').trim();
  const configured = raw
    ? raw.split(',').map(normalizeSpreadsheetId_).filter(Boolean)
    : [];

  const fallback = normalizeSpreadsheetId_(
    PropertiesService.getScriptProperties().getProperty(KEY_SHEET_ID) ||
    DEFAULT_SPREADSHEET_ID ||
    ''
  );

  if (fallback && configured.indexOf(fallback) === -1) configured.push(fallback);
  return configured;
}

function isAllowedSpreadsheetId_(sheetId) {
  const normalized = normalizeSpreadsheetId_(sheetId);
  return Boolean(normalized) && getAllowedSpreadsheetIds_().indexOf(normalized) !== -1;
}

function normalizeName_(value) {
  return String(value || '').trim().toLowerCase();
}

function safeParseJson_(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (err) {
    return fallback;
  }
}

function getCommandCreatedAt_(command) {
  const createdAt = Number(command && (command.createdAt || command.sentAt || 0));
  return isFinite(createdAt) && createdAt > 0 ? createdAt : 0;
}

function shouldStoreCommand_(currentCommand, nextCommand) {
  if (!nextCommand || !nextCommand.action) return false;

  if (currentCommand && currentCommand.id && nextCommand.id && currentCommand.id === nextCommand.id) {
    return false;
  }
  // Arrival order on the server is authoritative. Client clocks can differ
  // across phones, PCs, and TVs, so createdAt must not reject a real click.
  return true;
}

function appendCommandHistory_(properties, command) {
  if (!command || !command.id) return;

  const history = safeParseJson_(
    properties.getProperty(KEY_CMD_HISTORY),
    []
  );
  const nextHistory = Array.isArray(history) ? history : [];

  if (!nextHistory.some(function(item) { return item && item.id === command.id; })) {
    nextHistory.push(command);
  }

  while (nextHistory.length > 30) nextHistory.shift();
  properties.setProperty(KEY_CMD_HISTORY, JSON.stringify(nextHistory));
}

function isDisplaySheetName_(name) {
  const normalized = normalizeName_(name);
  return Boolean(normalized) &&
    !/^_/.test(normalized) &&
    HIDDEN_SHEET_NAMES.indexOf(normalized) === -1;
}

function asJson(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function asJsonp(callback, obj) {
  const cb = callback || 'callback';
  const safeCb = cb.replace(/[^\w$.]/g, '');
  return ContentService
    .createTextOutput(`${safeCb}(${JSON.stringify(obj)});`)
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}
