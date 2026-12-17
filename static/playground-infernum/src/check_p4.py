"""Verify the P4 overlay on the local Chromium test browser."""

import json
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


SOURCE = Path(__file__).resolve().parent
SNAPSHOT = {
    "demo": False,
    "observedAt": "2026-12-17T10:01:00Z",
    "topologySnapshot": {
        "demo": False,
        "services": [
            {"id": "hermes", "name": "Hermes", "group": "core"},
            {"id": "archive", "name": "Архив", "group": "data"},
            {"id": "models", "name": "Кузница", "group": "compute"},
        ],
        "edges": [
            {"id": "archive-req", "from": "hermes", "to": "archive", "type": "request", "endpoint": "GET /api/archive"},
            {"id": "archive-res", "from": "archive", "to": "hermes", "type": "response", "endpoint": "GET /api/archive"},
            {"id": "models-req", "from": "hermes", "to": "models", "type": "request", "endpoint": "GET /api/models"},
        ],
    },
    "runtimeState": {
        "demo": False,
        "services": {"hermes": {"status": "active"}, "archive": {"status": "error"}, "models": {"status": "waiting"}},
        "edges": {"archive-req": {"status": "fault", "requests": 3, "failures": 1}},
        "history": [
            {"id": "first", "serviceId": "archive", "at": "2026-12-17T10:00:00Z", "kind": "request",
             "status": "error", "message": "<b>Демонстрационная проверка</b>", "correlationId": "qa-1"},
            {"id": "second", "serviceId": "hermes", "at": "2026-12-17T10:00:01Z", "kind": "response",
             "status": "completed", "correlationId": "qa-1"},
            {"id": "third", "serviceId": "models", "at": "2026-12-17T10:01:00Z", "kind": "request",
             "status": "waiting", "correlationId": "qa-2"},
        ],
    },
}


def fixture():
    css = (SOURCE / "p4-system.css").read_text(encoding="utf-8")
    js = (SOURCE / "p4-system.js").read_text(encoding="utf-8")
    payload = json.dumps(SNAPSHOT, ensure_ascii=False).replace("<", "\u003c")
    return f"""<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{{background:#140e12;color:#e4cda2}}{css}</style>
<body><button id="open" type="button">Иерархия</button><script>{js}
const ui=CitadelSystem.create({{root:document.body,actions:{{
  blocked:value=>document.body.dataset.blocked=String(value),
  focusService:id=>document.body.dataset.service=id,
  focusConnection:id=>document.body.dataset.link=id,
}}}});
ui.update({payload});
document.querySelector("#open").onclick=()=>ui.open("hierarchy");
</script></body></html>"""


def check(browser, url, width, height, touch):
    page = browser.new_page(viewport={"width": width, "height": height}, has_touch=touch,
                            is_mobile=touch, reduced_motion="reduce")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url)
    page.locator("#open").click()
    dialog = page.locator("#p4-system")
    expect(dialog).to_be_visible()
    expect(page.locator("#p4-source")).to_contain_text("Workbench")
    expect(page.locator("body")).to_have_attribute("data-blocked", "true")
    graph = page.locator("#p4-graph")
    expect(graph).to_have_attribute("data-links", "3")
    page.locator("#p4-link-type").select_option("response")
    expect(graph).to_have_attribute("data-links", "1")
    page.locator("#p4-link-type").select_option("all")
    page.locator("#p4-service").select_option("archive")
    page.locator("#p4-only-selected").check()
    expect(graph).to_have_attribute("data-links", "2")
    expect(page.locator("#p4-graph-details h2")).to_have_text("Архив")
    before = graph.get_attribute("data-zoom")
    page.locator("#p4-zoom-in").click()
    expect(graph).not_to_have_attribute("data-zoom", before)
    before = graph.get_attribute("data-x")
    graph.press("ArrowRight")
    expect(graph).not_to_have_attribute("data-x", before)
    page.locator("[data-link='archive-req']").click()
    expect(page.locator("#p4-graph-details")).to_contain_text("GET /api/archive")
    expect(page.locator("#p4-graph-details")).to_contain_text("Сбой")
    page.locator("#p4-journal").click()
    event_list = page.locator("#p4-events")
    expect(event_list).to_have_attribute("data-count", "3")
    page.locator("#p4-filter-level").select_option("error")
    expect(event_list).to_have_attribute("data-count", "1")
    page.locator("[data-event='first'] summary").click()
    expect(page.locator("[data-event='first']")).to_contain_text("<b>Демонстрационная проверка</b>")
    expect(page.locator("[data-event='first'] b")).to_have_count(0)
    page.locator("[data-correlation='qa-1']").click()
    expect(page.locator("#p4-correlation")).to_have_value("qa-1")
    page.locator("#p4-filter-level").select_option("all")
    expect(event_list).to_have_attribute("data-count", "2")
    page.locator("#p4-filter-service").select_option("hermes")
    expect(event_list).to_have_attribute("data-count", "1")
    expect(event_list.locator("details")).to_have_attribute("data-event", "second")
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(page.locator("body")).to_have_attribute("data-blocked", "false")
    expect(page.locator("#open")).to_be_focused()
    page.locator("#open").click()
    page.get_by_role("button", name="К службе", exact=False).click()
    page.locator("#p4-go-service").click()
    expect(dialog).to_be_hidden()
    expect(page.locator("body")).to_have_attribute("data-service", "archive")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
    page.close()


def main():
    with tempfile.TemporaryDirectory(prefix="infernum-p4-") as directory, sync_playwright() as tool:
        page = Path(directory) / "preview.html"
        page.write_text(fixture(), encoding="utf-8")
        browser = tool.chromium.launch()
        try:
            check(browser, page.as_uri(), 1400, 850, False)
            check(browser, page.as_uri(), 390, 744, True)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
