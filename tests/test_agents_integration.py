import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from workbench import agents, api, config, store


class AgentsIntegrationTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "cron/jobs.json"
        self.path.parent.mkdir()
        self.original = [{"id": ident, "name": ident, "enabled": True,
                          "schedule": {"expr": "15 */2 * * *"}, "deliver": "local"}
                         for ident in sorted(agents.PROTECTED | {"ffffffffffff"})]
        self.write(self.original)
        for target in (patch.object(store, "ROOT", self.root),
                       patch.object(config, "hermes_home", return_value=self.root),
                       patch.object(api, "access_key", return_value="isolated"),
                       patch.object(agents, "command", side_effect=self.cli)):
            target.start()
            self.addCleanup(target.stop)
        self.client = TestClient(api.app)
        self.client.cookies.set(api.COOKIE, "isolated")

    def write(self, rows):
        self.path.write_text(json.dumps({"jobs": rows}))

    def cli(self, action, *args):
        rows = list(agents.jobs().values())
        if action == "create":
            ident = "123456abcdef"
            rows.append({"id": ident, "name": args[1], "deliver": args[3],
                         "schedule": {"expr": args[-2]}, "prompt": args[-1],
                         "enabled": True})
            self.write(rows)
            return "Created job: " + ident
        job = next(row for row in rows if row["id"] == args[0])
        if action == "edit":
            job["schedule"] = {"expr": args[2]}
        elif action == "pause":
            job.update(enabled=False, state="paused")
        elif action == "resume":
            job.update(enabled=True, state="scheduled")
        elif action == "remove":
            rows.remove(job)
        self.write(rows)
        return ""

    def test_read_only(self):
        self.assertEqual(TestClient(api.app).get("/api/agents").status_code, 401)
        for job in self.original:
            path = "/api/agents/" + job["id"]
            self.assertEqual(self.client.get(path).status_code, 200)
            self.assertEqual(self.client.delete(path).status_code, 403)
            self.assertEqual(self.client.put(path + "/schedule", json={}).status_code, 403)
            self.assertEqual(self.client.post(path + "/toggle").status_code, 403)
            self.assertEqual(self.client.post(path + "/run").status_code, 403)
        self.assertEqual(list(agents.jobs().values()), self.original)

    def test_lifecycle(self):
        response = self.client.post("/api/agents", json={"name": "Test", "prompt": "OK"})
        self.assertEqual(response.status_code, 201)
        job = response.json()
        self.assertTrue(job["managed"])
        path = "/api/agents/" + job["id"]
        self.assertEqual(self.client.get(path).json()["deliver"], "local")
        self.assertEqual(self.client.put(path + "/schedule", json={"interval_hours": 2,
                         "minute": 30}).json()["schedule"]["expression"], "30 */2 * * *")
        self.assertFalse(self.client.post(path + "/toggle").json()["enabled"])
        self.assertTrue(self.client.post(path + "/toggle").json()["enabled"])
        with patch.object(agents.subprocess, "Popen") as run:
            self.assertEqual(self.client.post(path + "/run").status_code, 202)
            self.assertEqual(run.call_args.args[0][-2:], ["run", job["id"]])
        self.assertEqual(self.client.delete(path).status_code, 200)
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(list(agents.jobs().values()), self.original)


if __name__ == "__main__":
    unittest.main()
