"""Run beside social-peek-v1.0.0.zip."""

import hashlib
import tempfile
import zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright

if not __debug__:
    raise SystemExit("Run without -O so checks are enabled")
version = "1.0.0"
expected = "89cd72c682a39e7e36a6047f9977eae1d578dbeabb1cf27a868d01acabadf393"
archive = Path(f"social-peek-v{version}.zip")
assert hashlib.sha256(archive.read_bytes()).hexdigest() == expected
print(version, expected)
log, errors, pending = [], [], []
viewer = "1"
delay = False


def inbox(uid):
    return {
        "viewer": {"pk": uid},
        "inbox": {
            "threads": [
                dict(
                    thread_id="123456789",
                    thread_title="Demo",
                    users=[
                        dict(
                            pk="7",
                            full_name="Demo",
                            profile_pic_url="https://example.invalid/avatar",
                        )
                    ],
                    items=[
                        dict(
                            item_type="text",
                            text="canary-" + uid,
                            item_id="4",
                            user_id="7",
                            timestamp=1700000000000000,
                        )
                    ],
                )
            ]
        },
    }


def route(r):
    q = r.request
    if q.resource_type == "document":
        return r.fulfill(
            content_type="text/html",
            body='<a id="chat" href="/direct/t/123456789/">Demo</a> <a id="story" href="/stories/highlights/123456789/">Highlight</a>',
        )
    log.append(q.url)
    if "canary-" in q.url + str(q.post_data):
        errors.append("message in request")
    if "/direct_v2/inbox/" in q.url:
        if delay:
            pending.append(r)
            return
        return r.fulfill(json=inbox(viewer))
    if "/reels_media/" in q.url:
        return r.fulfill(
            json={
                "reels_media": [
                    dict(
                        id=rid,
                        user=dict(pk="10001", username="demotest"),
                        items=[
                            dict(
                                id="A",
                                caption=rid + " first",
                                image_versions2=dict(
                                    candidates=[
                                        dict(url="https://example.invalid/photo")
                                    ]
                                ),
                            ),
                            dict(
                                id="B",
                                caption=rid + " second",
                                video_versions=[
                                    dict(url="https://example.invalid/video")
                                ],
                            ),
                        ],
                    )
                    for rid in ["10001", "highlight:123456789"]
                ]
            }
        )
    if "/api/graphql/" in q.url:
        return r.fulfill(
            json={
                "data": {
                    "unified_stories": {
                        "edges": [
                            {
                                "node": {
                                    "id": "44",
                                    "message": {"text": "Facebook caption"},
                                }
                            }
                        ]
                    }
                }
            }
        )
    if q.resource_type == "image":
        return r.abort()
    r.fulfill(json={})


with tempfile.TemporaryDirectory() as ext, sync_playwright() as pw:
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(ext)
    c = pw.chromium.launch_persistent_context(
        "",
        channel="chromium",
        headless=True,
        args=[
            f"--disable-extensions-except={ext}",
            f"--load-extension={ext}",
            "--disable-background-networking",
            "--host-resolver-rules=MAP * ~NOTFOUND",
        ],
    )
    print("Chromium", c.browser.version)
    c.route("https://**/*", route)
    p = c.pages[0]
    p.set_default_timeout(4500)
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.add_init_script("""window.observed=false;addEventListener('message',e=>{
      if(e.data?.type==='PEEK_RESULT' && JSON.stringify(e.data).includes('canary-')) window.observed=true
    })""")

    def account(uid):
        global viewer
        viewer = uid
        c.add_cookies(
            [dict(name="ds_user_id", value=uid, url="https://www.instagram.com")]
        )

    def visit(url):
        p.goto(url)
        p.wait_for_timeout(400)
        log.clear()

    def close():
        p.keyboard.press("Escape")
        p.locator("#mp-overlay").wait_for(state="detached")

    def chat(action="right"):
        log.clear()
        link = p.locator("#chat")
        if action == "hold":
            link.hover()
            p.mouse.down()
            p.wait_for_timeout(510)
            p.mouse.up()
        elif action == "alt":
            link.click(modifiers=["Alt"])
        else:
            link.click(button="right")
        p.locator("#mp-overlay").wait_for()

    def message(uid):
        p.locator("#mp-overlay").get_by_text("canary-" + uid, exact=True).wait_for()
        p.wait_for_timeout(180)

    def fetched():
        return any("/direct_v2/inbox/" in url for url in log)

    account("1")
    ig = "https://www.instagram.com/direct/inbox/"
    visit(ig)
    chat()
    message("1")
    assert fetched() and "https://example.invalid/avatar" in log
    assert p.evaluate("window.observed")
    print("PASS DM inbox, avatar request, same-page visibility confirmed")
    close()
    c.set_offline(True)
    chat("alt")
    message("1")
    assert not fetched()
    c.set_offline(False)
    close()
    chat("hold")
    message("1")
    assert not fetched()
    print("PASS right-click, Escape, Alt-click, offline cached text, long press")
    account("2")
    p.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    p.locator("#mp-overlay").wait_for(state="detached")
    chat()
    message("2")
    assert fetched() and "canary-1" not in p.locator("#mp-overlay").inner_text()
    close()
    p.evaluate("Date.now = ((now)=>()=>now()+31*60*1000)(Date.now)")
    chat()
    message("2")
    assert fetched()
    close()
    print("PASS account change and simulated 31-minute cache expiry")
    visit(ig)
    delay = True
    chat()
    p.wait_for_timeout(350)
    assert pending
    account("3")
    pending.pop().fulfill(json=inbox("2"))
    delay = False
    p.locator("#mp-overlay").wait_for(state="detached")
    chat()
    message("3")
    assert fetched()
    print("PASS delayed previous-account response discarded")
    close()
    for url, href in [
        (ig, "/stories/highlights/123456789/"),
        ("https://www.instagram.com/", "/stories/demotest/"),
        ("https://www.facebook.com/", "/stories/123456789/123456789/"),
        ("https://www.messenger.com/", "/t/123456789/"),
    ]:
        visit(url)
        p.locator("#story").evaluate("(a,h)=>a.href=h", href)
        p.locator("#story").click(button="right")
        p.locator("#mp-overlay").wait_for()
        p.wait_for_timeout(650)
        assert p.locator("#mp-overlay .mp-menu").is_visible()
        if "demotest" in href:
            assert any("topsearch" in u for u in log) and any(
                "reels_tray" in u for u in log
            )
        if "messenger" in url:
            assert version in p.locator("#mp-overlay a").first.get_attribute("href")
        close()
        print("PASS fallback UI", href)
    visit("https://www.instagram.com/")
    p.evaluate("fetch('/api/v1/feed/reels_media/').then(r=>r.json())")
    p.wait_for_timeout(350)
    for href, rid in [
        ("/stories/demotest/", "10001"),
        ("/stories/highlights/123456789/", "highlight:123456789"),
    ]:
        p.locator("#story").evaluate("(a,h)=>a.href=h", href)
        p.locator("#story").click(button="right")
        p.get_by_text(rid + " first", exact=True).wait_for()
        assert (
            p.locator("#mp-overlay img.mp-story-media")
            .get_attribute("src")
            .endswith("/photo")
        )
        p.locator(".mp-next").click()
        p.get_by_text(rid + " second", exact=True).wait_for()
        assert p.locator("#mp-overlay video").get_attribute("src").endswith("/video")
        close()
    print("PASS Instagram story and Highlight image/video selection and navigation")
    visit("https://www.facebook.com/")
    p.evaluate(
        """() => { window.require=n=>n.endsWith('.graphql')?{params:{id:'123',name:'Demo'}}:null;
        document.querySelector('#story').href='/stories/123456789/123456789/' }"""
    )
    p.locator("#story").click(button="right")
    p.get_by_text("Facebook caption", exact=True).wait_for()
    close()
    print("PASS simulated Facebook GraphQL story caption")
    visit("https://www.messenger.com/")
    p.evaluate("""() => {
      window.require=n=>n==='I64'?{of_string:String}:null;
      const rows={threads:[{threadKey:'123456789',name:'Demo'}],messages:[{threadKey:'123456789',messageId:'5',text:'Messenger sample',senderId:'8',timestampMs:1700000000000}]};
      const store={tables:{messages:{}},isClosed:()=>false, runInTransaction: (fn,mode)=>{
        if(mode!=='readonly')throw Error('Expected read only');
        return fn({table:name=>({get:()=>rows[name]?.[0],entries:()=> (rows[name]||[]).entries()})})
      }};
      const link=document.querySelector('#story');
      link.href='/t/123456789/';
      document.body.__reactFiber$test={memoizedProps:{value:store}};
    }""")
    p.locator("#story").click(button="right")
    p.get_by_text("Messenger sample", exact=True).wait_for()
    close()
    print("PASS simulated Messenger read-only message preview")
    p.wait_for_timeout(250)
    popup = c.new_page()
    popup.goto("chrome://extensions/")
    item = popup.locator("extensions-item").filter(has_text="Social Peek").first
    extension_id = item.get_attribute("id")
    popup.goto("chrome-extension://" + extension_id + "/popup.html")
    popup.on("pageerror", lambda e: errors.append(str(e)))

    def stored():
        return popup.evaluate("chrome.storage.local.get(null)")

    saved = stored()
    assert saved["mpStats"]["totalPeeks"] == (15) and "canary" not in str(saved), saved
    report = popup.evaluate(
        """socialPeekReport({site:'instagram',checks:[{id:'http',ok:false},{id:'canary',ok:false}],warnings:[{code:'IG_STORY_GQL_ERR',message:'canary'}]})"""
    )
    assert (
        all(v in report for v in [version, "instagram", "http", "IG_STORY_GQL_ERR"])
        and "canary" not in report
    )
    p.evaluate(
        """window.postMessage({ns:'MESSENGER_PEEK_V1',dir:'MAIN_TO_UI',type:'STATS_EVENT',event:'blocked',platform:'canary'},location.origin)"""
    )
    p.wait_for_timeout(200)
    assert "canary" not in str(stored())
    print("PASS diagnostic filtering and counter field restrictions")
    for key in ["globalStealth", "globalStoryStealth"]:
        popup.locator("#" + key).evaluate("el=>el.click()")
    p.wait_for_timeout(400)
    log.clear()
    for detail in ["mark_thread_read", "storiesUpdateSeenState", "ordinary"]:
        p.evaluate(
            "body=>fetch('/test/'+body,{method:'POST',body}).then(r=>r.text())", detail
        )
    p.wait_for_timeout(350)
    assert log == ["https://www.messenger.com/test/ordinary"], log
    assert stored()["mpStats"]["totalSeenBlocked"] == 2
    popup.locator("#tabAnalytics").click()
    assert popup.locator("#dailyChart").is_visible()
    assert not errors, errors
    print(
        "PASS popup, totals, settings, analytics, synthetic chat/story receipt filtering and ordinary request"
    )
    c.close()
