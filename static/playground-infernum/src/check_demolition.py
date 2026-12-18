"""Exercise P8 placement, confirmation, reload and migration from the P7 preview."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PREFIX = "workbench.infernum.adaptive.layout."


class QuietFiles(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def chapter(page, name):
    page.locator("#p3-book-button").click()
    page.locator(f"#p3-chapter-{name}").click()


def place(page):
    page.locator('[data-p5-site="watch"]').click()
    page.get_by_role("button", name="Поставить на карту").first.click()
    expect(page.locator("#p3-place")).to_be_enabled(timeout=20000)
    page.locator("#p3-place").click()
    expect(page.locator("#p3-map")).to_have_attribute("data-placement-revision", "1")


def read(page, key):
    return page.evaluate("key => localStorage.getItem(key)", PREFIX + key)


def demolition(page, tap):
    map_view = page.locator("#p3-map")
    handle = page.locator("#p3-scroll-handle")
    remove = page.locator("#p8-remove-building")
    dialog = page.locator("#p8-demolition-dialog")
    planned = page.locator("#p3-mark-planned-120-1")
    expect(map_view).to_have_attribute("data-selected", "planned-120-1")
    if not remove.is_visible():
        if tap:
            handle.tap()
        else:
            handle.press("End")
    expect(remove).to_be_visible()
    remove.tap() if tap else remove.press("Enter")
    expect(dialog).to_be_visible()
    expect(dialog.get_by_role("button", name="Отмена")).to_be_focused()
    if tap:
        dialog.get_by_role("button", name="Отмена").tap()
    else:
        page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(remove).to_be_focused()
    expect(planned).to_have_count(1)

    remove.tap() if tap else remove.press("Enter")
    confirm = page.locator("#p8-confirm-demolition")
    expect(confirm).to_be_visible()
    assert not dialog.evaluate("node => node.scrollWidth > node.clientWidth + 1")
    confirm.tap() if tap else confirm.press("Enter")
    expect(map_view).to_have_attribute("data-placement-revision", "2")
    expect(map_view).to_have_attribute("data-selected", "hermes")
    expect(remove).to_have_count(0)
    expect(planned).to_have_count(0)
    expect(page.locator("#p3-mark-hermes")).to_have_count(1)


def check_desktop(browser, base):
    context = browser.new_context(viewport={"width": 1320, "height": 860})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    p7 = base + "/citadel-operations.html"
    p8 = base + "/citadel-operations-p8.html"
    page.goto(p7 + "?chapter=construction")
    place(page)
    prior = read(page, "p3:frontier:120")
    assert prior
    expect(page.locator("#p3-map")).to_have_attribute("data-ready", "true", timeout=20000)
    page.wait_for_function("key => localStorage.getItem(key)", arg=PREFIX + "p3:cache:120", timeout=15000)

    page.goto(p8 + "?chapter=cityJournal")
    expect(page.locator("#p3-map")).to_have_attribute("data-placement-revision", "1")
    page.get_by_role("button", name="Показать на карте").click()
    demolition(page, False)
    assert read(page, "p3:frontier:120") == prior
    chapter(page, "cityJournal")
    expect(page.locator("#p5-city-dialog")).to_contain_text("Снесена постройка")
    expect(page.locator("#p5-city-dialog")).to_contain_text("Дозорный пост")
    page.reload()
    expect(page.locator("#p3-map")).to_have_attribute("data-placement-revision", "2", timeout=20000)
    expect(page.locator("#p5-city-dialog")).to_contain_text("Снесена постройка")
    expect(page.locator("#p3-mark-planned-120-1")).to_have_count(0)
    assert not errors, errors
    context.close()


def check_mobile(browser, base):
    context = browser.new_context(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True,
                                  reduced_motion="reduce")
    page = context.new_page()
    page.goto(base + "/citadel-operations-p8.html?chapter=construction")
    place(page)
    demolition(page, True)
    page.reload()
    expect(page.locator("#p3-map")).to_have_attribute("data-placement-revision", "2", timeout=20000)
    expect(page.locator("#p3-mark-planned-120-1")).to_have_count(0)
    context.close()


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietFiles, directory=ROOT)) as server:
        serving = Thread(target=server.serve_forever, daemon=True)
        serving.start()
        base = f"http://127.0.0.1:{server.server_port}"
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch()
                check_desktop(browser, base)
                check_mobile(browser, base)
                browser.close()
        finally:
            server.shutdown()
    print("INFERNUM P8 desktop and touch demolition checks passed.")


if __name__ == "__main__":
    main()
