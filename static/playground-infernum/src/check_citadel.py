"""Exercise the live P3 reference in Chromium and capture its review states."""

import argparse
import re
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
VARIANT = "p3-citadel-book"


def ready(page):
    expect(page.locator("#p3-map")).to_have_attribute("data-ready", "true", timeout=20000)


def map_data(page):
    return page.locator("#p3-map").evaluate("map => ({...map.dataset})")


def button(page, name):
    return page.locator(f"#p3-{name}")


def settings(page, section, open_book=True):
    if open_book:
        button(page, "book-button").click()
    button(page, "chapter-settings").click()
    button(page, f"settings-{section}").click()


def screenshot(page, name, capture):
    if capture:
        page.screenshot(path=ROOT / f"citadel-{name}.png", animations="disabled")


def desktop(browser, url, capture):
    page = browser.new_page(viewport={"width": 1400, "height": 850})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    start = time.perf_counter()
    page.goto(url)
    ready(page)
    cold = time.perf_counter() - start
    initial = map_data(page)
    assert initial["chunks"] == initial["generated"] == "9", initial
    assert initial["art"] == "renewed" and initial["routes"] == "16", initial
    screenshot(page, "map", capture)
    button(page, "book-button").click()
    expect(button(page, "book-dialog")).to_be_visible()
    screenshot(page, "book", capture)
    book_frame = map_data(page)
    page.mouse.move(105, 150)
    page.mouse.wheel(0, -422)
    assert map_data(page)["zoom"] == book_frame["zoom"]
    page.keyboard.press("Escape")
    expect(button(page, "book-dialog")).not_to_be_visible()
    expect(button(page, "book-button")).to_be_focused()

    button(page, "map").focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("B")
    settings(page, "interface", open_book=False)
    button(page, "pref-labels").select_option("all")
    page.keyboard.press("Escape")
    expect(button(page, "book-contents")).to_be_visible()
    page.keyboard.press("Escape")
    expect(button(page, "book-dialog")).not_to_be_visible()
    button(page, "mark-telegram").click()
    expect(button(page, "building-scroll")).to_have_attribute("data-selected", "telegram")
    button(page, "scroll-handle").click()
    expect(button(page, "building-scroll")).to_have_attribute("data-level", "2")
    button(page, "scroll-related").click()
    expect(button(page, "scroll-related")).to_have_attribute("aria-pressed", "true")
    expect(button(page, "map")).to_have_attribute("data-routes", "4")
    screenshot(page, "scroll", capture)
    button(page, "scroll-handle").click()
    expect(button(page, "building-scroll")).to_have_attribute("data-level", "3")
    screenshot(page, "details", capture)
    last_view=map_data(page)
    settings(page, "connections")
    button(page, "pref-wires").select_option("hidden")
    expect(button(page, "map")).to_have_attribute("data-routes", "0")
    button(page, "pref-wires").select_option("all")
    button(page, "settings-generation").click()
    screenshot(page, "generation", capture)
    button(page, "book-close").click()
    current=map_data(page)
    assert all(last_view[key] == current[key] for key in ("x", "y", "zoom", "selected", "disorder", "revision"))
    expect(button(page, "building-scroll")).to_have_attribute("data-level", "3")
    button(page, "scroll-district").click()
    expect(button(page, "map")).to_have_attribute("data-district", "telegram")
    button(page, "mark-collector").click()
    expect(button(page, "building-scroll")).to_have_attribute("data-selected", "collector")
    if not button(page, "scroll-district").is_visible():
        button(page, "scroll-handle").click()
    button(page, "scroll-district").click()
    expect(button(page, "map")).to_have_attribute("data-district", "collector")
    button(page, "book-button").click()
    expect(button(page, "book-dialog")).to_be_visible()
    button(page, "book-close").click()
    button(page, "district-up").click()
    button(page, "district-up").click()
    expect(button(page, "map")).to_have_attribute("data-district", "")
    button(page, "scroll-related").click()

    settings(page, "graphics")
    button(page, "pref-mapArt").select_option("classic")
    button(page, "pref-detail").select_option("low")
    if button(page, "pref-animations").is_checked():
        button(page, "pref-animations").uncheck()
    button(page, "book-close").click()
    ready(page)
    expect(button(page, "map")).to_have_attribute("data-art", "classic")
    screenshot(page, "classic", capture)
    start = time.perf_counter()
    page.reload()
    ready(page)
    warm = time.perf_counter() - start
    warm_data = map_data(page)
    assert warm_data["cacheHits"] == "9" and warm_data["generated"] == "0", warm_data
    assert warm_data["art"] == "classic"
    settings(page, "graphics")
    expect(button(page, "pref-detail")).to_have_value("low")
    expect(button(page, "pref-animations")).not_to_be_checked()
    button(page, "settings-interface").click()
    button(page, "pref-uiScale").press("End")
    button(page, "book-close").click()
    try:
        assert not errors, errors
    finally:
        page.close()
    return {"cold_s": round(cold, 3), "warm_s": round(warm, 3), "warm_map": warm_data}


def mobile(browser, url, capture):
    page = browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True,
                            device_scale_factor=1, reduced_motion="reduce")
    page.goto(url)
    ready(page)
    button(page, "book-button").tap()
    expect(button(page, "book-contents")).to_be_visible()
    expect(page.locator(".p3-title-leaf")).not_to_be_visible()
    screenshot(page, "mobile-book", capture)
    button(page, "chapter-settings").tap()
    button(page, "settings-interface").tap()
    control = button(page, "pref-uiScale")
    control.press("End")
    assert not page.locator("#p3-book-dialog").evaluate("e => e.scrollWidth > e.clientWidth+1")
    control.press("Home")
    button(page, "book-close").tap()
    button(page, "scroll-handle").tap()
    expect(button(page, "building-scroll")).to_have_attribute("data-level", "2")
    screenshot(page, "mobile-scroll", capture)
    page.close()


def comparison(browser, url):
    suffix = "&" if "?" in url else "?"
    page = browser.new_page(viewport={"width": 1000, "height": 650})
    page.goto(url + suffix + "layout=overloaded")
    ready(page)
    state = map_data(page)
    d = float(state["disorder"])
    assert d > 5, state
    expect(button(page, "offer")).to_be_visible()
    settings(page, "generation")
    threshold = button(page, "city-threshold")
    threshold.fill(str(d))
    button(page, "save-threshold").click()
    button(page, "book-close").click()
    expect(button(page, "offer")).not_to_be_visible()
    assert map_data(page)["revision"] == state["revision"]
    settings(page, "generation")
    threshold.fill("5")
    button(page, "save-threshold").click()
    button(page, "preview-rebuild").click()
    expect(button(page, "comparison")).to_be_visible(timeout=20000)
    button(page, "compare").click()
    button(page, "cancel").click()
    expect(button(page, "comparison")).not_to_be_visible()
    assert map_data(page)["revision"] == state["revision"]
    settings(page, "generation")
    button(page, "preview-rebuild").click()
    expect(button(page, "comparison")).to_be_visible(timeout=20000)
    button(page, "apply").click()
    expect(button(page, "map")).to_have_attribute("data-disorder", "0")
    settings(page, "generation")
    button(page, "undo-rebuild").click()
    expect(button(page, "map")).to_have_attribute("data-disorder", re.compile(f"^{int(d)}"))
    page.close()
    return d


def placement(browser, url, capture):
    page = browser.new_page(viewport={"width": 1400, "height": 850})
    page.goto(url)
    ready(page)
    before = map_data(page)
    button(page, "book-button").click()
    button(page, "chapter-construction").click()
    expect(button(page, "placement")).to_be_visible()
    expect(button(page, "map")).to_be_focused()
    for key in ["ArrowLeft"] * 4 + ["ArrowUp"] * 12:
        page.keyboard.press(key)
    expect(button(page, "place")).to_be_enabled()
    screenshot(page, "placement", capture)
    page.keyboard.press("Enter")
    expect(button(page, "map")).to_have_attribute("data-placement-revision", "1")
    expect(button(page, "building-scroll")).to_contain_text("Дозорный пост")
    ready(page)
    expanded = map_data(page)
    assert int(expanded["tiles"]) > int(before["tiles"]), expanded
    assert all(expanded[name] == before[name] for name in ("routes", "revision", "disorder"))
    screenshot(page, "revealed", capture)
    page.reload()
    ready(page)
    expect(button(page, "map")).to_have_attribute("data-placement-revision", "1")
    assert map_data(page)["tiles"] == expanded["tiles"]
    page.close()
    return {"start_tiles": before["tiles"], "after_placement": expanded["tiles"]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--capture", action="store_true")
    args = parser.parse_args()
    url = (ROOT / "citadel-book.html").as_uri()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        print(desktop(browser, url, args.capture))
        mobile(browser, url, args.capture)
        print(placement(browser, url, args.capture))
        print("D до пересборки:", comparison(browser, url))
        browser.close()


if __name__ == "__main__":
    main()
