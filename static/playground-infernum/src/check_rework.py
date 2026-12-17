"""Verify the standalone Ashen Citadel map with real Chromium input."""

import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
URL = (ROOT / "a-rework.html").as_uri()


def desktop(browser, screenshots):
    page = browser.new_page(viewport={"width": 1200, "height": 760})
    errors = []
    page.on("pageerror", lambda error: errors.append(error.message))
    page.goto(URL)
    page.locator("#mark-hermes").wait_for()
    page.evaluate("document.fonts.ready")
    page.wait_for_function(
        "performance.now() - started > 3100 && wires.some(w => w.response && wireStatus(w) === 'Передача')"
    )
    if screenshots:
        page.screenshot(path=ROOT / "a-rework.png")
    assert page.evaluate("nodes.length === 6 && wires.length === 9")
    assert page.evaluate("wires.some(w => !w.response && wireStatus(w) === 'Ошибка')")
    assert page.evaluate(
        """Array.from({length: 32}, (_, i) => i*881 + 120).every((testSeed) => {
            seed = testSeed;
            nodes = putBuildings();
            return nodes.length === 6 && makeWires().length === 9;
        })"""
    )
    page.reload()
    page.locator("#mark-hermes").wait_for()
    before = page.locator("#mark-hermes").bounding_box()
    page.mouse.move(260, 182)
    page.mouse.down()
    page.mouse.move(345, 210, steps=8)
    page.mouse.up()
    after = page.locator("#mark-hermes").bounding_box()
    assert after["x"] > before["x"] + 70
    page.locator("#center").click()
    page.locator("#zoom-in").click()
    assert page.evaluate("camera.zoom > 1")
    page.locator("#center").click()
    x, y = page.evaluate("screen(...iso([nodes.find(n=>n.id==='archive').u,nodes.find(n=>n.id==='archive').v]))")
    page.mouse.click(x, y)
    assert page.locator("#name").text_content() == "Архив хроник"
    assert page.locator("#details").is_visible()
    page.locator("#details button").click()
    assert page.evaluate("wires.filter(isShown).length === 2")
    page.locator("#details button").click()
    assert page.evaluate("wires.filter(isShown).length === 9")
    page.locator("[data-mode=idle]").click()
    assert page.evaluate("wires.every(w => wireStatus(w) !== 'Передача')")
    page.locator("[data-mode=fault]").click()
    assert page.evaluate("wires.filter(w => w.id === 'chats').every(w => wireStatus(w) === 'Ошибка')")
    x, y = page.evaluate("screen(...travel(wires.find(w => w.key === 'chats:response').points, .6))")
    page.mouse.move(x, y)
    assert page.locator("#hover").is_visible()
    page.mouse.click(x, y)
    assert "GET /api/chats/state" in page.locator("#details").text_content()
    page.locator("#menu-button").click()
    assert page.locator("#menu").is_visible()
    assert page.locator("#menu li").count() == 4
    page.locator("#open-graph").click()
    assert page.locator("#diagram svg path").count() == 9
    assert page.locator("#edges button").count() == 9
    page.locator("#edges button").first.click()
    assert not page.locator("#graph").is_visible()
    assert page.locator("#details").is_visible()
    page.keyboard.press("Escape")
    assert not page.locator("#details").is_visible()
    assert not errors, errors
    page.close()


def mobile(browser, output):
    page = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(error.message))
    page.goto(URL)
    page.locator("#mark-hermes").wait_for()
    session = page.context.new_cdp_session(page)
    original = page.locator("#mark-hermes").bounding_box()
    for action, positions in (
        ("touchStart", [(85,190), (235,190)]),
        ("touchMove", [(67,190), (266,190)]),
        ("touchEnd", []),
    ):
        session.send("Input.dispatchTouchEvent", {"type":action,"touchPoints":[
            {"x":x,"y":y,"id":i} for i,(x,y) in enumerate(positions)
        ]})
    assert page.evaluate("camera.zoom > 1.1")
    page.locator("#center").tap()
    for action, positions in (
        ("touchStart", [(145,190)]),
        ("touchMove", [(179,220)]),
        ("touchEnd", []),
    ):
        session.send("Input.dispatchTouchEvent", {"type":action,"touchPoints":[{"x":x,"y":y} for x,y in positions]})
    page.wait_for_function(f"document.querySelector('#mark-hermes').getBoundingClientRect().x > {original['x'] + 10}")
    page.locator("#center").tap()
    page.locator("#mark-hermes").tap()
    assert page.locator("#details").is_visible()
    page.locator("#handle").tap()
    assert not page.locator("#details").is_visible()
    handle = page.locator("#handle").bounding_box()
    x, y = round(handle["x"] + 65), round(handle["y"] + 25)
    for action, positions in (
        ("touchStart", [(x,y)]),
        ("touchMove", [(x,y-24)]),
        ("touchMove", [(x,y-58)]),
        ("touchEnd", []),
    ):
        session.send("Input.dispatchTouchEvent", {"type":action,"touchPoints":[{"x":sx,"y":sy} for sx,sy in positions]})
        page.wait_for_timeout(60)
    assert page.locator("#details").is_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.locator("#menu-button").tap()
    assert page.locator("#menu").is_visible()
    if output:
        page.screenshot(path=output / "ashen-mobile-menu.png")
    page.locator("#open-map").tap()
    if output:
        page.screenshot(path=output / "ashen-mobile-scroll.png")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    parser.add_argument("--mobile-output", type=Path)
    args = parser.parse_args()
    if args.mobile_output:
        args.mobile_output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch()
        desktop(chromium, args.write)
        mobile(chromium, args.mobile_output)
        chromium.close()
    print("Ashen Citadel render, traffic, 32 seeds, desktop and touch checks passed.")
