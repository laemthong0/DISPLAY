"""Run from repo root: python tests/sales_browser.py. No HTTP server or network required."""
import json, mimetypes, subprocess, sys, re
from pathlib import Path
from urllib.parse import urlsplit, parse_qsl
from collections import Counter
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'tests' / 'evidence'
ORIGIN = 'https://display.invalid'
GAS = 'https://script.google.com/macros/s/LOCAL_FIXTURE_ONLY/exec'
ASSETS = {'index.html','control.html','favicon.svg','favicon.png','apple-touch-icon.png','showroom.css','display-effects.css','pack-fit.js','holiday-garland.svg','site.webmanifest','version.json','display-catalog.js','sales-tv.js','sales-control.js','sales-assist.css'}
STATE = '''() => ({sheet:getSheetName(),category:currentMotherSubIndex,page:currentSubPageIndex,filter:productFilterQuery,play:autoPlayEnabled, title:document.querySelector('#heroTitle').textContent, counter:document.querySelector('#pageCounter').textContent})'''

def ok(message): print('PASS',message,flush=True)

class Rig:
    def __init__(self, browser, legacy=False):
        self.browser, self.contexts, self.errors, self.calls = browser, [], [], Counter()
        self.gas = subprocess.Popen(['node',str(ROOT/'tests/gas-fixture.cjs')]+(['--legacy'] if legacy else []), cwd=ROOT,
                                    stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding='utf-8')
    def call(self, **r):
        self.gas.stdin.write(json.dumps(r)+'\n'); self.gas.stdin.flush()
        result = json.loads(self.gas.stdout.readline()); assert 'error' not in result, result
        return result['body']
    def page(self, file, size=(1280,720), old=False, query='', mobile=False):
        ctx = self.browser.new_context(viewport={'width':size[0],'height':size[1]},is_mobile=mobile,has_touch=mobile,
                                       service_workers='block', locale='th-TH')
        self.contexts.append(ctx)
        def route(r):
            req=r.request; url=urlsplit(req.url); params=dict(parse_qsl(url.query)); name=url.path.strip('/')
            if req.url.split('?')[0] == GAS:
                if req.method == 'POST':
                    body=req.post_data; self.calls[json.loads(body)['mode']]+=1
                    r.fulfill(body=self.call(method='POST',body=body),content_type='text/plain'); return
                self.calls[params.get('mode')]+=1
                r.fulfill(body=self.call(method='GET',params=params),content_type='application/javascript'); return
            if url.netloc == 'display.invalid' and name=='display-config.js':
                r.fulfill(content_type='application/javascript',body='window.DISPLAY_CONFIG='+json.dumps({'controlWebAppUrl':GAS,'controlAuthToken':'local-test'})); return
            if url.netloc == 'display.invalid' and name in ASSETS:
                body=subprocess.check_output(['git','show','3f15ad4:'+name],cwd=ROOT) if old else (ROOT/name).read_bytes()
                r.fulfill(body=body,content_type=mimetypes.guess_type(name)[0] or 'application/octet-stream'); return
            if url.netloc=='catalog.invalid':
                fill='#42684d' if name=='elephant.svg' else '#a29b3e'; weight='50' if name=='elephant.svg' else '25'
                r.fulfill(content_type='image/svg+xml',body=f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150"><path d="M22 8h76l8 123-7 12H21l-7-12z" fill="{fill}"/><path d="M24 14h72M21 134h78" stroke="white"/><text x="60" y="75" fill="white" text-anchor="middle" font-size="24">{weight} kg</text></svg>');return
            self.calls['blocked']+=1; r.abort() # including ALL third-party fonts, logos and fallback URLs
        ctx.route('**/*',route)
        page=ctx.new_page(); page.on('pageerror',lambda e:self.errors.append(str(e))); page.set_default_timeout(15000)
        page.goto(ORIGIN+'/'+file+query,wait_until='domcontentloaded');return page
    def close(self):
        for ctx in self.contexts: ctx.close()
        self.gas.stdin.close(); self.gas.wait(timeout=5)


def prepare(ctrl):
    ctrl.locator('#assistPanel summary').click()
    option=ctrl.locator('#assistTarget option').filter(has_text='จอ 2')
    expect(option).to_have_count(1); ctrl.select_option('#assistTarget',option.get_attribute('value'))
    expect(ctrl.locator('#assistRows button')).to_have_count(29)
    ctrl.fill('#assistQuery','(a+)+$');expect(ctrl.locator('#assistRows button')).to_have_count(0)
    ctrl.fill('#assistQuery','ยิปซัม');expect(ctrl.locator('#assistRows button')).to_contain_text('350')
    ctrl.fill('#assistQuery','๑๕๑๕๑๕'); rows=ctrl.locator('#assistRows button');expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text('25 กก.'); expect(rows.last).to_contain_text('50 กก.'); expect(ctrl.locator('#assistStart')).to_be_disabled()
    rows.last.click(); expect(ctrl.locator('#assistStart')).to_be_enabled()

def fits(page,ids):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'horizontal page overflow'
    for selector in ids:
        node=page.locator(selector); node.scroll_into_view_if_needed(); box=node.bounding_box(); width=page.viewport_size['width']
        assert box and box['width']>10 and box['x']>=-1 and box['x']+box['width']<=width+1, (selector,box)
        assert node.evaluate('e=>{let r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}'), 'covered: '+selector

def run_case(browser, mobile):
    rig=Rig(browser); label='mobile' if mobile else 'desktop'
    try:
        peer=rig.page('index.html',query='?wall=1&screens=3&screen=1&sync=0'); tv=rig.page('index.html',query='?wall=1&screens=3&screen=2&sync=0&wallItems=4');
        legacy=rig.page('index.html',old=True,query='?wall=1&screens=3&screen=3&sync=0');
        ctrl=rig.page('control.html',(390,844) if mobile else (1440,900),mobile=mobile)
        prepare(ctrl);expect(ctrl.locator('#assistTarget option')).to_have_count(3) # placeholder + two capable TVs
        fits(ctrl,['#assistTarget','#assistQuery','#assistRows button:last-child','#assistStart']);ctrl.locator('#assistPanel').screenshot(path=str(OUT/(label+'-picker.png')))
        ok(label+' picker: compact and 9-column rows, hidden excluded, Thai digits, 2 variants, 2 eligible TVs; target/controls fit')
        tv.wait_for_function("productsCache['แม่ปุ๋ย']?.length===26")
        # Use real navigation/filter/timer APIs to establish a non-default state. No assist helpers invoked.
        tv.evaluate("goToMainAndSub(0,1,0);setProductFilter('เดิม');goToMainAndSub(0,1,2)")
        if mobile: tv.evaluate('setAutoPlay(true)')
        before=tv.evaluate(STATE); assert before['category']==1 and before['page']==2 and before['filter']=='เดิม' and before['play']==mobile, before
        other=peer.evaluate(STATE); older=legacy.evaluate(STATE)
        tv.clock.install();ctrl.click('#assistStart');expect(tv.locator('#saleDisplay')).to_be_visible();expect(tv.locator('#saleDetail')).to_contain_text('ตราหัวช้าง • ถุง 50 กก.')
        expect(tv.locator('#salePrice')).to_contain_text('850');expect(tv.locator('#saleWas')).to_have_text('920');expect(tv.locator('#salePhoto')).to_have_attribute('src',re.compile('elephant.svg$'))
        fits(tv,['#salePhoto','#saleName','#salePrice']);tv.screenshot(path=str(OUT/(label+'-tv.png')))
        expect(ctrl.locator('#assistExtend')).to_be_enabled();assert peer.evaluate(STATE)==other and legacy.evaluate(STATE)==older
        assert not peer.locator('#saleDisplay').is_visible();ok(label+' selected TV alone presents exact 50 kg image/detail and discounted price; baseline TV unchanged')
        if mobile:
            ctrl.click('#assistExit');expect(tv.locator('#saleDisplay')).to_be_hidden();expect(ctrl.locator('#assistStatus')).to_contain_text('กลับสู่หน้าเดิม'); assert tv.evaluate(STATE)==before
            tv.clock.fast_forward(31000);tv.wait_for_function('currentSubPageIndex!==2 || currentMotherSubIndex!==1');ok('early exit restores playing page and timer actually advances')
        else:
            ctrl.click('#assistExtend');expect(ctrl.locator('#assistSessionLabel')).to_contain_text(re.compile(r'1\d\d วินาที'))
            ctrl.context.close(); rig.contexts.pop(); tv.clock.fast_forward(61000);expect(tv.locator('#saleDisplay')).to_be_visible();tv.clock.fast_forward(60000)
            expect(tv.locator('#saleDisplay')).to_be_hidden();assert tv.evaluate(STATE)==before;tv.clock.fast_forward(31000);assert tv.evaluate(STATE)==before
            ok('extended beyond original minute; controller closed; TV expires by 120s and stopped page/filter/category stay stopped')
        assert not rig.errors,rig.errors
    finally: rig.close()

def compatibility(browser):
    # Actual baseline GAS must not advertise assist, even with a new TV heartbeat.
    rig=Rig(browser,legacy=True)
    try:
        tv=rig.page('index.html'); remote=rig.page('control.html'); remote.locator('#assistPanel summary').click()
        remote.wait_for_function('meta?.health?.online===true');expect(remote.locator('#assistStart')).to_be_disabled();expect(remote.locator('#assistTarget option')).to_have_count(1)
        remote.click('#btnAutoPlayOn');tv.wait_for_function('autoPlayEnabled===true');assert not tv.locator('#saleDisplay').is_visible()
        assert rig.calls['push_assist']==0 and not rig.errors;ok('baseline GAS + new clients: no assist target, ordinary autoplay still works')
    finally: rig.close()
    rig=Rig(browser)
    try:
        tv=rig.page('index.html',query='?wall=1&screen=2&screens=2&sync=1'); remote=rig.page('control.html');prepare(remote)
        rig.call(method='editFixture',detail='เปลี่ยนขนาดถุง <b>50</b>')
        remote.click('#assistStart');expect(remote.locator('#assistStatus')).to_contain_text('จอไม่รับรายการนี้');expect(tv.locator('#saleDisplay')).to_be_hidden()
        ok('edited catalog row rejected, no fallback to another same-formula product')
        remote.click('#assistReload');row=remote.locator('#assistRows button').filter(has_text='เปลี่ยนขนาดถุง');row.click()
        expect(row.locator('b')).to_have_count(0)
        assert remote.evaluate("DisplayCatalog.photo('file:///etc/passwd') === '' && DisplayCatalog.photo('https://catalog.invalid/ok') !== ''")
        ok('markup in package detail is literal, non-web image URL refused, HTTPS image allowed')
        old=rig.page('control.html',old=True);old.click('#btnAutoPlayOn');tv.wait_for_function('autoPlayEnabled===true');ok('actual baseline controller -> new GAS -> new TV: legacy play command delivered')
        tv.clock.install();remote.click('#assistStart');expect(tv.locator('#saleDisplay')).to_be_visible();before=tv.evaluate(STATE)
        remote.context.close();rig.contexts.remove(remote.context);old.context.close();rig.contexts.remove(old.context)
        remaining=tv.evaluate('SalesTV.heartbeat().remaining');assert 55000<=remaining<=60000
        tv.clock.fast_forward(remaining-2500);expect(tv.locator('#saleDisplay')).to_be_visible();tv.clock.fast_forward(2600)
        expect(tv.locator('#saleDisplay')).to_be_hidden();assert tv.evaluate(STATE)==before;ok('unextended 60s expires on synchronized wall without either controller; original playing state restored')
        assert not rig.errors,rig.errors
    finally: rig.close()

def guards(browser):
    rig=Rig(browser)
    try:
        def post(mode, **fields):
            return json.loads(rig.call(method='POST',body=json.dumps(dict(mode=mode,token='local-test',**fields))))
        def pull(**fields):
            return json.loads(rig.call(method='GET',params=dict(mode='pull_command',token='local-test',callback='cb',**fields))[3:-2])
        target='a'*24; session='c'*24
        meta={'wall':{'screen':2},'sheetId':'fixture','assist':{'v':1,'instance':target,'session':''},'health':{'online':True},'pages':[]}
        cmd={'id':session,'session':session,'op':'start','target':target,'screen':2,'row':0,'sheet':'A','hash':'0'*64}
        post('push_meta',meta=meta);post('push_command',command={'id':'legacy','action':'prev'})
        for bad in [dict(target='b'*24),dict(screen=1),dict(row=-1)]:assert not post('push_assist',command=cmd|bad)['ok']
        assert post('push_assist',command=cmd)['ok'];assert 'assist' not in pull();assert pull()['command']['id']=='legacy'
        assert 'assist' not in pull(assistScreen='2',instance='b'*24);assert pull(assistScreen='2',instance=target)['assist']['session']==session
        assert 'assist' not in pull(assistScreen='2',instance=target,lastAssist=session)
        meta['assist']['session']=session;post('push_meta',meta=meta)
        assert not post('push_assist',command=cmd|dict(op='exit',id='e'*24,session='b'*24))['ok']
        assert post('push_assist',command=cmd|dict(op='extend',id='f'*24))['ok']
        meta['health']['online']=False;post('push_meta',meta=meta);assert not post('push_assist',command=cmd)['ok']
        remote=rig.page('control.html'); remote.locator('#assistPanel summary').click();expect(remote.locator('#assistStatus')).to_contain_text('ไม่พบจอออนไลน์');expect(remote.locator('#assistTarget')).to_be_disabled()
        meta['health']['online']=True;post('push_meta',meta=meta);remote.click('#btnReloadMeta');expect(remote.locator('#assistTarget')).to_be_enabled();remote.select_option('#assistTarget',target)
        # Freeze the last good directory and advance this controller only: no new remote heartbeat.
        remote.context.route(GAS+'*',lambda r:r.abort());remote.clock.install();remote.clock.fast_forward(91000)
        expect(remote.locator('#assistTarget')).to_be_disabled();assert remote.locator('#assistTarget').input_value()=='';expect(remote.locator('#assistExtend')).to_be_disabled()
        ok('target/session mismatch rejected, old poll shape and normal command preserved, duplicate not redelivered, offline/stale targets disabled')
    finally:rig.close()

def heartbeat_gates(browser):
    rig=Rig(browser)
    def post(mode, **fields):
        return json.loads(rig.call(method='POST',body=json.dumps(dict(mode=mode,token='local-test',**fields))))
    def get(mode, **fields):
        return json.loads(rig.call(method='GET',params=dict(mode=mode,token='local-test',callback='cb',**fields))[3:-2])
    def advance(ms): rig.call(method='clock',advance=ms)
    try:
        source=rig.page('index.html',query='?wall=1&screens=4&screen=1&sync=0')
        source.wait_for_function("productsCache['แม่ปุ๋ย']?.length===26")
        sample=source.evaluate('''() => { data.sheetPages=[...DEFAULT_SHEET_PAGES]; publishControlMeta(4,7);
          return JSON.parse(localStorage.getItem(CONTROL_META_KEY)); }''')
        source.context.close(); rig.contexts.clear(); rig.close(); rig=Rig(browser)
        # Four distinct publishers, full real page payload, defaults rather than the three fixture tabs.
        beats={}; session='f'*24
        for n in range(1,5):
            tv=json.loads(json.dumps(sample)); tv['wall']['screen']=n; tv['assist']['instance']=str(n)*24
            tv['health']['displayId']=tv['runtime']['displayId']='screen-'+str(n)
            tv['runtime']['displayLabel']=f'จอ {n}/4'; tv['currentSubPageIndex']=n-1
            if n==3: tv['assist'].update(session=session,remaining=58000,last=session,result='ok')
            beats[n]=tv
            assert post('push_meta',meta=tv)['ok']
        legacy=get('pull_meta'); directory=get('pull_meta',assist='1'); actual=legacy['meta']
        assert set(legacy)=={'ok','meta'} and actual==directory['meta'] and directory['assistProtocol']==1
        assert actual['wall']['screen']==4 and len(actual['screens'])==4 and len(sample['pages'])==8
        for n,tv in beats.items():
            stored=dict(actual['screens'][str(n)]); assert stored.pop('assistSeenAt')>0 and stored==tv
        compact=lambda obj:len(json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode('utf-8'))
        nbytes=compact(actual); quota=rig.call(method='quota'); assert nbytes>quota['limit']>=quota['peak'] and not quota['rejected']
        extend=dict(id='a'*24,op='extend',screen=3,target='3'*24,session=session)
        assert post('push_assist',command=extend)['ok']; assert get('pull_command',assistScreen='3',instance='3'*24)['assist']['id']==extend['id']
        old=rig.page('control.html',old=True); old.wait_for_function('Object.keys(meta?.screens || {}).length===4 && meta.pages.length===8')
        ok(f"quota: four full heartbeats, eight default Thai pages, active sale/extend; {nbytes:,} UTF-8 bytes on wire, largest property {quota['peak']:,}/{quota['limit']:,}; baseline controller reads all four")
        old.context.close();rig.contexts.clear()
        # A queued command must not be delivered once a second claimant appears.
        def start(n,target):
            return dict(id=session,session=session,op='start',screen=n,target=target,sheet='แม่ปุ๋ย',row=0,hash='0'*64)
        cmd=start(4,'4'*24); assert post('push_assist',command=cmd)['ok']
        remote=rig.page('control.html'); remote.locator('#assistPanel summary').click()
        remote.select_option('#assistTarget','4'*24); expect(remote.locator('#assistQuery')).to_be_enabled()
        second=json.loads(json.dumps(beats[4])); second['assist']['instance']='b'*24
        def disputed(meta):
            assert post('push_meta',meta=meta)['ok']; tv=get('pull_meta',assist='1')['meta']['screens']['4']
            assert tv['assistConflict'] and 'assist' not in tv
            for who in ['4'*24,'b'*24]:
                for op in ['start','extend','exit']:
                    assert not post('push_assist',command=start(4,who)|dict(op=op))['ok']
                assert 'assist' not in get('pull_command',assistScreen='4',instance=who)
        disputed(second); disputed(beats[4]); disputed(second)
        remote.click('#btnReloadMeta'); expect(remote.locator('#assistStatus')).to_contain_text('เลขจอซ้ำ')
        expect(remote.locator('#assistTarget option')).to_have_count(4);assert remote.locator('#assistTarget').input_value()==''
        expect(remote.locator('#assistStart')).to_be_disabled(); assert post('push_assist',command=start(2,'2'*24))['ok']
        ok('duplicate capable TVs on 4: selection cleared, both targets rejected in both write orders, queued command suppressed; other slots unaffected')
        # A third/legacy TV has no instance. Never let the next v1 beat mask it.
        legacy_tv={k:v for k,v in beats[4].items() if k!='assist'}; disputed(legacy_tv); advance(45000); disputed(second)
        advance(35000); disputed(second); advance(12000)
        tv=get('pull_meta',assist='1')['meta']['screens']['4']; assert tv['assist']['instance']=='b'*24 and 'assistConflict' not in tv
        remote.click('#btnReloadMeta'); remote.select_option('#assistTarget','b'*24)
        assert not post('push_assist',command=cmd)['ok']; recovered=start(4,'b'*24); assert post('push_assist',command=recovered)['ok']
        assert get('pull_command',assistScreen='4',instance='b'*24)['assist']['target']==recovered['target']
        ok('mixed version: legacy and two capable contenders; survivor selectable and receives exact command after other leases expire, former target rejected')
        assert not rig.errors,rig.errors
        rig.close();rig=Rig(browser)
        # Only one legacy TV and one capable TV: a fresh anonymous claim alone must block it.
        assert post('push_meta',meta=legacy_tv)['ok']; advance(60000)
        second['assist']['session']=session
        for heartbeat in [second,legacy_tv,second]:
            disputed(heartbeat)  # including extend/exit for this real, current session
        advance(45000);disputed(second)  # duplicate's renewed lease, not time since first conflict
        advance(46000);assert post('push_assist',command=extend|dict(screen=4,target='b'*24))['ok']
        ok('legacy-only rival: legacy-first, capable-first and repeated heartbeats block even current-session extend/exit; survivor recovers without restarting')
        rig.close();rig=Rig(browser)
        second['assist']['session']=''
        sibling=dict(legacy_tv,wall=dict(legacy_tv['wall'],screen=1))
        baseline=dict(legacy_tv,screens={'4':legacy_tv,'1':sibling});rig.call(method='seedLegacy',meta=baseline)
        assert get('pull_meta')['meta']==baseline
        assert post('push_meta',meta=second)['ok'] and not post('push_assist',command=recovered)['ok']
        assert post('push_meta',meta=beats[2])['ok']; assert set(get('pull_meta')['meta']['screens'])=={'1','2','4'}
        preserved=get('pull_meta')['meta']['screens']['1']; assert preserved.pop('assistConflict') and preserved==sibling
        advance(91000);assert post('push_meta',meta=second)['ok'] and post('push_assist',command=recovered)['ok']
        # Negative control: fewer than 9K characters, but too many UTF-8 bytes. Same fixture put() as GAS writes.
        try: rig.call(method='seedLegacy',meta={'pages':'ก'*3100})
        except AssertionError as err: assert 'property exceeds 9 KiB' in str(err)
        else: raise AssertionError('fixture accepted oversize property')
        assert rig.call(method='quota')['rejected']==1
        ok('migration: existing legacy status retained, occupied number quarantined then recovered; quota fixture rejects 3,100 Thai characters by encoded bytes')
        assert not rig.errors,rig.errors
    finally: rig.close()

def main():
    OUT.mkdir(exist_ok=True);sys.stdout.reconfigure(encoding='utf-8')
    with sync_playwright() as p:
        browser=p.chromium.launch(args=['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'])
        print('Chromium',browser.version,'; routing: fulfill or abort only',flush=True)
        run_case(browser,False);run_case(browser,True);compatibility(browser);guards(browser);heartbeat_gates(browser)
        browser.close()
if __name__=='__main__': main()
