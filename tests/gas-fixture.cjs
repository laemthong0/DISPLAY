// stdin/stdout only. Actual GAS handlers; replace Google services with local memory.
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..'), legacy = process.argv.includes('--legacy');
const source = legacy ? execFileSync('git',['show','3f15ad4:Code.gs'],{cwd:root,encoding:'utf8'}) : fs.readFileSync(path.join(root,'Code.gs'),'utf8');
const props = new Map([['TV_DISPLAY_AUTH_TOKEN','local-test']]);
const photos = n => 'https://catalog.invalid/' + n + '.svg';
const catalog = {'แม่ปุ๋ย':Array.from({length:26},(_,i)=>['ปุ๋ยเดิม '+i,'ยางเดิม','600','บาท','','แสดง','0-0-60','','']),
  'ตราทดสอบ':[['ชื่อสินค้า','รายละเอียด','ราคา','หน่วย','รูป','สถานะ','หมวดย่อย','ป้าย','ราคาลด'],
    ['15-15-15','ตราใบไม้ • ถุง 25 กก.','600','บาท',photos('leaf'),'แสดง','เม็ด','',''],
    ['15-15-15','ตราหัวช้าง • ถุง 50 กก.','920','บาท',photos('elephant'),'แสดง','เม็ด','','850'],
    ['15-15-15','ถุงลับ','100','บาท','','ซ่อน','','','']],
  'ราคาย่อ':[['ชื่อสินค้า','ราคา'],['ยิปซัม','350']], 'price':[['ห้ามเลือก','100']]};
const limit = 9 * 1024;
let peak = 0, rejected = 0, offset = 0;
function put(values) {
  for (const value of Object.values(values)) {
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes > limit) { rejected++; throw Error('property exceeds 9 KiB'); }
    peak = Math.max(peak, bytes);
  }
  for (const [k,v] of Object.entries(values)) props.set(k,v);
}
const svc = {Date:class extends Date { static now() { return Date.now() + offset; } },
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)??null,getProperties:()=>Object.fromEntries(props),
    setProperty:(k,v)=>put({[k]:v}),setProperties:put})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},CacheService:{getScriptCache:()=>({get:()=>null,put(){}})},
  SpreadsheetApp:{openById:()=>({getSheets:()=>Object.keys(catalog).map(name=>({getName:()=>name})),getSheetByName:name=>catalog[name] && ({
    getLastRow:()=>catalog[name].length,getLastColumn:()=>Math.max(...catalog[name].map(r=>r.length)),
    getRange:(_r,_c,_rows,cols)=>({getDisplayValues:()=>catalog[name].map(r=>Array.from({length:cols},(_,i)=>r[i]||''))})})})},
  ContentService:{MimeType:{JSON:'json',JAVASCRIPT:'js'},createTextOutput:text=>({setMimeType:()=>text})}};
vm.createContext(svc); vm.runInContext(source,svc);
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  try {
    const r=JSON.parse(line); let body;
    if (r.method==='editFixture') {catalog['ตราทดสอบ'][2][1]=r.detail; body='ok';}
    else if (r.method==='clock') { offset += r.advance; body='ok'; }
    else if (r.method==='quota') body={limit,peak,rejected};
    else if (r.method==='seedLegacy') {put({TV_DISPLAY_META_V1:JSON.stringify(r.meta)}); body='ok';}
    else if(r.method==='POST') body=svc.doPost({postData:{contents:r.body}});
    else body=svc.doGet({parameter:r.params});
    console.log(JSON.stringify({body}));
  } catch(e) {console.log(JSON.stringify({error:String(e)}));}
});
