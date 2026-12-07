/* A POST is not a receipt: pair state comes from GAS, display status from each TV. */
const SalesControl = (() => {
  const el = id => document.getElementById(id), slots = [1,2];
  let directory = {}, pair = null, supported = false, offset = 0, refreshed = 0, pending, notice = '';
  let scope = '', generation = 0, catalog = [], chosen = null, limit = 50;
  const now = () => Date.now()+offset;
  const live = () => pair && pair.op !== 'exit' && pair.until > now();
  const fresh = () => supported && Date.now()-refreshed < 20000;
  function unavailable(n) {
    const tv = directory[n];
    if (!fresh()) return 'ยังยืนยันสถานะไม่ได้';
    if (!tv || !tv.health?.online || !tv.assistSeenAt || now()-tv.assistSeenAt > TV_HEARTBEAT_STALE_MS) return 'ไม่พบจอออนไลน์';
    if (tv.assistConflict) return 'เลขจอซ้ำ · ไม่ส่ง';
    if (tv.assist?.v !== 2) return 'จอรุ่นเดิมหรือไม่รองรับ';
    if (!tv.sheetId || tv.wall?.screen !== n || tv.wall?.screens !== 2 || !tv.wall?.enabled || tv.assist.managed !== n || !/^[a-f0-9]{24}$/.test(tv.assist.instance)) return 'ยังไม่ยืนยันเลขจอ';
    return '';
  }
  function status(n) {
    const problem = unavailable(n); if (problem) return problem;
    const a = directory[n].assist;
    if (!pair || (!live() && pair.op !== 'exit')) return a.session ? 'รอยืนยันการคืนหน้าเดิม' : 'พร้อม';
    if (pair.members[n-1] !== a.instance) return live() ? 'ไม่ได้ร่วมรอบนี้' : 'พร้อม';
    if (a.last === pair.id && a.result === 'rejected') return 'จอไม่รับคำสั่ง';
    if (a.last === pair.id && a.result === 'ok') {
      if (pair.op === 'exit' && !a.session) return 'ยืนยันคืนหน้าเดิมแล้ว';
      if (a.session === pair.session) return 'ยืนยันแสดงสินค้าแล้ว';
      if (!a.session) return 'ไม่ได้แสดงสินค้า';
    }
    return now()-pair.at >= 15000 ? 'ไม่ได้รับการยืนยัน' : 'รอจอยืนยัน';
  }
  const memberIds = () => slots.map(n => unavailable(n) ? null : directory[n].assist.instance);
  const sheets = tv => (tv.pages || []).map(p=>p.name).filter(n=>typeof n==='string' && n && !n.startsWith('_') && !['price','ปาล์มใหญ่'].includes(n.trim().toLowerCase()));
  function source() {
    const members = memberIds(), tvs = slots.filter(n=>members[n-1]).map(n=>directory[n]);
    if (!tvs.length || (members[0] && members[0] === members[1]) || tvs.some(tv=>tv.sheetId!==tvs[0].sheetId)) return null;
    return {members, sheetId:tvs[0].sheetId, sheets:[...new Set(sheets(tvs[0]))].filter(s=>tvs.every(tv=>sheets(tv).includes(s)))};
  }
  function update() {
    const src = el('assistPanel').open ? source() : null;
    const key = JSON.stringify(src), active = live();
    if (key !== scope) {scope = key; load(src);}
    if (pending && pair?.id === pending.id) { pending = null; notice = ''; }
    if (pending && Date.now()>pending.timeout) {pending=null;notice='ยังยืนยันคำสั่งไม่ได้ ตรวจสถานะก่อนส่งใหม่';}
    slots.forEach(n=>{const node=el('assistTV'+n), text=status(n); if(node.textContent!==text) node.textContent=text;});
    el('assistQuery').disabled = !src || active;
    el('assistReload').disabled = !src || active || !!pending;
    el('assistStart').hidden = !!active;
    el('assistStart').disabled = !chosen || !src || !!pending || slots.some(n=>!unavailable(n) && directory[n].assist.session);
    el('assistSession').hidden = !active;
    const reports = slots.filter(n => !unavailable(n) && directory[n].assist.instance === pair?.members[n-1]).map(n => directory[n].assist);
    const awaitingReceipt = pair && now()-pair.at < 15000 && reports.some(a => a.last !== pair.id || a.result === 'checking');
    el('assistExtend').disabled = !fresh() || !!pending || awaitingReceipt || !reports.some(a=>a.session===pair?.session);
    el('assistExit').disabled = !fresh() || !!pending;
    el('assistSessionLabel').textContent = active ? 'เวลาร่วม · เหลือ '+Math.ceil((pair.until-now())/1000)+' วินาที' : '';
    const message = pending ? 'ส่งคำสั่งแล้ว รอระบบยืนยัน…' : notice || (!supported ? 'รอระบบที่รองรับการแสดงสองจอ' : !src ? 'ยังไม่มีรายการสินค้าร่วมที่ยืนยันได้' : active ? 'แต่ละจอจะกลับหน้าเดิมเองเมื่อหมดเวลา' : src.members.includes(null) ? 'จอที่ไม่พร้อมจะข้ามรอบนี้ ไม่ส่งย้อนหลัง' : 'เลือกสินค้าหนึ่งรายการสำหรับทั้งสองจอ');
    if(el('assistStatus').textContent!==message) el('assistStatus').textContent=message;
  }
  function accept(res) {
    supported = res?.ok && res.assistProtocol === 2 && Number.isFinite(res.serverNow) && !!crypto.subtle;
    directory = supported ? res.meta?.screens || {} : {};
    if(supported) {offset=res.serverNow-Date.now();refreshed=Date.now();pair=res.pair;}
    update();
  }
  async function load(src) {
    const id=++generation; chosen=null; catalog=[]; limit=50; notice='';
    el('assistRows').replaceChildren(); el('assistMore').hidden=true; el('assistQuery').value='';
    el('assistCount').textContent=src ? 'กำลังโหลดสินค้า…' : 'ยังไม่มีรายการสินค้า';
    if(!src) return;
    const queue=[...src.sheets], items=[], missing=[];
    const worker=async()=>{while(queue.length && id===generation) {
      const sheet=queue.shift();
      try {const res=await runJsonp(getWebAppUrl(),{mode:'pull_sheet_rows',sheetId:src.sheetId,sheetName:sheet},12000);
        if(!res?.ok || !Array.isArray(res.rows)) throw Error();
        DisplayCatalog.parse(res.rows).forEach((item,row)=>items.push({item,sheet,row}));
      } catch {missing.push(sheet);}
    }};
    await Promise.all([worker(),worker()]); if(id!==generation) return;
    catalog=items.sort((a,b)=>a.sheet.localeCompare(b.sheet,'th') || a.row-b.row);
    if(missing.length) notice='โหลดหมวดไม่ได้: '+missing.join(', ');
    renderRows();update();
  }
  const searchable=s=>s.normalize('NFC').toLowerCase().replace(/[๐-๙]/g,c=>String('๐๑๒๓๔๕๖๗๘๙'.indexOf(c))).replace(/[\s-]/g,'');
  function renderRows() {
    const term=searchable(el('assistQuery').value.trim()), found=catalog.filter(({sheet,item})=>searchable([sheet,item.name,item.detail,item.subCategory].join(' ')).includes(term));
    const list=el('assistRows');list.replaceChildren();chosen=null;
    el('assistMore').hidden=found.length<=limit;
    el('assistCount').textContent=found.length ? found.length+' รายการ · '+(found.length>limit?'แสดง '+limit+' รายการแรก':'แตะเพื่อเลือก') : 'ไม่พบสินค้าที่ตรงกัน';
    for(const record of found.slice(0,limit)) {
      const {item,sheet}=record, row=document.createElement('button');row.type='button';row.className='assist-option';row.setAttribute('aria-pressed','false');
      const thumb=document.createElement('span');thumb.className='assist-thumb';thumb.textContent='ไม่มีรูป';
      const url=DisplayCatalog.photo(item.image);if(url){const img=new Image();img.alt='';img.loading='lazy';img.onerror=()=>thumb.textContent='ไม่มีรูป';img.src=url;thumb.replaceChildren(img);}
      const copy=document.createElement('span'),name=document.createElement('strong'),detail=document.createElement('span');name.textContent=item.name;
      detail.textContent=[sheet,item.subCategory,item.detail,item.price+' '+item.unit,DisplayCatalog.discount(item)?'ราคาพิเศษ '+DisplayCatalog.discount(item):''].filter(Boolean).join(' · ');
      copy.append(name,detail);row.append(thumb,copy);row.onclick=()=>{if(live() || pending) return;list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false');row.setAttribute('aria-pressed','true');chosen=record;notice='';update();};list.append(row);
    }
  }
  async function issue(op) {
    const src=source(), record=chosen, key=scope;
    if(pending || !fresh() || (op==='start' ? !src || !record || live() : !live())) return;
    const id=DisplayCatalog.nonce(),cmd={id,op,session:op==='start'?id:pair.session,previous:pair?.id || '',sentAt:now()};
    pending={id,timeout:Date.now()+17000};update();
    try {
      if(op==='start') Object.assign(cmd,{sheetId:src.sheetId,members:src.members,sheet:record.sheet,row:record.row,hash:await DisplayCatalog.fingerprint(src.sheetId,record.sheet,record.item)});
      if(pending?.id!==id || (op==='start' && scope!==key)) return;
      await fetch(getWebAppUrl(),{method:'POST',mode:'no-cors',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({mode:'push_pair',token:getControlAuthToken(),command:cmd})});
    } catch {if(pending?.id===id){pending=null;notice='ยังยืนยันการส่งไม่ได้ ตรวจสอบการเชื่อมต่อ';update();}}
  }
  el('assistMore').onclick=()=>{limit+=50;renderRows();update();};el('assistQuery').oninput=()=>{limit=50;renderRows();update();};
  el('assistReload').onclick=()=>{load(source());update();};
  for(const [id,op] of [['assistStart','start'],['assistExtend','extend'],['assistExit','exit']]) el(id).onclick=()=>issue(op);
  el('assistPanel').addEventListener('toggle',update);
  setInterval(update,1000);return {accept};
})();
