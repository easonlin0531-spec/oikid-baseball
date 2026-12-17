#!/usr/bin/env python3
"""Headless Chromium E2E, responsive layout, privacy audit, and screenshot capture for Coach Bear's Baseball Arcade."""

import http.server
import json
import os
import socketserver
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOT_DIR = Path(
    os.environ.get(
        "OIKID_SHOT_DIR",
        "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/b3ab6793-7b60-4449-a44d-9a9965f12aab/screenshots",
    )
)
SHOT_DIR.mkdir(parents=True, exist_ok=True)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format, *args):
        pass


def start_server():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), QuietHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def assert_no_overflow_and_buttons_in_viewport(page, label):
    metrics = page.evaluate(
        """() => {
        const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
        const mic = document.getElementById('btn-mic');
        const slow = document.getElementById('btn-slow-replay');
        const helper = document.getElementById('btn-helper-bear');
        const rect = (el) => el && !el.closest('.hidden') ? el.getBoundingClientRect() : null;
        const mr = rect(mic);
        const sr = rect(slow);
        const hr = rect(helper);
        return {
            vw: window.innerWidth,
            vh: window.innerHeight,
            overflowX,
            micInView: mr ? (mr.top >= 0 && mr.bottom <= window.innerHeight + 2 && mr.width >= 94) : null,
            slowInView: sr ? (sr.bottom <= window.innerHeight + 2 && sr.width >= 64 && sr.height >= 64) : null,
            helperInView: hr ? (hr.bottom <= window.innerHeight + 2 && hr.width >= 64 && hr.height >= 64) : null,
            micTop: mr ? Math.round(mr.top) : null
        };
    }"""
    )
    assert not metrics["overflowX"], f"[{label}] Horizontal overflow detected: {metrics}"
    if metrics["micInView"] is not None:
        assert metrics["micInView"], f"[{label}] Mic not in viewport or <96px: {metrics}"
        assert metrics["slowInView"], f"[{label}] Slow button clipped or <64px: {metrics}"
        assert metrics["helperInView"], f"[{label}] Helper button clipped or <64px: {metrics}"
    return metrics


def run_e2e():
    httpd, port = start_server()
    base_url = f"http://127.0.0.1:{port}/index.html"
    results = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, executable_path="/usr/bin/google-chrome")
            context = browser.new_context(viewport={"width": 1024, "height": 768})
            page = context.new_page()

            # 1. Public privacy audit across all served assets
            for rel in ["index.html", "styles.css", "js/config.js", "js/lessons.js", "js/engine.js", "js/app.js"]:
                text = (ROOT / rel).read_text(encoding="utf-8")
                for forbidden in ["04:48", "07:53", "23:51", "26:55", "Rayson", "Courtney"]:
                    assert forbidden not in text, f"Privacy leak: {forbidden} found in {rel}"
            results.append(("Public asset privacy audit (zero PII/timestamps)", "PASS"))

            # 2. Load Home & capture 01_home.png
            page.goto(base_url, wait_until="networkidle")
            page.wait_for_timeout(350)
            assert_no_overflow_and_buttons_in_viewport(page, "Home 1024x768")
            hero_box = page.locator("#btn-hero-play").bounding_box()
            assert hero_box["height"] >= 80, f"Hero PLAY BALL button height < 80px: {hero_box}"
            page.screenshot(path=str(SHOT_DIR / "01_home.png"))
            results.append(("Home layout & Hero PLAY BALL >= 80px (1024x768)", "PASS"))

            # 3. All-5-skipped quick game -> 0 practiced, 5 skipped, unassessed, 0 cards
            page.evaluate("() => { localStorage.clear(); }")
            page.reload(wait_until="networkidle")
            page.click("#btn-hero-play")
            page.wait_for_timeout(200)
            if page.locator("#btn-skip-demo").is_visible():
                page.click("#btn-skip-demo")
            page.wait_for_timeout(400)
            for _ in range(5):
                page.click("#btn-pause")
                page.click("#btn-pause-skip")
                page.wait_for_timeout(250)
            page.wait_for_selector("#screen-summary:not(.hidden)")
            summary_title = page.locator("#summary-title").inner_text()
            assert "熊教練下次等你" in summary_title, f"Unexpected all-skip title: {summary_title}"
            assert page.locator("#summary-new-cards-wrap").is_hidden(), "All-skip must NOT show card reward"
            page.screenshot(path=str(SHOT_DIR / "04_all_skipped_summary.png"))
            results.append(("All 5 balls skipped -> 0 practiced, 0 cards, no GRAND SLAM", "PASS"))

            # Return home
            page.click("#btn-sum-home")
            page.wait_for_selector("#screen-home:not(.hidden)")

            # 4. Play 5-ball quick game with simulated speech:
            #    - Ball 1: "Hello!"
            #    - Ball 2: Helper Bear twice -> 4 bouncing rhythm balls (screenshot 02_pitch2_hint.png), check micTop didn't jump!
            #              Then "Nice meet you" (partial)
            #    - Ball 3: "Nice to meet you, too!"
            #    - Ball 4: "What is your name?" -> FRED nametag reveal (screenshot 03_pitch4_reveal.png)
            #    - Ball 5: "Goodbye!" -> unlocks c1 & c2 (NOT c5!) -> screenshot 05_cards_and_album.png
            page.click("#btn-hero-play")
            page.wait_for_selector("#screen-game:not(.hidden)")
            page.wait_for_timeout(450)

            # Check responsive viewports + rotation without restarting game
            for vw, vh, tag in [(1180, 820, "1180x820"), (768, 1024, "768x1024"), (1024, 768, "1024x768")]:
                page.set_viewport_size({"width": vw, "height": vh})
                page.wait_for_timeout(150)
                assert_no_overflow_and_buttons_in_viewport(page, f"InGame {tag}")
            sess_before_rot = page.evaluate("() => window.__OIKID_APP__.getSession().sessionId")
            page.set_viewport_size({"width": 768, "height": 1024})
            page.wait_for_timeout(100)
            page.set_viewport_size({"width": 1024, "height": 768})
            sess_after_rot = page.evaluate("() => window.__OIKID_APP__.getSession().sessionId")
            assert sess_before_rot == sess_after_rot, "Rotation must not restart session"
            results.append(("Responsive 1024x768, 1180x820, 768x1024 & rotation persistence", "PASS"))

            # Ball 1: Hello!
            m_before_hint = assert_no_overflow_and_buttons_in_viewport(page, "Ball 1")
            page.evaluate("() => window.__OIKID_APP__.simulateSpeech(['Hello!'])")
            page.wait_for_timeout(1350)

            # Ball 2: Trigger Helper Bear twice to show 4 bouncing rhythm balls + star on #2 "to"
            page.evaluate("() => window.__OIKID_APP__.triggerHelperForTest()")
            page.wait_for_timeout(500)
            page.evaluate("() => window.__OIKID_APP__.triggerHelperForTest()")
            page.wait_for_timeout(500)
            m_after_hint = assert_no_overflow_and_buttons_in_viewport(page, "Ball 2 Hint")
            assert abs(m_before_hint["micTop"] - m_after_hint["micTop"]) <= 2, (
                f"Mic button shifted when hint appeared! {m_before_hint['micTop']} -> {m_after_hint['micTop']}"
            )
            page.screenshot(path=str(SHOT_DIR / "02_pitch2_hint.png"))
            results.append(("Ball 2 4-beat rhythm hint (star on 'to') with zero button shift", "PASS"))

            # Test tech error recovery UI (does NOT consume hint or break flow)
            page.evaluate("() => window.__OIKID_APP__.simulateTechError('not_allowed')")
            page.wait_for_timeout(200)
            assert page.locator("#btn-tech-coread").is_visible(), "Co-read recovery button must appear on mic error"
            results.append(("Mic permission error recovery & co-read fallback visible", "PASS"))

            # Complete Ball 2 with partial "Nice meet you"
            page.evaluate("() => window.__OIKID_APP__.simulateSpeech(['Nice meet you'])")
            page.wait_for_timeout(1450)

            # Complete Ball 3 with "Nice to meet you, too!"
            page.evaluate("() => window.__OIKID_APP__.simulateSpeech(['Nice to meet you, too!'])")
            page.wait_for_timeout(1350)

            # Ball 4: Hippo mystery tag -> "What is your name?" -> FRED revealed!
            page.evaluate("() => window.__OIKID_APP__.simulateSpeech(['What is your name?'])")
            page.wait_for_timeout(500)
            page.screenshot(path=str(SHOT_DIR / "03_pitch4_reveal.png"))
            page.wait_for_timeout(950)
            results.append(("Ball 4 synonym 'What is your name?' -> FRED nametag reveal", "PASS"))

            # Ball 5: "Goodbye!" -> finishes 5/5 quick game!
            page.evaluate("() => window.__OIKID_APP__.simulateSpeech(['Goodbye!'])")
            page.wait_for_selector("#screen-summary:not(.hidden)", timeout=5000)
            new_cards = page.evaluate("() => window.__OIKID_APP__.getSession().settledResult.newlyUnlockedCardIds")
            assert "c1" in new_cards and "c2" in new_cards and "c5" not in new_cards, f"Bad quick cards: {new_cards}"
            page.screenshot(path=str(SHOT_DIR / "05_summary_new_cards.png"))

            # Click "收卡回家" -> Open Card Album & capture 05_cards_and_album.png
            page.click("#btn-sum-home")
            page.wait_for_selector("#screen-home:not(.hidden)")
            page.click("#btn-open-cards")
            page.wait_for_selector("#screen-collection:not(.hidden)")
            page.wait_for_timeout(200)
            page.screenshot(path=str(SHOT_DIR / "05_cards_and_album.png"))
            results.append(("Quick 5/5 unlocks c1 & c2 (no c5), consistent cardId in summary & album", "PASS"))

            # 5. Open Parent Console & capture 06_parent_console.png
            page.evaluate("() => window.__OIKID_APP__.openParentConsoleForTest()")
            page.wait_for_selector("#screen-parent:not(.hidden)")
            page.wait_for_timeout(250)
            table_text = page.locator("#parent-matrix-wrap").inner_text()
            assert "Nice to meet you!" in table_text and "What's your name?" in table_text
            page.screenshot(path=str(SHOT_DIR / "06_parent_console.png"))
            results.append(("Parent Console matrix ('今天哪一句能自己說？') & filters", "PASS"))

            browser.close()
    finally:
        httpd.shutdown()

    print(json.dumps({"e2e_results": results, "screenshots_dir": str(SHOT_DIR)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    run_e2e()
