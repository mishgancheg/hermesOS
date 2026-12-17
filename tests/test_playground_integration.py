import base64
import importlib.util
import io
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile

from fastapi import FastAPI
from fastapi.testclient import TestClient

from workbench import api, playground_bridge, playground_runner, store


class PlaygroundIntegrationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        state = patch.object(store, "ROOT", Path(temporary.name))
        state.start()
        self.addCleanup(state.stop)
        self.client = TestClient(api.app)
        self.client.cookies.set(api.COOKIE, api.access_key())

    def action(self, action, **data):
        response = self.client.post(f"/api/playground/{action}", json=data)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_artifacts_stay_authenticated_and_uploaded_html_is_download_only(self):
        anonymous = TestClient(api.app)
        self.assertEqual(anonymous.get("/api/playground").status_code, 401)
        response = self.client.post("/api/playground/project.create", json={}, headers={"Origin": "https://else.test"})
        self.assertEqual(response.status_code, 403)
        infernum = self.client.get("/api/playground?project_id=infernum").json()
        preview = next(row for row in infernum["artifacts"] if row["type"] == "preview")
        self.assertEqual(anonymous.get(preview["url"]).status_code, 401)
        self.assertEqual(self.client.get("/assets/playground-infernum/manifest.json").status_code, 404)
        response = self.client.get(preview["url"])
        self.assertIn("sandbox allow-scripts", response.headers["Content-Security-Policy"])
        self.assertIn("default-src 'none'", response.headers["Content-Security-Policy"])
        self.assertNotIn("worker-src", response.headers["Content-Security-Policy"])
        self.assertIn("text/html", response.headers["Content-Type"])
        adaptive = [row for row in infernum["variants"] if row["id"].startswith("p0-adaptive-")]
        self.assertEqual({row["id"] for row in adaptive}, {f"p0-adaptive-{key}" for key in "abc"})
        for variant in adaptive:
            self.assertEqual(variant["review_status"], "review")
            url = f"/api/playground/artifacts/{variant['preview_id']}"
            self.assertEqual(anonymous.get(url).status_code, 401)
            adaptive_response = self.client.get(url)
            csp = adaptive_response.headers["Content-Security-Policy"]
            self.assertIn("worker-src blob:", csp)
            self.assertIn("sandbox allow-scripts", csp)
            self.assertIn("default-src 'none'", csp)

        terrain = [row for row in infernum["variants"] if row["id"].startswith("p0-terrain-")]
        self.assertEqual(len(terrain), 1)
        self.assertEqual((terrain[0]["id"], terrain[0]["review_status"]), ("p0-terrain-lab", "review"))
        mapped = [row for row in infernum["variants"] if row["stage_id"] == "p1"]
        self.assertEqual({row["id"] for row in mapped}, {"p0-a-districts", "p0-terrain-lab",
                         "p0-adaptive-a", "p0-adaptive-b", "p0-adaptive-c"})
        self.assertEqual([row["id"] for row in infernum["variants"] if row["stage_id"] == "p2"],
                         ["p2-infernum-art-study"])
        stages_by_key = {f"{kind}:{row['id']}": row.get("stage_id") for kind in ("variant", "reference", "artifact")
                         for row in infernum[f"{kind}s"]}
        stage_positions = {key: index for index, key in enumerate(infernum["stage_order"])}
        ordered = [stage_positions[stages_by_key[key]] for key in infernum["board_order"]]
        self.assertEqual(ordered, sorted(ordered))
        terrain_url = f"/api/playground/artifacts/{terrain[0]['preview_id']}"
        self.assertEqual(anonymous.get(terrain_url).status_code, 401)
        response = self.client.get(terrain_url)
        self.assertIn("Terrain Lab", response.text)
        csp = response.headers["Content-Security-Policy"]
        self.assertIn("worker-src blob:", csp)
        self.assertIn("sandbox allow-scripts", csp)
        self.assertIn("default-src 'none'", csp)

        citadel = [row for row in infernum["variants"] if row["stage_id"] == "p3"]
        self.assertEqual([(row["id"], row["review_status"]) for row in citadel], [("p3-citadel-book", "review")])
        citadel_assets = [row for row in infernum["artifacts"] if row.get("variant_id") == citadel[0]["id"]]
        self.assertTrue(all(row["stage_id"] == "p3" for row in citadel_assets))
        url = f"/api/playground/artifacts/{citadel[0]['preview_id']}"
        self.assertEqual(anonymous.get(url).status_code, 401)
        response = self.client.get(url)
        csp = response.headers["Content-Security-Policy"]
        self.assertIn("sandbox allow-scripts", csp)
        self.assertIn("worker-src blob:", csp)
        self.assertNotIn("allow-same-origin", csp)
        self.assertIn('id="p3-classic"', response.text)
        self.assertIn('id="p3-renewed"', response.text)

        item = self.action("artifact.upload", project_id="infernum", filename="unknown.html", type="preview",
                           content=base64.b64encode(b"<script>document.cookie</script>").decode(),
                           preview_profile="infernum-adaptive")
        response = self.client.get(item["url"])
        self.assertIn("attachment", response.headers["Content-Disposition"])
        self.assertEqual(response.headers["Content-Type"], "application/octet-stream")
        self.assertNotIn("worker-src", response.headers["Content-Security-Policy"])

    def test_shell_login_and_preview_under_workbench_prefix(self):
        gateway = FastAPI()
        gateway.mount("/agent-desk", api.app)
        client = TestClient(gateway, base_url="https://ml.bazilio.ru")
        shell = client.get("/agent-desk/?app=playground&project=infernum")
        self.assertIn('href="assets/fav.jpg"', shell.text)
        self.assertIn('id="navigator"', shell.text)
        self.assertIn("['devils',", client.get('/agent-desk/assets/app.js').text)
        self.assertEqual(client.get("/agent-desk/assets/fav.jpg").headers["Content-Type"], "image/jpeg")
        self.assertEqual(client.get("/agent-desk/api/playground").status_code, 401)
        with patch.dict(os.environ, {"WORKBENCH_PUBLIC_URL": "https://ml.bazilio.ru/agent-desk/"}):
            login = client.post("/agent-desk/api/login", json={"key": api.access_key()})
        self.assertEqual(login.status_code, 200)
        self.assertIn("Path=/agent-desk/", login.headers["Set-Cookie"])
        data = client.get("/agent-desk/api/playground?project_id=infernum").json()
        preview = next(row for row in data["artifacts"] if row["type"] == "preview")
        self.assertEqual(client.get("/agent-desk" + preview["url"]).status_code, 200)

    def test_hermes_context_result_cursor_and_coding_handoff(self):
        project = self.action("project.create", title="Аналитика", type="analysis", description="Проверка отчёта")
        ident = project["id"]
        source = b"source,value\nlocal,42"
        item = self.action("artifact.upload", project_id=ident, filename="example.txt",
                           content=base64.b64encode(source).decode())
        plugin_path = Path(__file__).resolve().parents[1] / "integrations/hermes/__init__.py"
        spec = importlib.util.spec_from_file_location("playground_test_plugin", plugin_path)
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        send = plugin.playground_tool(playground_bridge.submit)
        body = {"kind": "task", "title": "Сравнить показатели", "text": "Сделать локальную проверку",
                "project_id": ident, "request_id": "telegram-test-1"}
        with patch.object(plugin, "private_turn", return_value=False):
            self.assertFalse(json.loads(send(body))["ok"])
        with patch.object(plugin, "private_turn", return_value=True):
            proposal = json.loads(send(body))["data"]
            self.assertEqual(json.loads(send(body))["data"]["id"], proposal["id"])
        self.assertEqual(proposal["kind"], "task")
        self.assertEqual(playground_bridge.context({"project_id": ident})["open_questions"][0]["id"], proposal["id"])
        experiment = self.action("experiment.create", project_id=ident, title="Входы отчёта",
                                 description="Зафиксировать входные данные", input_ids=[item["id"]])
        run = self.action("run.queue", project_id=ident, experiment_id=experiment["id"], seed=16)
        self.assertEqual(run["status"], "queued")
        path = f"/api/playground/runs/{run['id']}/handoff"
        response = self.client.get(path, params={"project_id": ident})
        self.assertEqual(response.status_code, 200, response.text)
        with ZipFile(io.BytesIO(response.content)) as archive:
            handoff = json.loads(archive.read("handoff.json"))
            self.assertEqual(handoff["context"]["seed"], 16)
            self.assertEqual(handoff["context"]["experiment"]["id"], experiment["id"])
            self.assertEqual(archive.read(handoff["inputs"][0]["file"]), source)

        with TestClient(api.app):
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                state = playground_runner.workspace().state(ident)
                if state["runs"][0]["status"] == "succeeded":
                    break
                time.sleep(0.1)
        self.assertEqual(state["runs"][0]["status"], "succeeded")
        signals = playground_bridge.events({"project_id": ident})
        self.assertIn("run.completed", [event["type"] for event in signals["items"]])
        self.assertEqual(playground_bridge.events({"project_id": ident, "after": signals["after"]})["items"], [])
        self.assertEqual(self.client.get(path, params={"project_id": "infernum"}).status_code, 422)

    def test_registered_hermes_tools_share_artifacts_and_enforce_workbench_boundary(self):
        plugin_path = Path(__file__).resolve().parents[1] / "integrations/hermes/__init__.py"
        spec = importlib.util.spec_from_file_location("playground_content_plugin", plugin_path)
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        registry = {}

        class FakeRegistry:
            def register_tool(self, **tool):
                registry[tool["name"]] = tool["handler"]

            def register_hook(self, *args):
                pass

        plugin.register(FakeRegistry())
        reader = registry["workbench_playground_read"]
        writer = registry["workbench_playground_write"]

        def write(action, request_id, **payload):
            return json.loads(writer({"action": action, "payload": {"request_id": request_id, **payload}}))

        with patch.object(plugin, "private_turn", return_value=False):
            self.assertFalse(json.loads(reader({"kind": "project"}))["ok"])
            self.assertFalse(write("project.create", "private", title="Research", description="Private")["ok"])

        with patch.object(plugin, "private_turn", return_value=True):
            project = write("project.create", "private", title="Research", description="Review plots")["data"]
            pid = project["id"]
            stage = write("stage.add", "stage", project_id=pid, title="Evaluation")["data"]
            content = base64.b64encode(b"agent result").decode("ascii")
            asset = write("artifact.upload", "upload", project_id=pid, stage_id=stage["id"], filename="plot.txt",
                          mime_type="text/plain", content=content)["data"]
            ident = asset["id"]
            valid = write("review.submit", "review", project_id=pid, artifact_id=ident, status="review")
            self.assertTrue(valid["ok"])
            self.assertFalse(write("review.submit", "approve", project_id=pid, artifact_id=ident, status="approved")["ok"])
            self.assertFalse(write("promotion.promote", "deploy", project_id=pid, promotion_id=ident)["ok"])
            self.assertFalse(write("shell.exec", "exec", project_id=pid, command="invalid")["ok"])
            self.assertFalse(write("artifact.update", "foreign", project_id="infernum", artifact_id=ident, title="Wrong")["ok"])
            self.assertFalse(write("artifact.upload", "path", project_id=pid, filename="file.txt", path="shell/file.txt",
                                   content=content)["ok"])
            self.assertFalse(write("artifact.upload", "filename", project_id=pid, filename="../file.txt", content=content)["ok"])
            self.assertFalse(write("artifact.upload", "image", project_id=pid, filename="bad.png",
                                   mime_type="image/png", content=content)["ok"])
            good = json.loads(reader({"kind": "artifact", "project_id": pid, "id": ident}))["data"]["items"][0]
            self.assertEqual(good["review_status"], "review")
            self.assertEqual(good["actor"], "hermes")
            self.assertEqual(parse_qs(urlsplit(good["link"]).query),
                             {"app": ["playground"], "project": [pid], "view": ["artifacts"], "artifact": [ident]})
            self.assertFalse(json.loads(reader({"kind": "artifact", "project_id": "infernum", "id": ident}))["ok"])

        shared = self.client.get("/api/playground", params={"project_id": pid}).json()
        self.assertEqual(shared["artifacts"][0]["id"], ident)
        self.assertEqual(self.client.get(asset["url"]).content, b"agent result")
