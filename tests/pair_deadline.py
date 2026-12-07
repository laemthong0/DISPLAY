"""Offline asymmetric JSONP transport regression: python tests/pair_deadline.py"""
import json
import sys
import time
from datetime import datetime, timezone
from urllib.parse import parse_qsl, urlsplit
from sales_browser import GAS, STATE, Rig, confirms, expect, prepare, sync_playwright

# The fixture uses the host clock. Give each TV an intentionally different wall time.
SKEWS = (90000, -120000)
PROBE_MS = 250


def scenario(browser, side, extend=False, stale=False):
    with Rig(browser) as rig:
        tvs = [rig.tv(n, clock_skew_ms=skew) for n, skew in enumerate(SKEWS, 1)]
        ctrl = rig.page('control.html')
        prepare(ctrl)
        confirms(ctrl, 'พร้อม')
        tvs[1].evaluate('goToMainAndSub(1,0,0);setAutoPlay(true)')
        before = [tv.evaluate(STATE) for tv in tvs]
        if extend:
            ctrl.click('#assistStart')
            confirms(ctrl, 'ยืนยันแสดงสินค้าแล้ว')
            original = rig.directory()['pair']['until']

        # Hold exactly one real TV2 JSONP poll. Execute the actual doGet either
        # before or after the hold; never modify its timestamp, ID or payload.
        held = []
        def gate(route):
            params = dict(parse_qsl(urlsplit(route.request.url).query))
            if not held and params.get('mode') == 'pull_command':
                held.append((route, params))
            else:
                route.fallback()
        tvs[1].route(GAS+'*', gate)
        stop = time.monotonic()+5
        while not held and time.monotonic()<stop:
            ctrl.wait_for_timeout(20)
        route, params = held[0]
        ctrl.click('#assistExtend' if extend else '#assistStart')
        expect(ctrl.locator('#assistTV1')).to_have_text('ยืนยันแสดงสินค้าแล้ว')
        pair = rig.directory()['pair']
        assert pair['op'] == ('extend' if extend else 'start'), pair
        deadline = pair['until']
        assert deadline == (original if extend else pair['at']) + 60000
        def serve():
            body = rig.call(method='GET', params=params)
            assert json.loads(body[body.index('(')+1:-2])['assist']['id'] == pair['id']
            return body
        body = serve() if side == 'response' else None
        start = time.monotonic()
        ctrl.wait_for_timeout(15500 if stale else 5000)
        held_ms = round((time.monotonic()-start)*1000)
        route.fulfill(body=body or serve(), content_type='application/javascript')
        tvs[1].wait_for_function('!remoteControlPollInFlight')
        if stale:
            assert not tvs[1].locator('#saleDisplay').is_visible()
            assert tvs[1].evaluate('SalesTV.last') != pair['id']
            assert 'assist' not in rig.get('pull_command', **{k:v for k,v in params.items() if k not in ('mode','callback','token')})
            print(f'PASS stale response held {held_ms}ms: TV2 did not acknowledge or display; GAS did not redeliver.', flush=True)
            return
        confirms(ctrl, 'ยืนยันแสดงสินค้าแล้ว')
        for tv in tvs:
            tv.wait_for_function('d=>SalesTV.heartbeat().deadline===d',arg=deadline)
            expect(tv.locator('#saleDetail')).to_have_text('ตราหัวช้าง • ถุง 50 กก.')
            tv.evaluate('''() => {window.restoredAt=null;const el=document.querySelector('#saleDisplay');
                new MutationObserver(()=>{if(el.hidden && restoredAt===null) window.restoredAt=Date.now()})
                .observe(el,{attributes:true,attributeFilter:['hidden']})}''')
        rig.close_page(ctrl)
        for tv, skew in zip(tvs,SKEWS):
            tv.context.set_offline(True)
            tv.clock.pause_at(datetime.fromtimestamp((deadline-PROBE_MS+skew)/1000,timezone.utc))
        def probe(delta):
            clocks = [tv.evaluate('Date.now()')-skew for tv,skew in zip(tvs,SKEWS)]
            assert clocks == [deadline+delta]*2, (clocks,deadline,delta)
            return [tv.locator('#saleDisplay').is_visible() for tv in tvs]
        early = probe(-PROBE_MS)
        for tv in tvs:
            tv.clock.run_for(2*PROBE_MS)
        late = probe(PROBE_MS)
        print(f'{pair["op"]}, TV2 {side} hold={held_ms}ms, GAS deadline={deadline}; D-{PROBE_MS}ms visible={early}, D+{PROBE_MS}ms visible={late}',flush=True)
        assert early == [True,True] and late == [False,False]
        errors = [tv.evaluate('window.restoredAt')-skew-deadline for tv,skew in zip(tvs,SKEWS)]
        assert all(abs(error)<=PROBE_MS for error in errors),errors
        assert [tv.evaluate(STATE) for tv in tvs] == before
        print(f'PASS observed hide minus GAS deadline (ms) TV1={errors[0]:+.1f}, TV2={errors[1]:+.1f}; spread={abs(errors[1]-errors[0]):.1f}ms; independent states restored.',flush=True)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    with sync_playwright() as p:
        b=p.chromium.launch(args=['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'])
        print(f'Chromium {b.version}; local GAS only; fixed TV wall offsets {SKEWS}ms',flush=True)
        scenario(b,'request')
        scenario(b,'response',extend=True)
        scenario(b,'response',stale=True)
        b.close()
