"""Verify the continued citadel and capture the review evidence in Chromium."""

import argparse
import re
import subprocess
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def screenshot(page, name, capture):
    if capture:
        page.screenshot(path=ROOT / f"operations-{name}.png", animations="disabled")


def chapter(frame, name):
    frame.locator("#p3-book-button").click()
    frame.locator("#p3-chapter-" + name).click()


def hierarchy(frame, page, capture):
    dialog = frame.locator("#p4-system")
    expect(dialog).to_be_visible(timeout=20000)
    graph = frame.locator("#p4-graph")
    expect(graph).to_be_visible()
    expect(graph).to_have_attribute("data-links", re.compile(r"[1-9]d*"))
    frame.locator("#p4-service").select_option("telegram")
    frame.locator("#p4-link-type").select_option("request")
    screenshot(page, "hierarchy", capture)
    frame.locator("#p4-go-service").click()
    expect(dialog).not_to_be_visible()
    expect(frame.locator("#p3-map")).to_have_attribute("data-selected", "telegram")


def construction(frame, page, capture):
    dialog = frame.locator("#p5-city-dialog")
    expect(dialog).to_be_visible()
    frame.locator('[data-p5-site="watch"]').click()
    expect(dialog.get_by_text("Проверенная площадка", exact=False)).to_be_visible(timeout=12000)
    screenshot(page, "construction", capture)
    dialog.get_by_role("button", name="Поставить на карту").first.click()
    expect(frame.locator("#p3-place")).to_be_enabled()
    frame.locator("#p3-place").click()
    expect(frame.locator("#p3-map")).to_have_attribute("data-placement-revision", "1")
    chapter(frame, "cityJournal")
    expect(dialog).to_contain_text("Дозорный пост")
    screenshot(page, "city-journal", capture)
    frame.locator("#p5-city-close").click()


def open_variant(context, base, key):
    page = context.new_page()
    page.goto(base + "/?app=playground&project=infernum&view=variants&variant=" + key)
    page.get_by_role("button", name="Открыть прототип", exact=True).click()
    return page, page.frame_locator("iframe.pg-iframe")


def local(browser, capture):
    context = browser.new_context(viewport={"width": 1400, "height": 850})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    uri = (ROOT / "citadel-operations.html").as_uri()
    page.goto(uri + "?chapter=hierarchy")
    hierarchy(page, page, capture)
    expect(page.locator("#p4-source")).to_have_attribute("data-source", "demo")
    chapter(page, "construction")
    construction(page, page, capture)
    chapter(page, "agents")
    expect(page.locator("#p5-city-dialog")).to_contain_text("Демонстрационные")
    screenshot(page, "agents", capture)
    page.reload()
    expect(page.locator("#p4-system")).to_be_visible(timeout=20000)
    page.locator("#p4-close").click()
    chapter(page, "cityJournal")
    expect(page.locator("#p5-city-dialog")).to_contain_text("Дозорный пост")
    assert not errors, errors
    context.close()

    portrait = browser.new_page(viewport={"width": 390, "height": 780}, is_mobile=True, has_touch=True,
                                reduced_motion="reduce")
    portrait.goto(uri + "?chapter=hierarchy")
    expect(portrait.locator("#p4-graph")).to_be_visible()
    assert not portrait.locator("#p4-system").evaluate("e => e.scrollWidth > e.clientWidth+1")
    screenshot(portrait, "mobile", capture)
    portrait.close()


def mounted(browser, base, container, state, capture):
    context = browser.new_context(viewport={"width": 1400, "height": 900})
    url = base + "/api/infernum/projection"
    assert context.request.get(url).status == 401
    key = subprocess.check_output(["docker", "exec", container, "cat", state + "/access-key"], text=True).strip()
    assert context.request.post(base + "/api/login", data={"key": key}).ok
    del key
    assert context.request.get(base + "/api/feed").ok
    snapshot = context.request.get(url)
    assert snapshot.ok
    assert snapshot.json()["runtimeState"]["edges"]["feed-request"]["requests"] > 0
    page, frame = open_variant(context, base, "p6-citadel-observation")
    expect(frame.locator("#p4-source")).to_have_attribute("data-source", "live", timeout=20000)
    expect(frame.locator("#p4-events")).to_be_visible()
    screenshot(page, "live", capture)
    frame.locator("#p4-close").click()
    chapter(frame, "agents")
    expect(frame.locator("#p5-city-dialog")).to_contain_text("Workbench")
    page.close()

    page, frame = open_variant(context, base, "p3-citadel-book")
    expect(frame.locator("#p3-map")).to_have_attribute("data-ready", "true", timeout=20000)
    chapter(frame, "construction")
    for key in ["ArrowLeft"] * 4 + ["ArrowUp"] * 12:
        page.keyboard.press(key)
    expect(frame.locator("#p3-place")).to_be_enabled()
    frame.locator("#p3-place").click()
    expect(frame.locator("#p3-map")).to_have_attribute("data-tiles", "735")
    deadline = time.monotonic() + 8
    while not page.evaluate(
        "() => Object.keys(localStorage).some(key => key.endsWith('p3:cache:120') && localStorage.getItem(key).length > 160000)"
    ):
        if time.monotonic() >= deadline:
            raise AssertionError("The settled 11-chunk cache was not written.")
        page.wait_for_timeout(120)
    page.close()
    page, frame = open_variant(context, base, "p7-citadel-release-candidate")
    map_view = frame.locator("#p3-map")
    expect(map_view).to_have_attribute("data-ready", "true", timeout=20000)
    expect(map_view).to_have_attribute("data-placement-revision", "1")
    expect(map_view).to_have_attribute("data-generated", "0")
    expect(map_view).to_have_attribute("data-cache-hits", "11")
    chapter(frame, "cityJournal")
    expect(frame.locator("#p5-city-dialog")).to_contain_text("Дозорный пост")
    context.close()


def mounted_comparison(browser, base, container, state):
    variants = "p6-citadel-observation,p7-citadel-release-candidate"
    key = subprocess.check_output(["docker", "exec", container, "cat", state + "/access-key"], text=True).strip()
    for width, height in [(1400, 900), (390, 844)]:
        phone = width == 390
        context = browser.new_context(viewport={"width": width, "height": height}, is_mobile=phone, has_touch=phone)
        assert context.request.post(base + "/api/login", data={"key": key}).ok
        page = context.new_page()
        page.goto(base + "/?app=playground&project=infernum&view=compare&compare=" + variants)
        mode = page.get_by_role("combobox", name="Режим сравнения")
        mode.select_option("preview")
        frames = page.locator("iframe.pg-iframe")
        dialog = page.locator("dialog.pg-dialog")
        expect(frames).to_have_count(2)
        initial_map = frames.last.content_frame.locator("#p3-map")
        expect(initial_map).to_be_attached(timeout=20000)
        initial_map.evaluate("map => map.dataset.testComparison = 'preserved'")
        page.get_by_role("button", name="На весь экран", exact=True).click()
        expect(dialog).to_be_visible()
        expect(frames).to_have_count(2)
        expect(dialog.locator("iframe.pg-iframe")).to_have_count(2)
        if page.evaluate("typeof Element.prototype.moveBefore === 'function'"):
            expect(frames.last.content_frame.locator("#p3-map")).to_have_attribute("data-test-comparison", "preserved")
        dialog.get_by_role("button", name="Закрыть", exact=True).click()
        expect(dialog.locator("iframe.pg-iframe")).to_have_count(0)
        expect(frames).to_have_count(2)
        page.get_by_role("button", name="На весь экран", exact=True).click()
        dialog.get_by_role("combobox", name="Режим сравнения").select_option("details")
        expect(frames).to_have_count(0)
        page.keyboard.press("Escape")
        expect(mode).to_have_value("details")
        page.get_by_role("link", name="INFERNUM · Кандидат к локальному внедрению", exact=True).click()
        page.get_by_role("button", name="Открыть прототип", exact=True).click()
        expect(dialog).to_be_visible()
        # A same-document Back navigation discards the preview opened on the old route.
        page.evaluate("history.back()")
        expect(page.get_by_role("heading", name="Сравнение", exact=True)).to_be_visible()
        expect(dialog).not_to_be_visible()
        context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--capture", action="store_true")
    parser.add_argument("--base")
    parser.add_argument("--container", default="hermes-playground-rework-qa")
    parser.add_argument("--state", default="/tmp/playground-operations-qa")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        local(browser, args.capture and not args.base)
        if args.base:
            mounted(browser, args.base, args.container, args.state, args.capture)
            mounted_comparison(browser, args.base, args.container, args.state)
        browser.close()
    print("INFERNUM P4–P7 browser checks passed.")


if __name__ == "__main__":
    main()
