"""python tests/sales_browser.py — real pages and real GAS handlers; local fixtures only."""
import json, mimetypes, re, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, parse_qsl
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'tests/evidence'
ORIGIN = 'https://display.invalid'
GAS = 'https://script.google.com/macros/s/LOCAL_FIXTURE_ONLY/exec'
ASSETS = set('index.html control.html favicon.svg favicon.png apple-touch-icon.png showroom.css display-effects.css pack-fit.js holiday-garland.svg site.webmanifest version.json display-catalog.js sales-tv.js sales-control.js sales-assist.css'.split())
STATE = '''() => ({sheet:getSheetName(),category:currentMotherSubIndex,page:currentSubPageIndex,filter:productFilterQuery,play:autoPlayEnabled, title:document.querySelector('#heroTitle').textContent, counter:document.querySelector('#pageCounter').textContent})'''

def ok(msg): print('PASS', msg, flush=True)

class Rig:
    def __init__(self, browser, legacy=False):
        self.browser, self.errors, self.contexts, self.posts = browser, [], [], []
        self.gas = subprocess.Popen(['node',str(ROOT/'tests/gas-fixture.cjs')]+(['--legacy'] if legacy else []),cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf8')
    def call(self, **params):
        self.gas.stdin.write(json.dumps(params)+'\n'); self.gas.stdin.flush()
        result=json.loads(self.gas.stdout.readline()); assert 'error' not in result,result
        return result['body']
    def get(self, mode, **more):
        return json.loads(self.call(method='GET',params=dict(mode=mode,callback='cb',token='local-test',**more))[3:-2])
    def post(self, mode, **more):
        return json.loads(self.call(method='POST',body=json.dumps(dict(mode=mode,token='local-test',**more))))
    def directory(self): return self.get('pull_meta',assist='2')
    def page(self,file,size=(1280,720),query='',ref=None,mobile=False,clock_skew_ms=None):
        ctx=self.browser.new_context(viewport=dict(zip(('width','height'),size)),is_mobile=mobile,has_touch=mobile,service_workers='block',locale='th-TH')
        self.contexts.append(ctx)
        def route(r):
            url=urlsplit(r.request.url); name=url.path.strip('/')
            if r.request.url.split('?')[0]==GAS:
                if r.request.method=='POST':
                    body=r.request.post_data; self.posts.append(json.loads(body)); r.fulfill(body=self.call(method='POST',body=body),content_type='text/plain'); return
                r.fulfill(body=self.call(method='GET',params=dict(parse_qsl(url.query))),content_type='application/javascript');return
            if url.netloc=='display.invalid' and name=='display-config.js':
                r.fulfill(body='window.DISPLAY_CONFIG='+json.dumps(dict(controlWebAppUrl=GAS,controlAuthToken='local-test')),content_type='application/javascript');return
            if url.netloc=='display.invalid' and name in ASSETS:
                body=subprocess.check_output(['git','show',ref+':'+name],cwd=ROOT) if ref else (ROOT/name).read_bytes()
                r.fulfill(body=body,content_type=mimetypes.guess_type(name)[0] or 'application/octet-stream');return
            if url.netloc=='catalog.invalid' and name in ('elephant.svg','leaf.svg'):
                elephant=name=='elephant.svg';color='#42684d' if elephant else '#a29b3e';kg=50 if elephant else 25
                r.fulfill(content_type='image/svg+xml',body=f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150"><path d="M22 8h76l8 123-7 12H21l-7-12z" fill="{color}"/><path d="M24 14h72M21 134h78" stroke="white"/><text x="60" y="75" fill="white" text-anchor="middle" font-size="24">{kg} kg</text></svg>');return
            r.abort()
        ctx.route('**/*',route);page=ctx.new_page();page.on('pageerror',lambda e:self.errors.append(str(e)));page.set_default_timeout(16000)
        if clock_skew_ms is not None:
            page.clock.install(time=datetime.fromtimestamp(time.time()+clock_skew_ms/1000,timezone.utc))
        page.goto(ORIGIN+'/'+file+query,wait_until='domcontentloaded');return page
    def tv(self,n,**kwargs): return self.page('index.html',query=f'?wallMode=wall&screens=2&screen={n}&sync=0&wallItems=4',**kwargs)
    def close_page(self,page): self.contexts.remove(page.context);page.context.close()
    def __enter__(self):return self
    def __exit__(self,*exc):
        for ctx in self.contexts:ctx.close()
        self.gas.stdin.close();self.gas.wait(timeout=5)
        if not exc[0]: assert not self.errors,self.errors

def prepare(ctrl):
    ctrl.locator('#assistPanel summary').click();expect(ctrl.locator('#assistPanel select')).to_have_count(0)
    rows=ctrl.locator('#assistRows button');expect(rows).to_have_count(29)
    ctrl.fill('#assistQuery','(a+)+$');expect(rows).to_have_count(0)
    ctrl.fill('#assistQuery','ยิปซัม');expect(rows).to_contain_text('350')
    ctrl.fill('#assistQuery','๑๕๑๕๑๕');expect(rows).to_have_count(2);expect(rows.first).to_contain_text('25 กก.');expect(rows.last).to_contain_text('50 กก.')
    expect(ctrl.locator('#assistStart')).to_be_disabled();rows.last.click();expect(ctrl.locator('#assistStart')).to_be_enabled()

def fits(page,selectors):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    for selector in selectors:
        node=page.locator(selector);node.scroll_into_view_if_needed();box=node.bounding_box()
        assert box and box['x']>=-1 and box['x']+box['width']<=page.viewport_size['width']+1,(selector,box)
        assert node.evaluate('e=>{let r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}'),selector

def confirms(ctrl,text):
    for n in [1,2]:expect(ctrl.locator('#assistTV'+str(n))).to_have_text(text)

def run_pair(browser,mobile):
    label='mobile' if mobile else 'desktop'
    with Rig(browser) as rig:
        a,b=rig.tv(1),rig.tv(2); third=rig.page('index.html',query='?wall=1&screens=3&screen=3&sync=0')
        ctrl=rig.page('control.html',(390,844) if mobile else (1440,900),mobile=mobile)
        for t in (a,b):t.wait_for_function("productsCache['แม่ปุ๋ย']?.length===26 && SalesTV.pollReady")
        prepare(ctrl);confirms(ctrl,'พร้อม');fits(ctrl,['#assistTV1','#assistTV2','#assistRows button:last-child','#assistStart'])
        ctrl.locator('#assistPanel').screenshot(path=str(OUT/(label+'-picker.png')))
        a.evaluate("goToMainAndSub(0,1,0);setProductFilter('เดิม');goToMainAndSub(0,1,2)")
        b.evaluate('goToMainAndSub(1,0,0);setAutoPlay(true)')
        states=[p.evaluate(STATE) for p in (a,b,third)];assert states[0]['page']==2 and states[0]['category']==1 and states[0]['filter']=='เดิม' and not states[0]['play'] and states[1]['play'],states
        for p in (a,b):p.clock.install()
        ctrl.click('#assistStart');confirms(ctrl,'ยืนยันแสดงสินค้าแล้ว')
        pair=rig.directory()['pair'];assert pair['until']-pair['at']==60000
        for t in (a,b):
            expect(t.locator('#saleDetail')).to_have_text('ตราหัวช้าง • ถุง 50 กก.');expect(t.locator('#salePrice')).to_contain_text('850');expect(t.locator('#saleWas')).to_have_text('920')
            expect(t.locator('#salePhoto')).to_have_attribute('src',re.compile('elephant.svg$'));assert t.evaluate('SalesTV.heartbeat().deadline')==pair['until']
        assert third.evaluate(STATE)==states[2] and not third.locator('#saleDisplay').is_visible()
        fits(a,['#salePhoto','#saleName','#salePrice']);a.screenshot(path=str(OUT/(label+'-tv.png')))
        ok(f'{label}: one exact choice, two matching presentations, same GAS deadline, third unchanged; picker fits')
        if mobile:
            ctrl.click('#assistExit');confirms(ctrl,'ยืนยันคืนหน้าเดิมแล้ว');rig.close_page(ctrl)
        else:
            ctrl.click('#assistExtend');deadline=pair['until']+60000
            for t in (a,b):t.wait_for_function('d=>SalesTV.heartbeat().deadline===d',arg=deadline)
            confirms(ctrl,'ยืนยันแสดงสินค้าแล้ว');ctrl.locator('#assistPanel').screenshot(path=str(OUT/'pair-confirmed.png'));rig.close_page(ctrl)
            for t in (a,b):
                t.clock.fast_forward(61000);expect(t.locator('#saleDisplay')).to_be_visible()
                remaining=t.evaluate('SalesTV.heartbeat().remaining');t.clock.fast_forward(remaining-500);expect(t.locator('#saleDisplay')).to_be_visible();t.clock.fast_forward(600)
        for i,t in enumerate([a,b]):
            expect(t.locator('#saleDisplay')).to_be_hidden();assert t.evaluate(STATE)==states[i],(states[i],t.evaluate(STATE))
        a.clock.fast_forward(31000);assert a.evaluate(STATE)==states[0]
        b.clock.fast_forward(31000);b.wait_for_function('s=>getSheetName()!==s.sheet || currentSubPageIndex!==s.page || currentMotherSubIndex!==s.category',arg=states[1])
        ok(label+': '+('shared early end' if mobile else 'exact +60000ms; both expire at extended boundary with remote closed')+'; each previous page restored; stopped stays put, playing advances')

def offline(browser):
    with Rig(browser) as rig:
        a,b=rig.tv(1),rig.tv(2);ctrl=rig.page('control.html',(390,844),mobile=True);prepare(ctrl);confirms(ctrl,'พร้อม')
        # Real browser offline event + sever transport. Only GAS time advances to age the lease.
        b.context.set_offline(True);b.context.route(GAS+'*',lambda r:r.abort());b.wait_for_function('!navigator.onLine');
        rig.call(method='clock',advance=91000);a.evaluate('publishControlMeta(1,1)');expect(ctrl.locator('#assistTV2')).to_have_text('ไม่พบจอออนไลน์');expect(ctrl.locator('#assistTV1')).to_have_text('พร้อม')
        ctrl.fill('#assistQuery','หัวช้าง');ctrl.locator('#assistRows button').click();a.clock.install();ctrl.click('#assistStart')
        expect(ctrl.locator('#assistTV1')).to_have_text('ยืนยันแสดงสินค้าแล้ว');expect(ctrl.locator('#assistTV2')).to_have_text('ไม่พบจอออนไลน์');expect(b.locator('#saleDisplay')).to_be_hidden()
        cmd=rig.directory()['pair'];assert cmd['members']==[a.evaluate('SalesTV.instance'),None]
        ctrl.locator('#assistPanel').screenshot(path=str(OUT/'mobile-one-offline.png'))
        b.context.unroute(GAS+'*');b.context.set_offline(False);b.evaluate('publishControlMeta(1,1)');expect(ctrl.locator('#assistTV2')).to_have_text('ไม่ได้ร่วมรอบนี้')
        expect(b.locator('#saleDisplay')).to_be_hidden();assert 'assist' not in rig.get('pull_command',protocol='2',assistScreen='2',instance=b.evaluate('SalesTV.instance'))
        rig.close_page(ctrl);remaining=a.evaluate('SalesTV.heartbeat().remaining');assert 45000<remaining<=60000
        a.clock.fast_forward(remaining-400);expect(a.locator('#saleDisplay')).to_be_visible();a.clock.fast_forward(500);expect(a.locator('#saleDisplay')).to_be_hidden()
        ok('one offline: TV1 alone confirms, TV2 skipped even after reconnect; unextended 60s boundary without controller')

def recent_disconnect(browser):
    with Rig(browser) as rig:
        a,b=rig.tv(1),rig.tv(2);ctrl=rig.page('control.html');prepare(ctrl);confirms(ctrl,'พร้อม')
        b.context.route(GAS+'*',lambda r:r.abort());b.context.set_offline(True);b.wait_for_function('!navigator.onLine && !SalesTV.pollReady')
        ctrl.click('#assistStart');expect(ctrl.locator('#assistTV1')).to_have_text('ยืนยันแสดงสินค้าแล้ว');expect(ctrl.locator('#assistTV2')).to_have_text('รอจอยืนยัน')
        pair=rig.directory()['pair'];assert pair['members'][1]==b.evaluate('SalesTV.instance')
        b.context.unroute(GAS+'*');b.context.set_offline(False);b.wait_for_function('SalesTV.pollReady');assert rig.directory()['serverNow']-pair['at']<15000
        b.wait_for_timeout(1500);expect(b.locator('#saleDisplay')).to_be_hidden();assert not b.evaluate('SalesTV.heartbeat().session')
        ctrl.click('#assistExit');expect(a.locator('#saleDisplay')).to_be_hidden();ok('recent disconnect: fresh lease is not an acknowledgement; reconnect inside delivery window does not replay start')

def versions(browser):
    with Rig(browser,legacy=True) as rig:
        tv=rig.tv(1);ctrl=rig.page('control.html');ctrl.locator('#assistPanel summary').click();ctrl.wait_for_function('meta?.health?.online===true')
        expect(ctrl.locator('#assistStart')).to_be_disabled();ctrl.click('#btnAutoPlayOn');tv.wait_for_function('autoPlayEnabled');assert not any(r['mode']=='push_pair' for r in rig.posts)
        ok('old GAS: new controller cannot send a sale; ordinary playback still works')
    with Rig(browser) as rig:
        a,b=rig.tv(1),rig.tv(2,ref='32843dc');ctrl=rig.page('control.html');prepare(ctrl);expect(ctrl.locator('#assistTV2')).to_have_text('จอรุ่นเดิมหรือไม่รองรับ')
        rig.call(method='editFixture',detail='<script>alert(1)</script> ถุง 50 กก.');ctrl.click('#assistStart');expect(ctrl.locator('#assistTV1')).to_have_text('จอไม่รับคำสั่ง');expect(a.locator('#saleDisplay')).to_be_hidden();expect(b.locator('#saleDisplay')).to_be_hidden()
        ctrl.click('#assistExit');expect(ctrl.locator('#assistSession')).to_be_hidden();ctrl.click('#assistReload');row=ctrl.locator('#assistRows button').filter(has_text='<script>');expect(row).to_have_count(1);assert row.locator('script').count()==0
        assert ctrl.evaluate("DisplayCatalog.photo('file:///etc/passwd') === '' && DisplayCatalog.photo('https://catalog.invalid/ok') !== ''")
        old=rig.page('control.html',ref='32843dc');old.locator('#assistPanel summary').click();expect(old.locator('#assistStart')).to_be_disabled();old.click('#btnAutoPlayOn');a.wait_for_function('autoPlayEnabled');b.wait_for_function('autoPlayEnabled')
        ok('v25 TV skipped, old controller cannot single-target; ordinary play works; changed variant rejected, markup literal, unsafe image URL refused')

def guards(browser):
    with Rig(browser) as rig:
        t=rig.tv(1);t.wait_for_function("productsCache['แม่ปุ๋ย']?.length===26");sample=t.evaluate('''() => {data.sheetPages=[...DEFAULT_SHEET_PAGES];publishControlMeta(4,7);return JSON.parse(localStorage.getItem(CONTROL_META_KEY));}''')
    with Rig(browser) as rig:
        beats=[]
        for n in [1,2,3,4]:
            tv=json.loads(json.dumps(sample));tv['assist'].update(managed=n if n<=2 else 0,instance=str(n)*24);tv['wall']['screen']=n;beats.append(tv);assert rig.post('push_meta',meta=tv)['ok']
        d=rig.directory();legacy=rig.get('pull_meta');assert set(legacy)=={'ok','meta'} and legacy['meta']==d['meta'] and len(d['meta']['screens'])==4 and len(sample['pages'])==8
        size=len(json.dumps(legacy['meta'],ensure_ascii=False,separators=(',',':')).encode());quota=rig.call(method='quota');assert size>quota['limit']>=quota['peak'] and not quota['rejected']
        now=d['serverNow'];ids=['1'*24,'2'*24];sid='a'*24
        cmd=dict(id=sid,session=sid,op='start',members=ids,previous='',sentAt=now,sheetId=sample['sheetId'],row=0,sheet=sample['pages'][0]['name'],hash='0'*64)
        def send(**changes):return rig.post('push_pair',command=cmd|changes)['ok']
        def pull(n,who,**params):return rig.get('pull_command',protocol='2',assistScreen=str(n),instance=who,**params)
        for invalid in [dict(members=[ids[0],None]),dict(members=ids+['3'*24]),dict(members=ids[::-1]),dict(previous='b'*24),dict(row=-1),dict(sentAt=now-16000),dict(sheetId='wrong')]:assert not send(**invalid)
        assert send();assert not rig.post('push_assist',command=cmd)['ok'];assert 'assist' not in rig.get('pull_command',assistScreen='1',instance=ids[0]);assert 'assist' not in pull(3,'3'*24)
        assert 'assist' not in pull(1,ids[1]);assert 'assist' not in pull(1,ids[0],lastAssist=sid);assert pull(2,ids[1])['assist']['session']==sid
        beats[1]['assist'].update(session=sid,last=sid,result='ok');assert rig.post('push_meta',meta=beats[1])['ok']
        assert not send(id='b'*24,op='extend',previous=sid)  # TV1 still has its 15s start window
        rival=json.loads(json.dumps(beats[0]));rival['assist']['instance']='f'*24
        for beat in [rival,beats[0],{k:v for k,v in rival.items() if k!='assist'},beats[0]]:
            assert rig.post('push_meta',meta=beat)['ok'];assert rig.directory()['meta']['screens']['1']['assistConflict'];assert 'assist' not in pull(1,ids[0]);assert 'assist' not in pull(1,'f'*24)
        assert rig.directory()['pair']['members']==[None,ids[1]]
        ext=dict(id='b'*24,op='extend',previous=sid);assert send(**ext);deadline=rig.directory()['pair']['until'];assert send(**ext) and rig.directory()['pair']['until']==deadline
        assert not send(**(ext|dict(id='c'*24)));assert not send(**(ext|dict(previous='b'*24,id='c'*24,session='c'*24)));assert 'assist' not in pull(1,ids[0]);assert pull(2,ids[1])['assist']['until']==deadline
        rig.call(method='clock',advance=15001);assert 'assist' not in pull(2,ids[1]);rig.call(method='clock',advance=80000);assert rig.post('push_meta',meta=beats[0])['ok'];assert not rig.directory()['meta']['screens']['1'].get('assistConflict');assert 'assist' not in pull(1,ids[0])
        ok(f'GAS: fixed pair membership, old/third/wrong instance blocked; concurrent/stale revisions rejected, retry extends only once; conflict revokes member, no late delivery. Full four-slot status {size} bytes, max property {quota["peak"]}/9216')
    with Rig(browser) as rig:
        legacy={k:v for k,v in sample.items() if k!='assist'};baseline=dict(legacy,screens={'1':legacy});rig.call(method='seedLegacy',meta=baseline);assert rig.get('pull_meta')['meta']==baseline
        assert rig.post('push_meta',meta=beats[0])['ok'] and rig.directory()['meta']['screens']['1']['assistConflict'];rig.call(method='clock',advance=91000);assert rig.post('push_meta',meta=beats[0])['ok'];assert not rig.directory()['meta']['screens']['1'].get('assistConflict')
        try:rig.call(method='seedLegacy',meta={'pages':'ก'*3100})
        except AssertionError as e:assert 'property exceeds 9 KiB' in str(e)
        else:raise AssertionError('quota not enforced')
        ok('legacy storage migration quarantines occupied slots; UTF-8 quota enforced')
    with Rig(browser) as rig:
        a,b=rig.tv(1),rig.tv(2);ctrl=rig.page('control.html');prepare(ctrl)
        extra=rig.page('index.html');expect(ctrl.locator('#assistTV1')).to_have_text('เลขจอซ้ำ · ไม่ส่ง');assert extra.evaluate('SalesTV.managed()')==0
        ctrl.fill('#assistQuery','หัวช้าง');ctrl.locator('#assistRows button').click();ctrl.click('#assistStart');expect(ctrl.locator('#assistTV2')).to_have_text('ยืนยันแสดงสินค้าแล้ว');expect(a.locator('#saleDisplay')).to_be_hidden();expect(extra.locator('#saleDisplay')).to_be_hidden()
        ok('unassigned default page colliding with TV1: TV1 and extra page untouched; only TV2 confirms')

def main():
    OUT.mkdir(exist_ok=True);sys.stdout.reconfigure(encoding='utf-8')
    with sync_playwright() as p:
        b=p.chromium.launch(args=['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']);print('Chromium',b.version,'| local fulfill/abort only; SW blocked',flush=True)
        run_pair(b,False);run_pair(b,True);offline(b);recent_disconnect(b);versions(b);guards(b);b.close()
if __name__=='__main__':main()
