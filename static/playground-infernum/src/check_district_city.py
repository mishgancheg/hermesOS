"""Verify the district map and optionally capture the review evidence."""

import argparse
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
URL = (ROOT / "a-districts.html").as_uri()
SEEDS = (120, 73, 413)


def rendered_map(page):
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    return page.locator("#scene").evaluate("canvas => canvas.toDataURL()")


def choose_seed(page, seed):
    page.locator("#menu-button").click()
    page.locator(f"button[data-seed='{seed}']").click()
    expect(page.locator("#active-seed")).to_contain_text(str(seed))


def markers(page):
    return set(page.locator("#markers .mark").evaluate_all("items => items.map(item => item.id)"))


def assert_scope_wires(page):
    assert page.evaluate("""() => {
        const scope = currentSector();
        const ids = new Set(nodes.map(item => item.id));
        return ids.size === sectors[scope].nodes.length
            && wires.filter(wire => !wire.response).length === sectors[scope].contracts.length
            && wires.every(wire => ids.has(wire.from.id) && ids.has(wire.to.id))
            && (scope === 'city' || wires.every(wire => !wire.external));
    }""")


def desktop(browser, screenshots):
    page = browser.new_page(viewport={"width": 1200, "height": 760}, reduced_motion="reduce")
    errors = []
    page.on("pageerror", lambda error: errors.append(error.message))
    page.goto(URL)
    expect(page.locator("#mark-hermes")).to_be_visible(timeout=15000)
    page.evaluate("document.fonts.ready")
    page.locator("[data-mode=idle]").click()
    first = rendered_map(page)
    shown = []
    for seed in SEEDS:
        choose_seed(page, seed)
        page.locator("[data-mode=idle]").click()
        assert_scope_wires(page)
        shown.append(rendered_map(page))
        if screenshots:
            path = "a-districts.png" if seed == SEEDS[0] else f"a-districts-{seed}.png"
            page.screenshot(path=ROOT / path)
    assert len(set(shown)) == len(SEEDS)
    choose_seed(page, SEEDS[0])
    page.locator("[data-mode=idle]").click()
    assert rendered_map(page) == first

    root = markers(page)
    assert {"mark-hermes", "mark-internet", "mark-telegram"}.issubset(root), root
    assert page.evaluate("""() => {
        const sources = wires.filter(wire => wire.external && !wire.response && wire.to.id === 'internet');
        return sources.map(wire => wire.from.id).sort().join(',') === 'drafts,feed,telegram';
    }""")
    page.locator("[data-mode=fault]").click()
    assert page.evaluate("wires.some(wire => wire.fault && wireStatus(wire) === 'Ошибка')")
    page.locator("[data-mode=transfer]").click()
    assert page.evaluate("wires.some(wire => wireStatus(wire) === 'Передача')")
    page.locator("[data-mode=idle]").click()
    assert page.evaluate("wires.every(wire => wireStatus(wire) !== 'Передача')")
    page.locator("#mark-internet").click()
    expect(page.locator("#name")).to_have_text(re.compile("Интернет", re.I))
    page.locator("#mark-telegram").click()
    page.locator("#enter-district").click()
    expect(page.locator("#district-up")).to_be_visible()
    telegram = markers(page)
    assert "mark-collector" in telegram and telegram.isdisjoint(root), telegram
    assert_scope_wires(page)
    page.locator("#mark-collector").click()
    page.locator("#enter-district").click()
    child = markers(page)
    assert child and child.isdisjoint(root) and child.isdisjoint(telegram), child
    assert_scope_wires(page)
    expect(page.locator("#district-path")).to_contain_text(re.compile("Сбор", re.I))
    if screenshots:
        page.screenshot(path=ROOT / "a-districts-collector.png")

    page.locator("#district-up").click()
    assert markers(page) == telegram
    page.locator("#district-up").click()
    assert markers(page) == root
    expect(page.locator("#district-up")).to_be_hidden()
    for district in sorted(root - {"mark-hermes", "mark-internet"}):
        page.locator("#" + district).click()
        page.locator("#enter-district").click()
        local = markers(page)
        assert local and local.isdisjoint(root), (district, local)
        assert_scope_wires(page)
        page.locator("#district-up").click()
        assert markers(page) == root

    page.locator("#menu-button").click()
    page.locator("#open-graph").click()
    expect(page.locator("#graph")).to_be_visible()
    expect(page.locator("#edges")).to_contain_text("Интернет")
    page.keyboard.press("Escape")
    page.locator("#zoom-in").click()
    assert page.evaluate("camera.zoom > 1")
    page.goto(URL + "?seed=73")
    expect(page.locator("#active-seed")).to_contain_text("73")
    expect(page.locator("#mark-hermes")).to_be_visible(timeout=15000)
    page.locator("[data-mode=idle]").click()
    assert rendered_map(page) == shown[1]
    page.locator("#menu-button").click()
    page.locator("#seed").fill("386")
    page.locator("#seed-form").get_by_role("button", name="Применить").click()
    expect(page.locator("#active-seed")).to_contain_text("386")
    page.locator("#menu-button").click()
    page.locator("#reroll-seed").click()
    expect(page.locator("#map")).not_to_have_attribute("data-seed", "386")
    assert_scope_wires(page)
    assert not errors, errors
    page.close()


def mobile(browser, output):
    page = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(error.message))
    page.goto(URL)
    expect(page.locator("#mark-hermes")).to_be_visible(timeout=15000)
    page.locator("#menu-button").tap()
    expect(page.locator("button[data-seed='413']")).to_be_visible()
    page.locator("button[data-seed='413']").tap()
    expect(page.locator("#active-seed")).to_contain_text("413")
    page.locator("#mark-telegram").tap()
    page.locator("#enter-district").tap()
    expect(page.locator("#mark-collector")).to_be_visible()
    expect(page.locator("#district-up")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if output:
        page.screenshot(path=output / "district-mobile.png")
    page.locator("#district-up").tap()
    expect(page.locator("#mark-hermes")).to_be_visible()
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
        browser = playwright.chromium.launch()
        desktop(browser, args.write)
        mobile(browser, args.mobile_output)
        browser.close()
    print("District map: three seeds, deterministic reload, portal, nested viewports and touch navigation passed.")
