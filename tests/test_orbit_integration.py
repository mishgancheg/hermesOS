import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from workbench import api, infernum_projection, orbit_project, playground, store


class OrbitIntegrationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for target in (
            patch.object(store, "ROOT", self.root),
            patch.object(api, "access_key", return_value="orbit-isolated-test"),
            patch.object(infernum_projection, "telemetry", infernum_projection.EndpointTelemetry()),
        ):
            target.start()
            self.addCleanup(target.stop)
        self.client = TestClient(api.app)
        self.client.cookies.set(api.COOKIE, "orbit-isolated-test")

    def test_projection_is_authenticated_exact_and_read_only(self):
        gateway = FastAPI()
        gateway.mount("/agent-desk", api.app)
        anonymous = TestClient(gateway)
        path = "/agent-desk/api/orbit/projection"
        self.assertEqual(anonymous.get(path).status_code, 401)
        anonymous.cookies.set(api.COOKIE, "orbit-isolated-test")
        self.assertEqual(anonymous.post(path).status_code, 405)
        with patch.object(infernum_projection, "time", return_value=1773039570):
            live = anonymous.get(path)
            original = anonymous.get("/agent-desk/api/infernum/projection")
        self.assertEqual(live.status_code, 200)
        self.assertEqual(live.json(), original.json())
        self.assertFalse(live.json()["demo"])
        self.assertFalse((self.root / "workbench.sqlite").exists())

    def test_shell_assets_are_available_under_public_prefix(self):
        gateway = FastAPI()
        gateway.mount("/agent-desk", api.app)
        browser = TestClient(gateway)
        shell = browser.get("/agent-desk/?app=orbit")
        self.assertEqual(shell.status_code, 200)
        self.assertIn('src="assets/app.js"', shell.text)
        script = browser.get("/agent-desk/assets/app.js")
        self.assertEqual(script.status_code, 200)
        self.assertIn("['orbit', 'ORBIT'", script.text)
        self.assertIn("['ORBIT','?app=orbit'", script.text)
        self.assertIn("globalThis.Orbit.mount", script.text)
        for asset in ("orbit.css", "adapter.js", "layout.js", "renderer.js", "orbit.js", "layout-worker.js"):
            with self.subTest(asset=asset):
                self.assertEqual(browser.get(f"/agent-desk/assets/orbit/{asset}").status_code, 200)

    def test_seed_upgrade_is_idempotent_and_preserves_infernum(self):
        workspace_path = self.root / "playground"
        with patch.object(orbit_project, "available", return_value=False):
            before = playground.Playground(workspace_path).state("infernum")
        workspace = playground.Playground(workspace_path)
        after = workspace.state("infernum")
        self.assertEqual([item["id"] for item in after["projects"]], ["infernum", "orbit"])
        for field in ("project", "stages", "variants", "artifacts", "reviews", "events", "stage_order"):
            self.assertEqual(before[field], after[field], field)
        orbit = workspace.state("orbit")
        self.assertEqual(len(orbit["stages"]), 5)
        self.assertEqual(set(orbit["stage_order"]), {entry["id"] for entry in orbit["stages"]})
        self.assertEqual(orbit, playground.Playground(workspace_path).state("orbit"))
        self.assertEqual(workspace.state()["project"]["id"], "infernum")
        preview = next(a for a in orbit["artifacts"] if a["type"] == "preview")
        anonymous = TestClient(api.app)
        self.assertEqual(anonymous.get(preview["url"]).status_code, 401)
        response = self.client.get(preview["url"])
        self.assertEqual(response.status_code, 200)
        csp = response.headers["Content-Security-Policy"]
        self.assertIn("sandbox allow-scripts", csp)
        self.assertIn("default-src 'none'", csp)
        self.assertIn("worker-src blob:", csp)
        self.assertIn("ORBIT", response.text)
        self.assertIn("orbit-demo", response.text)
        self.assertEqual(response.content, orbit_project.demo_html())


if __name__ == "__main__":
    unittest.main()
