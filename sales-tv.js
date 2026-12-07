/* Transient view only. Never store the sale or change the shop's autoplay preference. */
const SalesTV = (() => {
  const instance = DisplayCatalog.nonce(); // one running document, not just a wall slot
  const duration = 60000;
  let sale = null, last = '', result = '', generation = 0, timer;
  const publish = () => publishControlMeta(lastPublishedViewCount, lastPublishedTotalSubPages);
  function heartbeat() {
    return {v: crypto.subtle ? 1 : 0, instance, last, result, session: sale?.session || '',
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
  async function receive(cmd) {
    if (!cmd || cmd.screen !== WALL_CONFIG.screen || cmd.target !== instance || !cmd.id || cmd.id === last) return;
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
        if (item && hash === cmd.hash && data.sheetId === sheetId && data.sheetPages.includes(cmd.sheet) && WALL_CONFIG.screen === cmd.screen) {
          sale = {session: cmd.session, until: Date.now() + duration, before: {
            sheet: getSheetName(), page: currentSubPageIndex, sub: currentMotherSubIndex, filter: productFilterQuery, play: autoPlayEnabled
          }};
          stopPageTimer();
          show(cmd.sheet, item);
          checkTime();
          result = 'ok';
        }
      } catch { if (generation === token) result = 'rejected'; /* No verified row: never substitute another product. */ }
    } else if (sale && cmd.session === sale.session) {
      if (cmd.op === 'extend') { sale.until += duration; checkTime(); result = 'ok'; }
      if (cmd.op === 'exit') { result = 'ok'; restore(); }
    }
    publish();
  }
  window.addEventListener('pageshow', checkTime);
  document.addEventListener('visibilitychange', checkTime);
  return {heartbeat, receive, restore, instance, get last() { return last; }, get active() { return !!sale; }};
})();
