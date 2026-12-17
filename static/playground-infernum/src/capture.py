"""Verify the standalone prototypes in Chromium and capture comparable P0 images."""

import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
LETTERS = "abcd"
SIZE = {"width": 1200, "height": 760}


def desktop(browser, screenshots, output):
    page = browser.new_page(viewport=SIZE, reduced_motion="reduce")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    for letter in LETTERS:
        page.goto((ROOT / f"{letter}.html").as_uri() + "?seed=120")
        page.locator("#mark-hermes").wait_for()
        if screenshots:
            page.screenshot(path=output / f"{letter}.png")
        initial = page.locator("#mark-hermes").bounding_box()
        page.mouse.move(260, 440)
        page.mouse.down()
        page.mouse.move(360, 463, steps=5)
        page.mouse.up()
        moved = page.locator("#mark-hermes").bounding_box()
        assert moved["x"] - initial["x"] > 70, (letter, initial, moved)
        page.locator("#reset-camera").click()
        before_zoom = page.locator("#mark-models").bounding_box()["x"]
        page.locator("#zoom-in").click()
        assert page.locator("#mark-models").bounding_box()["x"] < before_zoom - 20, letter
        page.locator("#reset-camera").click()
        page.locator("#mark-archive").click()
        assert page.locator("#name").text_content() == "Архив хроник", letter
        assert page.locator("#details").is_visible(), letter
        if screenshots:
            page.screenshot(path=output / f"{letter}-scroll.png")
        page.locator("#replay").click()
        assert "Hermes → Архив" in page.locator("#activity").text_content(), letter
        page.keyboard.press("Escape")
        assert not page.locator("#details").is_visible(), letter
        initial_pixels = page.locator("#ground").evaluate("(canvas) => canvas.toDataURL()")
        page.locator("#open-menu").click()
        page.locator("#seed").fill("121")
        page.locator("#seed-form button").click()
        assert page.locator("#ground").evaluate("(canvas) => canvas.toDataURL()") != initial_pixels, letter
        page.locator("#open-menu").click()
        page.locator("#seed").fill("120")
        page.locator("#seed-form button").click()
        assert page.locator("#ground").evaluate("(canvas) => canvas.toDataURL()") == initial_pixels, letter
        page.goto((ROOT / f"{letter}-component.html").as_uri())
        page.locator("#state-select").select_option("Ошибка")
        assert page.locator("#state-label").text_content() == "Ошибка", letter
        assert page.locator("#number").text_content() == "0", letter
        page.locator("#toggle-details").click()
        assert not page.locator("#details").is_visible(), letter
    assert not errors, errors
    page.close()


def mobile(browser, output):
    page = browser.new_page(
        viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, reduced_motion="reduce",
    )
    session = page.context.new_cdp_session(page)
    for letter in LETTERS:
        page.goto((ROOT / f"{letter}.html").as_uri() + "?seed=120&viewport=mobile")
        page.locator("#mark-hermes").wait_for()
        before_drag = page.locator("#mark-hermes").bounding_box()["x"]
        for action, points in (
            ("touchStart", [{"x": 97, "y": 282}]),
            ("touchMove", [{"x": 158, "y": 302}]),
            ("touchEnd", []),
        ):
            session.send("Input.dispatchTouchEvent", {"type": action, "touchPoints": points})
        assert page.locator("#mark-hermes").bounding_box()["x"] > before_drag + 32, letter
        page.locator("#reset-camera").tap()
        before_pinch = page.locator("#mark-models").bounding_box()["x"]
        for action, points in (
            ("touchStart", [{"x": 146, "y": 284, "id": 0}, {"x": 240, "y": 284, "id": 1}]),
            ("touchMove", [{"x": 117, "y": 284, "id": 0}, {"x": 270, "y": 284, "id": 1}]),
            ("touchEnd", []),
        ):
            session.send("Input.dispatchTouchEvent", {"type": action, "touchPoints": points})
        assert page.locator("#mark-models").bounding_box()["x"] < before_pinch - 10, letter
        page.locator("#reset-camera").tap()
        page.locator("#mark-hermes").tap()
        assert page.locator("#details").is_visible(), letter
        page.locator("#toggle-details").tap()
        assert not page.locator("#details").is_visible(), letter
        handle = page.locator("#toggle-details").bounding_box()
        x, y = round(handle["x"] + 75), round(handle["y"] + 28)
        for action, points in (
            ("touchStart", [{"x": x, "y": y}]),
            ("touchMove", [{"x": x, "y": y - 51}]),
            ("touchEnd", []),
        ):
            session.send("Input.dispatchTouchEvent", {"type": action, "touchPoints": points})
        assert page.locator("#details").is_visible(), letter
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth"), letter
        page.screenshot(path=output / f"{letter}-mobile.png")
    page.close()


def compact(browser):
    page = browser.new_page(
        viewport={"width": 390, "height": 390}, has_touch=True, is_mobile=True, reduced_motion="reduce",
    )
    session = page.context.new_cdp_session(page)
    for letter in LETTERS:
        page.goto((ROOT / f"{letter}.html").as_uri() + "?seed=120")
        page.locator("#toggle-details").tap()
        panel = page.locator("#details").bounding_box()
        replay = page.locator("#replay").bounding_box()
        assert replay["y"] + replay["height"] > panel["y"] + panel["height"], letter
        x, y = round(panel["x"] + 75), round(panel["y"] + 100)
        for action, points in (
            ("touchStart", [{"x": x, "y": y}]),
            ("touchMove", [{"x": x, "y": y - 15}]),
            ("touchMove", [{"x": x, "y": y - 43}]),
            ("touchMove", [{"x": x, "y": y - 75}]),
            ("touchEnd", []),
        ):
            session.send("Input.dispatchTouchEvent", {"type": action, "touchPoints": points})
            page.wait_for_timeout(60)
        assert page.locator("#details").evaluate("(panel) => panel.scrollTop > 0"), letter
        page.locator("#replay").tap()
        assert "Hermes → Печи" in page.locator("#activity").text_content(), letter
    page.close()


def sandbox(browser):
    import base64

    encoded = base64.b64encode((ROOT / "a.html").read_bytes()).decode()
    page = browser.new_page(viewport=SIZE)
    page.set_content(
        f'<iframe id="preview" title="Прототип" width="1000" height="640" sandbox="allow-scripts" '
        f'src="data:text/html;base64,{encoded}"></iframe>'
    )
    frame = page.frame_locator("#preview")
    frame.locator("#mark-hermes").wait_for()
    page.evaluate(
        """() => {
            const preview = document.querySelector("#preview");
            window.capture = new Promise((resolve) => addEventListener("message", (event) => {
                if (event.source === preview.contentWindow && event.data.requestId === "test-capture") {
                    resolve(event.data.dataURL.length);
                }
            }));
            preview.contentWindow.postMessage({type: "playground.select", value: "telegram"}, "*");
            preview.contentWindow.postMessage({type: "playground.capture", requestId: "test-capture"}, "*");
        }"""
    )
    assert frame.locator("#name").text_content() == "Дозор Telegram"
    assert page.evaluate("window.capture") > 10000
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Refresh committed desktop captures.")
    parser.add_argument("--mobile-output", type=Path, help="Keep the temporary mobile captures here.")
    args = parser.parse_args()
    with TemporaryDirectory() as temps, sync_playwright() as playwright:
        output = args.mobile_output or Path(temps)
        output.mkdir(parents=True, exist_ok=True)
        browser = playwright.chromium.launch()
        desktop(browser, args.write, ROOT)
        mobile(browser, output)
        compact(browser)
        sandbox(browser)
        browser.close()
    print("INFERNUM A–D desktop + touch interactions, component states, deterministic seed and sandbox capture passed.")


if __name__ == "__main__":
    main()
