"""Exercise the procedural terrain, controls and saved city in Chromium."""

import argparse
import json
import os
import re
import subprocess
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SEEDS = (120, 73, 413)
FEATURES = ("forest", "steppe", "mountain", "river", "lake", "waterfall", "transition")


def ready(page, seed):
    expect(page.locator("#map")).to_have_attribute("data-seed", str(seed), timeout=60000)
    expect(page.locator("#map")).to_have_attribute("data-chunks", re.compile(r"^[1-9]\d*$"), timeout=30000)
    expect(page.locator("#landmark option[value=forest]")).to_have_count(1, timeout=30000)


def paint(page):
    page.locator("#scene").evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def settled(page):
    page.locator("#map").evaluate("""map => new Promise((resolve,reject) => {
      const deadline=performance.now()+20000;
      function check() {
        const {targetChunks,chunks,pendingBands}=map.dataset;
        if (Number(chunks)>0 && (!targetChunks || chunks===targetChunks) && !Number(pendingBands)) return resolve();
        if (performance.now()>deadline) return reject(new Error('Visible chunks did not finish loading'));
        setTimeout(check,40);
      }
      check();
    })""")
    paint(page)


def shot(page, name, writes):
    settled(page)
    if writes:
        page.screenshot(path=ROOT / f"terrain-{name}.png", animations="disabled")


def pixels(page):
    settled(page)
    return page.locator("#scene").evaluate("canvas=>canvas.toDataURL()")


def choose_seed(page, seed):
    page.locator("#menu-button").click()
    page.locator(f"button[data-seed='{seed}']").click()
    ready(page, seed)


def travel(page, feature):
    picker = page.locator("#landmark")
    available = picker.locator("option").evaluate_all("items=>items.map(item=>item.value)")
    if feature == "transition" and "transition" not in available:
        feature = "boundary"
    picker.select_option(feature)
    expect(page.locator("#map")).to_have_attribute("data-landmark", feature, timeout=30000)
    expect(page.locator("#map")).to_have_attribute("data-chunks", re.compile(r"^[1-9]\d*$"), timeout=30000)
    settled(page)


def city_rebuild(page):
    page.locator("#inspector-button").click()
    page.locator("#city-overloaded").click()
    expect(page.locator("#city-offer")).to_be_visible(timeout=60000)
    page.locator("#city-threshold").fill("4.5")
    page.locator("#save-city-threshold").click()
    expect(page.locator("#city-threshold")).to_have_value("4.5")
    page.locator("#close-inspector").click()
    page.locator("#offer-city-preview").click()
    expect(page.locator("#city-draft")).to_be_visible(timeout=60000)
    expect(page.locator("#map")).to_have_attribute("data-layout","draft")
    page.locator("#city-before").click()
    expect(page.locator("#map")).to_have_attribute("data-layout","current")
    page.locator("#city-after").click()
    page.locator("#apply-city").click()
    expect(page.locator("#city-draft")).to_be_hidden()
    expect(page.locator("#map")).to_have_attribute("data-layout","current")
    page.locator("#inspector-button").click()
    expect(page.locator("#undo-city")).to_be_enabled()
    page.locator("#undo-city").click()
    expect(page.locator("#undo-city")).to_be_disabled()
    page.locator("#city-ordered").click()
    expect(page.locator("#city-metrics dd").first).to_have_text("0",timeout=60000)
    page.locator("#city-threshold").fill("5")
    page.locator("#save-city-threshold").click()
    page.locator("#close-inspector").click()


def landscape(page, writes=False):
    ready(page, 120)
    expect(page.locator("#mark-hermes")).to_be_visible(timeout=60000)
    shot(page, "overview", writes)
    page.locator("#terrain-only").click()
    expect(page.locator("#mark-hermes")).to_have_count(0)
    page.locator("#overview").click()
    seeded = pixels(page)
    distinct = set()
    for feature in FEATURES:
        travel(page, feature)
        shot(page, feature, writes)
        distinct.add(pixels(page))
    assert len(distinct) == len(FEATURES)
    page.locator("#zoom-in").click()
    shot(page, "zoom", writes)
    page.locator("#overview").click()
    page.locator("#inspector-button").click()
    base = pixels(page)
    overlays = []
    for name in ("height", "biome", "flow", "buildable"):
        page.locator(f"#overlay-{name}").check()
        overlays.append(pixels(page))
    assert all(value != base for value in overlays)
    assert len(set(overlays)) == 4
    shot(page, "buildability", writes)
    page.locator("#overlay-none").check()
    page.locator("#close-inspector").click()
    page.locator("#menu-button").click()
    page.locator("#catalog-button").click()
    expect(page.locator("#catalog")).to_be_visible()
    assert page.locator("#asset-contact-sheet").inner_text()
    page.locator("#close-catalog").click()

    worlds = [seeded]
    for seed in SEEDS[1:] + (120,):
        choose_seed(page, seed)
        settled(page)
        page.locator("#overview").click()
        worlds.append(pixels(page))
        if seed != 120:
            shot(page, f"seed-{seed}", writes)
    assert len(set(worlds[:-1])) == len(SEEDS)
    assert worlds[0] == worlds[-1]
    page.locator("#with-city").click()
    expect(page.locator("#mark-hermes")).to_be_visible(timeout=60000)
    page.locator("#mark-hermes").click()
    expect(page.locator("#name")).to_contain_text("Hermes")
    shot(page, "city", writes)
    city_rebuild(page)


def mobile(browser, writes):
    page = browser.new_page(viewport={"width":390,"height":780}, device_scale_factor=1, is_mobile=True,
                            has_touch=True, reduced_motion="reduce")
    page.goto((ROOT / "terrain-lab.html").as_uri())
    ready(page, 120)
    page.locator("#terrain-only").tap()
    travel(page, "forest")
    cdp = page.context.new_cdp_session(page)
    before = pixels(page)
    for event, points in (("touchStart", [{"x":83,"y":420,"id":1},{"x":298,"y":420,"id":2}]),
                          ("touchMove", [{"x":123,"y":420,"id":1},{"x":258,"y":420,"id":2}]),
                          ("touchEnd", [])):
        cdp.send("Input.dispatchTouchEvent",{"type":event,"touchPoints":points})
    assert pixels(page) != before
    page.locator("#zoom-out").tap()
    page.locator("#overview").tap()
    shot(page, "mobile", writes)
    page.locator("#inspector-button").tap()
    page.locator("#overlay-biome").check()
    expect(page.locator("#inspector")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.close()


def measure(page):
    settled(page)
    cdp = page.context.new_cdp_session(page)
    cdp.send("Performance.enable")
    timeline = page.evaluate("""async () => {
        const samples=[];
        let last=performance.now();
        const map=document.querySelector('#map');
        return new Promise(resolve=>{
          function capture(now) {
            samples.push(now-last);last=now;
            if(samples.length%20===0) map.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
            if(samples.length<125) requestAnimationFrame(capture);
            else resolve(samples.slice(5));
          }
          requestAnimationFrame(capture);
        });
    }""")
    used = {row["name"]:row["value"] for row in cdp.send("Performance.getMetrics")["metrics"]}
    avg = sum(timeline) / len(timeline)
    return {"avgFrameMs":round(avg,2),"estimatedFps":round(1000/avg,1),
            "p95FrameMs":round(sorted(timeline)[int(len(timeline)*.95)],2),
            "jsHeapMiB":round(used.get("JSHeapUsedSize",0)/2**20,2),
            "chunks":page.locator("#map").get_attribute("data-chunks"),
            "lastPaintMs":page.locator("#map").get_attribute("data-frame-ms")}


def playground(browser, base_url, container, state_path):
    context = browser.new_context(viewport={"width":1370,"height":900}, reduced_motion="reduce")
    assert context.request.get(f"{base_url}/api/playground").status == 401
    key = subprocess.check_output(["docker","exec",container,"cat",f"{state_path}/access-key"],text=True).strip()
    assert context.request.post(f"{base_url}/api/login",data={"key":key}).status == 200
    page = context.new_page()
    errors = []
    page.on("pageerror",lambda error: errors.append(error.message))
    page.goto(f"{base_url}/?app=playground&project=infernum&view=variants&variant=p0-terrain-lab")
    page.get_by_role("button",name="Открыть прототип").click()
    preview = page.frame_locator("iframe.pg-iframe")
    ready(preview,120)
    assert preview.locator("body").evaluate("() => self.origin") == "null"
    preview.locator("#terrain-only").click()
    travel(preview,"river")
    explored = int(preview.locator("#map").get_attribute("data-explored"))
    assert explored > 0
    preview.locator("#map").focus()
    for _ in range(16):
        preview.locator("#map").press("ArrowLeft")
    settled(preview)
    moved = int(preview.locator("#map").get_attribute("data-explored"))
    assert moved > explored
    page.wait_for_timeout(350)
    page.reload()
    page.get_by_role("button",name="Открыть прототип").click()
    preview = page.frame_locator("iframe.pg-iframe")
    ready(preview,120)
    assert int(preview.locator("#map").get_attribute("data-explored")) >= moved
    preview.locator("#terrain-only").click()
    preview.locator("#menu-button").click()
    preview.locator("#seed").fill("413")
    preview.locator("#seed").press("Enter")
    ready(preview,413)
    expect(preview.locator("#menu")).to_be_hidden()
    preview.locator("#overview").click()
    preview.locator("#with-city").click()
    expect(preview.locator("#mark-hermes")).to_be_visible(timeout=60000)
    city_rebuild(preview)
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write",action="store_true",help="Capture the terrain evidence")
    parser.add_argument("--base-url",help="Check the trusted Playground artifact")
    parser.add_argument("--container",default="hermes-playground-dev-20261216")
    parser.add_argument("--state-path",default="/tmp/playground-showcase")
    args=parser.parse_args()
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch()
        page=browser.new_page(viewport={"width":1400,"height":850},reduced_motion="reduce")
        errors=[]
        page.on("pageerror",lambda error: errors.append(error.message))
        page.goto((ROOT / "terrain-lab.html").as_uri())
        ready(page,120)
        settled(page)
        initial = page.evaluate("Math.round(performance.now())")
        landscape(page,args.write)
        assert not errors,errors
        stats=measure(page)
        mobile(browser,args.write)
        if args.base_url:
            playground(browser,args.base_url,args.container,args.state_path)
        print(json.dumps({"seeds":SEEDS,"initialViewportMs":initial,"perf":stats,"environment":os.name}))
