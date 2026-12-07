/* Transient view only. Never store the sale or change the shop's autoplay preference. */
const SalesTV = (() => {
  const instance = DisplayCatalog.nonce(); // one running document, not just a wall slot
  let connectedAfter = Infinity, linkEpoch = 0;
  // Only explicitly assigned members of the two-TV wall. A default/clamped slot 1 is not identity.
  function managed() {
    const q = new URLSearchParams(location.search), n = WALL_CONFIG.screen;
    return WALL_CONFIG.enabled && WALL_CONFIG.screens === 2 && [1,2].includes(n) &&
      q.getAll('screen').length === 1 && q.get('screen') === String(n) && q.getAll('screens').length === 1 && q.get('screens') === '2' ? n : 0;
  }
  // GAS stamped each successful poll somewhere between local send and receipt.
  // Intersect recent bounds on (local - GAS); neither leg is assumed symmetric.
  const SAMPLE_WINDOW_MS = 30000, MAX_OFFSET_WIDTH_MS = 500;
  let clock = null;
  function sampleClock(serverNow, sent, received) {
    if (![serverNow,sent,received].every(Number.isFinite) || received < sent) { clock = null; return; }
    const lo = sent - serverNow, hi = received - serverNow;
    if (!clock || sent < clock.first || received - clock.first > SAMPLE_WINDOW_MS || lo > clock.hi || hi < clock.lo) {
      clock = {lo, hi, first:sent};
    } else {
      clock.lo = Math.max(clock.lo, lo);
      clock.hi = Math.min(clock.hi, hi);
    }
  }
  function disconnected() { clock = null; linkEpoch++; connectedAfter = Infinity; if (result === 'checking') {generation++;result='rejected';} }
  window.addEventListener('offline', disconnected);
  let sale = null, last = '', result = '', generation = 0, timer;
  const publish = () => publishControlMeta(lastPublishedViewCount, lastPublishedTotalSubPages);
  function heartbeat() {
    return {v: crypto.subtle ? 2 : 0, managed:managed(), instance, last, result, session: sale?.session || '', deadline:sale?.deadline || 0,
      remaining: sale ? Math.max(0, sale.until - Date.now()) : 0};
  }
  function restore() {
    generation++;
    if (result === 'checking') result = 'rejected';
    if (!sale) return;
    clearTimeout(timer);
    const before = sale.before;
    sale = null;
    $('saleDisplay').hidden = true;
    const index = data.sheetPages.indexOf(before.sheet);
    if (index >= 0) currentPageIndex = index;
    currentSubPageIndex = before.page;
    currentMotherSubIndex = before.sub;
    productFilterQuery = before.filter;
    autoPlayEnabled = before.play;
    holdWallSync(getPageDurationMs());
    render();
    restartPageTimer(true);
  }
  function checkTime() {
    clearTimeout(timer);
    if (!sale) return;
    if (Date.now() >= sale.until) { restore(); return; }
    timer = setTimeout(checkTime, sale.until - Date.now());
  }
  function show(sheet, item) {
    $('saleSheet').textContent = [sheet, item.subCategory].filter(Boolean).join(' · ');
    $('saleName').textContent = item.name;
    $('saleDetail').textContent = item.detail;
    const discount = getValidDiscountPrice(item);
    $('salePrice').textContent = [discount || item.price || 'สอบถามราคา', item.unit].filter(Boolean).join(' ');
    $('saleWas').textContent = discount && item.price ? item.price : '';
    const image = $('salePhoto'), url = DisplayCatalog.photo(item.image);
    image.hidden = !url;
    image.onerror = () => { image.hidden = true; };
    if (url) image.src = url; else image.removeAttribute('src');
    $('saleDisplay').hidden = false;
  }
  async function receive(cmd, requestedAt) {
    if (!cmd || !managed() || cmd.screen !== managed() || cmd.target !== instance || !cmd.id || cmd.id === last ||
        !Number.isFinite(cmd.until) || !Number.isFinite(cmd.serverNow) || !Number.isFinite(cmd.at)) return;
    // Admission still charges the entire command poll RTT and any catalog lookup.
    // The calibrated midpoint schedules restoration only; it cannot revive a stale delivery.
    const earliestEnd = requestedAt + (cmd.until - cmd.serverNow);
    const deliverBy = requestedAt + (cmd.at + 15000 - cmd.serverNow);
    if (!navigator.onLine || Date.now() >= deliverBy || (cmd.op !== 'exit' &&
        (cmd.at <= connectedAfter || earliestEnd <= Date.now() || !clock || clock.hi - clock.lo > MAX_OFFSET_WIDTH_MS))) return;
    const until = clock ? cmd.until + Math.round((clock.lo + clock.hi) / 2) : 0;
    checkTime();
    last = cmd.id;
    const token = ++generation;
    result = 'rejected';
    if (cmd.op === 'start' && !sale && cmd.id === cmd.session && data.sheetPages.includes(cmd.sheet)) {
      result = 'checking';
      const sheetId = data.sheetId;
      try {
        // Same GAS A:I / A:B contract as picker. Re-check after edits, hides or reordering.
        const rows = await fetchRowsFromRemote(sheetId, cmd.sheet);
        const item = rows && DisplayCatalog.parse(rows)[cmd.row];
        const hash = item && await DisplayCatalog.fingerprint(sheetId, cmd.sheet, item);
        if (generation !== token) return;
        result = 'rejected';
        if (item && hash === cmd.hash && data.sheetId === sheetId && data.sheetPages.includes(cmd.sheet) && managed() === cmd.screen && navigator.onLine && Date.now() < Math.min(deliverBy, earliestEnd, until)) {
          sale = {session: cmd.session, until, deadline:cmd.until, before: {
            sheet: getSheetName(), page: currentSubPageIndex, sub: currentMotherSubIndex, filter: productFilterQuery, play: autoPlayEnabled
          }};
          stopPageTimer();
          show(cmd.sheet, item);
          checkTime();
          result = 'ok';
        }
      } catch { if (generation === token) result = 'rejected'; /* No verified row: never substitute another product. */ }
    } else if (sale && cmd.session === sale.session) {
      if (cmd.op === 'extend' && cmd.until > sale.deadline) { sale.until = until; sale.deadline = cmd.until; checkTime(); result = 'ok'; }
      if (cmd.op === 'exit') { result = 'ok'; restore(); }
    }
    publish();
  }
  window.addEventListener('pageshow', checkTime);
  document.addEventListener('visibilitychange', checkTime);
  return {heartbeat, receive, restore, instance, managed, disconnected, sampleClock,
    get linkEpoch() { return linkEpoch; }, connected: serverNow => {if(Number.isFinite(serverNow)) connectedAfter = serverNow;}, get pollReady() { return Number.isFinite(connectedAfter); }, get last() { return last; }, get active() { return !!sale; }};
})();
