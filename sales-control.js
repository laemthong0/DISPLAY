/* The sale is confirmed only by a TV heartbeat, never by an opaque POST response. */
const SalesControl = (() => {
  const el = id => document.getElementById(id);
  let directory = [], clockOffset = 0, supported = false, loadId = 0, catalog = [], chosen = null;
  let visibleLimit = 50;
  let pending = null, notice = '', catalogScope = '', targetOptions = '';
  const targets = () => directory.filter(tv => !tv.assistConflict && tv.sheetId && tv.assist?.v === 1 && tv.health?.online === true &&
    /^[a-f0-9]{24}$/.test(tv.assist.instance) && Date.now() + clockOffset - tv.assistSeenAt <= TV_HEARTBEAT_STALE_MS);
  const target = () => targets().find(tv => tv.assist.instance === el('assistTarget').value);
  const searchable = s => String(s).normalize('NFC').toLowerCase().replace(/[๐-๙]/g,c => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(c))).replace(/[\s-]/g,'');
  function resetCatalog() {
    visibleLimit = 50; el('assistMore').hidden = true;
    loadId++; catalog = []; chosen = null; catalogScope = ''; el('assistRows').replaceChildren();
    el('assistCount').textContent = 'เลือกจอก่อนค้นสินค้า'; el('assistQuery').value = '';
  }
  function update() {
    const select = el('assistTarget'), list = targets();
    const options = JSON.stringify(list.map(tv => [tv.wall.screen, tv.assist.instance]));
    if (options !== targetOptions) {
      targetOptions = options;
      const previous = select.value;
      select.replaceChildren(new Option('เลือกจอที่ต้องการ', ''));
      list.forEach(tv => select.add(new Option('จอ ' + tv.wall.screen + (tv.wall.enabled ? ' / ' + tv.wall.screens : ' · จอหลัก'), tv.assist.instance)));
      select.value = list.some(tv => tv.assist.instance === previous) ? previous : '';
      if (previous && !select.value) { resetCatalog(); pending = null; notice = 'จอที่เลือกไม่พร้อมใช้งานแล้ว'; }
    }
    const tv = target(), state = tv?.assist;
    if (tv && catalogScope !== scope(tv)) load(tv);
    if (pending && state?.last === pending.id && state.result !== 'checking') {
      notice = state.result === 'ok' ? (pending.op === 'exit' ? 'จอกลับสู่หน้าเดิมแล้ว' : 'จอยืนยันคำสั่งแล้ว') : 'จอไม่รับรายการนี้ กรุณาโหลดรายการใหม่';
      pending = null;
    }
    if (pending && Date.now() > pending.timeout) { pending = null; notice = 'ยังไม่ได้รับการยืนยันจากจอ ตรวจสอบสถานะก่อนส่งใหม่'; }
    const active = Boolean(state?.session);
    select.disabled = !list.length || !!pending;
    el('assistQuery').disabled = !tv;
    el('assistReload').disabled = !tv || !!pending;
    el('assistStart').disabled = !tv || !chosen || active || !!pending;
    el('assistExtend').disabled = el('assistExit').disabled = !active || !!pending;
    el('assistSession').hidden = !active;
    el('assistStart').hidden = active;
    el('assistStart').textContent = tv ? 'แสดงบนจอ ' + tv.wall.screen + ' · 60 วินาที' : 'แสดงสินค้า 60 วินาที';
    el('assistSessionLabel').textContent = active ? 'จอ ' + tv.wall.screen + ' กำลังช่วยขาย · เหลือประมาณ ' + Math.max(0, Math.ceil((state.remaining - (Date.now()+clockOffset-tv.assistSeenAt))/1000)) + ' วินาที' : '';
    const message = pending ? 'ส่งคำสั่งแล้ว รอจอยืนยัน…' : notice || (!supported ? 'รอระบบและจอรุ่นที่รองรับ' : !list.length ? 'ไม่พบจอออนไลน์ที่รองรับโหมดช่วยขาย' : !tv ? 'เลือกเฉพาะจอที่อยู่หน้าลูกค้า' : 'เมื่อครบเวลา จอจะกลับสู่หน้าเดิมเอง');
    const disputed = directory.filter(tv => tv.assistConflict).map(tv => tv.wall.screen);
    const status = disputed.length ? message + ' · เลือกจอ ' + disputed.join(', ') + ' ไม่ได้: กรุณาตรวจเลขจอซ้ำหรือรอให้จอยืนยันเลขอีกครั้ง' : message;
    if (el('assistStatus').textContent !== status) el('assistStatus').textContent = status;
  }
  function accept(response) {
    supported = response?.ok && response.assistProtocol === 1 && !!crypto.subtle;
    directory = supported ? Object.values(response.meta?.screens || {}).filter(tv => tv?.wall) : [];
    if (supported) clockOffset = response.serverNow - Date.now();
    update();
  }
  const sheets = tv => [...new Set((tv.pages || []).map(p => p.name).filter(n => typeof n === 'string' && n && !n.startsWith('_') && !['price','ปาล์มใหญ่'].includes(n.trim().toLowerCase())))];
  const scope = tv => JSON.stringify([tv.assist.instance, tv.sheetId, sheets(tv)]);
  async function load(tv) {
    resetCatalog(); if (!tv) return;
    const id = loadId, queue = sheets(tv), items = [], missing = [];
    catalogScope = scope(tv);
    el('assistCount').textContent = 'กำลังโหลดสินค้า…';
    const worker = async () => {
      while (queue.length && id === loadId) {
        const sheet = queue.shift();
        try {
          const res = await runJsonp(getWebAppUrl(), {mode:'pull_sheet_rows', sheetId:tv.sheetId, sheetName:sheet}, 12000);
          if (!res?.ok || !Array.isArray(res.rows)) throw Error();
          DisplayCatalog.parse(res.rows).forEach((item,row) => items.push({sheet,row,item}));
        } catch { missing.push(sheet); }
      }
    };
    await Promise.all([worker(),worker()]);
    if (id !== loadId) return;
    catalog = items.sort((a,b) => a.sheet.localeCompare(b.sheet,'th') || a.row-b.row);
    notice = missing.length ? 'โหลดหมวดไม่ได้: ' + missing.join(', ') : '';
    renderRows(); update();
  }
  function renderRows() {
    const term = searchable(el('assistQuery').value.trim());
    const found = catalog.filter(({sheet,item}) => searchable([sheet,item.name,item.detail,item.subCategory].join(' ')).includes(term));
    const list = el('assistRows'); list.replaceChildren(); chosen = null;
    el('assistMore').hidden = found.length <= visibleLimit;
    el('assistCount').textContent = found.length ? found.length + ' รายการ' + (found.length > visibleLimit ? ' · แสดง ' + visibleLimit + ' รายการแรก' : ' · แตะเพื่อเลือก') : 'ไม่พบสินค้าที่ตรงกัน';
    for (const record of found.slice(0,visibleLimit)) {
      const {item,sheet} = record, row = document.createElement('button');
      row.type = 'button'; row.className = 'assist-option'; row.setAttribute('aria-pressed','false');
      const url = DisplayCatalog.photo(item.image);
      const thumb = document.createElement('span'); thumb.className = 'assist-thumb'; thumb.textContent = 'ไม่มีรูป';
      if (url) { const img = new Image(); img.alt = ''; img.loading = 'lazy'; img.onerror = () => thumb.textContent = 'ไม่มีรูป'; img.src = url; thumb.replaceChildren(img); }
      const copy = document.createElement('span'), name = document.createElement('strong'), detail = document.createElement('span');
      name.textContent = item.name; detail.textContent = [sheet,item.subCategory,item.detail,item.price + ' ' + item.unit,DisplayCatalog.discount(item) ? 'ราคาพิเศษ ' + DisplayCatalog.discount(item) : ''].filter(Boolean).join(' · ');
      copy.append(name,detail); row.append(thumb,copy);
      row.onclick = () => { list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false'); row.setAttribute('aria-pressed','true'); chosen = record; notice = ''; update(); };
      list.append(row);
    }
  }
  async function issue(op) {
    const tv = target(), record = chosen;
    if (!tv || pending || (op === 'start' ? !record || tv.assist.session : !tv.assist.session)) return;
    const id = DisplayCatalog.nonce(), cmd = {id, op, screen:tv.wall.screen, target:tv.assist.instance, session: op === 'start' ? id : tv.assist.session};
    pending = {id, op, timeout:Date.now()+30000}; update();
    try {
      if (op === 'start') Object.assign(cmd, {sheet:record.sheet, row:record.row, hash:await DisplayCatalog.fingerprint(tv.sheetId,record.sheet,record.item)});
      if (target()?.assist.instance !== cmd.target || pending?.id !== id) return;
      await fetch(getWebAppUrl(), {method:'POST', mode:'no-cors', keepalive:true, headers:{'Content-Type':'text/plain;charset=utf-8'},
        body:JSON.stringify({mode:'push_assist',token:getControlAuthToken(),command:cmd})});
    } catch { if (pending?.id === id) { pending = null; notice = 'ส่งคำสั่งไม่ได้ ตรวจสอบการเชื่อมต่อ'; update(); } }
  }
  el('assistTarget').onchange = () => { notice = ''; load(target()); update(); };
  el('assistMore').onclick = () => { visibleLimit += 50; renderRows(); update(); };
  el('assistQuery').oninput = () => { visibleLimit = 50; renderRows(); update(); };
  el('assistReload').onclick = () => { load(target()); update(); };
  for (const [id,op] of [['assistStart','start'],['assistExtend','extend'],['assistExit','exit']]) el(id).onclick = () => issue(op);
  setInterval(update,1000);
  return {accept};
})();
