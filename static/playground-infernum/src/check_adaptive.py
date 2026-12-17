"""Exercise the six INFERNUM states and three rebuilds in Chromium."""

import argparse
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ALGORITHMS = "abc"
IDS = {key: f"p0-adaptive-{key}" for key in ALGORITHMS}


def ready(page, mode, revision=None):
    expect(page.locator("#map")).to_have_attribute("data-mode", mode, timeout=30000)
    expect(page.locator("#map")).to_have_attribute("data-seed", "120", timeout=30000)
    if revision is not None:
        expect(page.locator("#map")).to_have_attribute("data-revision", str(revision), timeout=30000)
    expect(page.locator("#job")).to_be_hidden(timeout=30000)
    expect(page.locator("#mark-hermes")).to_be_visible(timeout=30000)


def revision(page):
    return int(page.locator("#map").get_attribute("data-revision"))


def score(page):
    return tuple(int(page.locator(f"#metrics-{name}").text_content()) for name in ("q", "d"))


def frame_pixels(page):
    return page.locator("#scene").evaluate("canvas => canvas.toDataURL()")


def paint(page):
    page.locator("#scene").evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def snapshot(page, prefix, stage, write):
    paint(page)
    if write:
        page.screenshot(path=ROOT / f"adaptive-{prefix}-{stage}.png", animations="disabled")
    return frame_pixels(page)


def settings(page):
    page.locator("#menu-button").click()
    page.locator("#generation-settings").click()
    expect(page.locator("#settings")).to_be_visible()


def threshold(page, value):
    settings(page)
    page.locator("#threshold").fill(str(value))
    page.locator("#threshold-form button").click()
    expect(page.locator("#threshold-status")).to_contain_text("сохранён")
    page.locator("#close-settings").click()


def run_scenario(page, algorithm, write):
    ready(page, "ordered", 1)
    assert score(page) == (0, 0), (algorithm, "ordered", score(page))
    expect(page.locator("#offer")).to_be_hidden()
    page.locator("[data-activity=idle]").click()
    ordered = snapshot(page, algorithm, "ordered", write)
    page.locator("#scenario-overloaded").click()
    ready(page, "overloaded", 2)
    page.locator("[data-activity=idle]").click()
    expect(page.locator("#offer")).to_be_visible()
    q, d = score(page)
    assert q == d and d > 5, (algorithm, "overloaded", q, d)
    overloaded = snapshot(page, algorithm, "overloaded", write)
    assert overloaded != ordered

    threshold(page, d)
    expect(page.locator("#offer")).to_be_hidden()
    threshold(page, 5)
    expect(page.locator("#offer")).to_be_visible()
    page.locator("#offer-later").click()
    expect(page.locator("#offer")).to_be_hidden()
    assert revision(page) == 2 and score(page) == (q, d)
    paint(page)
    assert frame_pixels(page) == overloaded

    settings(page)
    page.locator("#settings-preview").click()
    expect(page.locator("#layout-preview")).to_be_visible(timeout=30000)
    expect(page.locator("#map")).to_have_attribute("data-layout", "draft")
    paint(page)
    draft_frame = frame_pixels(page)
    page.locator("#preview-before").click()
    expect(page.locator("#map")).to_have_attribute("data-layout", "current")
    paint(page)
    assert revision(page) == 2 and score(page) == (q, d) and frame_pixels(page) != draft_frame
    page.locator("#preview-cancel").click()
    expect(page.locator("#layout-preview")).to_be_hidden()
    assert revision(page) == 2 and score(page) == (q, d)

    page.locator("#menu-button").click()
    page.locator("#reset-layout").click()
    ready(page, "overloaded", 3)
    expect(page.locator("#offer")).to_be_visible()
    page.locator("#offer-rebuild").click()
    expect(page.locator("#layout-preview")).to_be_visible(timeout=30000)
    assert score(page) == (q, d)
    page.locator("#preview-apply").click()
    ready(page, "overloaded", 4)
    assert score(page) == (0, 0), (algorithm, "rebuilt", score(page))
    page.locator("[data-activity=idle]").click()
    page.locator("#center").click()
    rebuilt = snapshot(page, algorithm, "rebuilt", write)
    assert rebuilt != overloaded
    page.locator("#menu-button").click()
    page.locator("#undo-layout").click()
    ready(page, "overloaded", 5)
    assert score(page) == (q, d)
    return ordered, rebuilt


def standalone(browser, write):
    frames = []
    for key in ALGORITHMS:
        page = browser.new_page(viewport={"width":1200, "height":760}, reduced_motion="reduce")
        errors = []
        page.on("pageerror", lambda error: errors.append(error.message))
        page.goto((ROOT / f"adaptive-{key}.html").as_uri())
        frames.append(run_scenario(page, key, write))
        assert not errors, errors
        page.close()
    assert len({ordered for ordered, _ in frames}) == 3
    assert len({rebuilt for _, rebuilt in frames}) == 3


def mobile(browser, write):
    page = browser.new_page(viewport={"width":390, "height":780}, is_mobile=True,
                            has_touch=True, device_scale_factor=1, reduced_motion="reduce")
    page.goto((ROOT / "adaptive-c.html").as_uri())
    ready(page, "ordered", 1)
    page.locator("#mark-hermes").tap()
    expect(page.locator("#handle")).to_have_attribute("aria-expanded", "true")
    page.keyboard.press("Escape")
    page.locator("#zoom-in").tap()
    page.locator("#center").tap()
    page.locator("#map").focus()
    paint(page)
    before = frame_pixels(page)
    page.keyboard.press("ArrowRight")
    paint(page)
    assert frame_pixels(page) != before
    page.locator("#scenario-overloaded").tap()
    ready(page, "overloaded", 2)
    settings(page)
    expect(page.locator("#threshold")).to_have_value("5")
    expect(page.locator("#metrics-d")).not_to_have_text("0")
    if write:
        page.screenshot(path=ROOT / "adaptive-c-mobile.png")
    page.locator("#close-settings").tap()
    page.locator("#offer-rebuild").tap()
    expect(page.locator("#layout-preview")).to_be_visible(timeout=30000)
    page.locator("#preview-apply").tap()
    ready(page, "overloaded", 3)
    assert score(page) == (0, 0)
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.close()


def playground(browser, base_url, container, state_path):
    context = browser.new_context(viewport={"width":1360, "height":900}, reduced_motion="reduce")
    assert context.request.get(f"{base_url}/api/playground").status == 401
    key = subprocess.check_output(["docker", "exec", container, "cat", f"{state_path}/access-key"],
                                  text=True).strip()
    login = context.request.post(f"{base_url}/api/login", data={"key": key})
    assert login.status == 200
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(error.message))
    route = f"{base_url}/?app=playground&project=infernum&view=variants&variant="
    for algorithm in ALGORITHMS:
        page.goto(route + IDS[algorithm])
        page.get_by_role("button", name="Открыть прототип").click()
        preview = page.frame_locator("iframe.pg-iframe")
        ready(preview, "ordered", 1)
        assert preview.locator("body").evaluate("() => self.origin") == "null"
        assert score(preview) == (0, 0)
        settings(preview)
        expect(preview.locator("#threshold")).to_have_value("5" if algorithm == "a" else "12.5")
        preview.locator("#close-settings").click()
        threshold(preview, 5 if algorithm == "c" else 12.5)
        preview.locator("#scenario-overloaded").click()
        ready(preview, "overloaded", 2)
        assert score(preview)[1] > 5
        settings(preview)
        preview.locator("#settings-preview").click()
        expect(preview.locator("#layout-preview")).to_be_visible(timeout=30000)
        preview.locator("#preview-apply").click()
        ready(preview, "overloaded", 3)
        assert score(preview) == (0, 0)
        if algorithm == "a":
            page.reload()
            page.get_by_role("button", name="Открыть прототип").click()
            preview = page.frame_locator("iframe.pg-iframe")
            ready(preview, "overloaded", 1)
            assert score(preview) == (0, 0)
            preview.locator("#menu-button").click()
            preview.locator("#undo-layout").click()
            ready(preview, "overloaded", 2)
            assert score(preview)[1] > 5
            expect(preview.locator("#offer")).to_be_hidden()
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Save the comparison screenshots")
    parser.add_argument("--base-url", help="Also exercise the registered Workbench previews")
    parser.add_argument("--container", default="hermes-playground-dev-20261216")
    parser.add_argument("--state-path", default="/tmp/playground-showcase")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        standalone(browser, args.write)
        mobile(browser, args.write)
        if args.base_url:
            playground(browser, args.base_url, args.container, args.state_path)
        print("INFERNUM: six initial states and three rebuilds, revision controls, thresholds, mobile")
