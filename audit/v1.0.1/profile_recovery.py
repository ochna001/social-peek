"""Run beside the v1.0.1 ZIP. Optionally include v1.0.0 for a comparison."""

from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile
import hashlib
import json
from playwright.sync_api import sync_playwright

if not __debug__:
    raise SystemExit("Run without -O")
origin = "https://www.instagram.com"
path = "/example.test/"
uid = "12345678"
user = {"username": "example.test", "pk": uid}
reel = {"user": user, "items": [{"caption": "Sample slide"}]}
old_digest = "89cd72c682a39e7e36a6047f9977eae1d578dbeabb1cf27a868d01acabadf393"
new_digest = "34cb9fbcd4acc1ae732078ab39a8126855a7bab1ba4528e903eb6ba798801d09"
cases = [
    "direct",
    "tray",
    "search",
    "cached",
    "navigation",
    "exact",
    "unknown",
    "ambiguous",
    "off_profile",
    "server_error",
    "closed",
    "switch",
    "left",
]


def page(data):
    return (
        '<script type="application/json">'
        + json.dumps(data)
        + '</script><button aria-label="Story by example.test, unseen">Story</button><script>document.querySelector("button").onclick=()=>window.opened=true</script>'
    )


def run(pw, version, digest):
    archive = Path(f"social-peek-v{version}.zip")
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest
    print("Testing", version)
    with TemporaryDirectory() as ext:
        with ZipFile(archive) as bundle:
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
        errors = []

        def respond(r):
            q = r.request
            endpoint = urlsplit(q.url).path
            if q.resource_type == "document":
                return r.fulfill(
                    content_type="text/html",
                    body=page({"profile_id": uid} if case == "direct" else {}),
                )
            if endpoint == path:
                log.append("profile")
                if case in ("closed", "switch", "left"):
                    pending.append(r)
                    return
                if case == "server_error":
                    return r.fulfill(status=503, body="")
                data = {"profile_id": uid}
                if case == "exact":
                    data = {"user": user}
                if case == "unknown":
                    data = {"user": {"username": "other", "id": "99999"}}
                if case == "ambiguous":
                    data = [{"profile_id": uid}, {"profile_id": "99999"}]
                return r.fulfill(content_type="text/html", body=page(data))
            if endpoint.endswith("reels_tray/"):
                log.append("tray")
                return r.fulfill(
                    json={
                        "tray": (
                            [reel]
                            if case == "cached"
                            else [{"user": user}] if case == "tray" else []
                        )
                    }
                )
            if "/search/" in endpoint:
                log.append("search")
                if case == "search":
                    return r.fulfill(json={"users": [user]})
                return r.fulfill(status=404, json={})
            if endpoint == "/graphql/query":
                log.append("slides")
                variables = json.loads(parse_qs(q.post_data)["variables"][0])
                if variables["reel_ids_arr"] != [uid]:
                    errors.append("wrong ID")
                return r.fulfill(json={"reels_media": [reel]})
            errors.append(endpoint)
            r.abort()

        c.route("https://**/*", respond)
        p = c.pages[0]
        p.set_default_timeout(4300)
        p.on("pageerror", lambda e: errors.append(str(e)))
        for case in cases if version == "1.0.1" else cases[:5]:
            log, pending = [], []
            p.goto(origin + (path if case == "direct" else "/"))
            if case not in ("direct", "off_profile"):
                p.evaluate("(path)=>history.pushState({},'',path)", path)
            p.evaluate(
                """()=>{window.require=n=>n.endsWith('.graphql')?{params:{name:'Test',id:'12'}}:null}"""
            )
            p.wait_for_timeout(250)
            p.locator("button").first.click(button="right")
            expected = {
                "direct": ["tray", "slides"],
                "tray": ["tray", "slides"],
                "cached": ["tray"],
                "search": ["tray", "search", "slides"],
            }.get(case)
            if expected is None:
                expected = ["tray", "search", "search"]
                if version == "1.0.1" and case != "off_profile":
                    expected.append("profile")
                    if case in ("navigation", "exact"):
                        expected.append("slides")
            if case in ("closed", "switch", "left"):
                for _ in range(30):
                    if pending:
                        break
                    p.wait_for_timeout(50)
                assert pending, log
                if case == "closed":
                    p.keyboard.press("Escape")
                if case == "switch":
                    p.evaluate("document.cookie='ds_user_id=99999; path=/'")
                if case == "left":
                    p.evaluate("history.pushState({},'', '/other/')")
                pending.pop().fulfill(
                    content_type="text/html", body=page({"profile_id": uid})
                )
                p.wait_for_timeout(400)
            else:
                success = "slides" in expected or case == "cached"
                p.locator("#mp-overlay").get_by_text(
                    "Sample slide" if success else "Thumbnail only", exact=False
                ).first.wait_for()
            assert log == expected, (case, log, expected)
            assert not errors and not p.evaluate("Boolean(window.opened)"), errors
            print("PASS", case, " ".join(log))
        c.close()


with sync_playwright() as pw:
    if Path("social-peek-v1.0.0.zip").exists():
        run(pw, "1.0.0", old_digest)
    run(pw, "1.0.1", new_digest)
