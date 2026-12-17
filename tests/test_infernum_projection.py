import json
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from workbench import api, chats, collections, devils, infernum_projection, playground, store


PRIVATE = "PRIVATE_55188355_ТЕКСТ"
SAMPLE_TIME = 1773039570


class InfernumProjectionTest(unittest.TestCase):
    def setUp(self):
        state = tempfile.TemporaryDirectory()
        self.addCleanup(state.cleanup)
        self.root = Path(state.name)
        for target in (
            patch.object(store, "ROOT", self.root),
            patch.object(api, "access_key", return_value="infernum-local-test"),
            patch.object(infernum_projection, "telemetry", infernum_projection.EndpointTelemetry()),
        ):
            target.start()
            self.addCleanup(target.stop)
        self.client = TestClient(api.app)
        self.client.cookies.set(api.COOKIE, "infernum-local-test")

    def populate(self, at):
        db = self.root / "workbench.sqlite"
        with sqlite3.connect(db) as conn:
            conn.executescript(store.SCHEMA + chats.SCHEMA + collections.SCHEMA + devils.SCHEMA)
            conn.execute("INSERT INTO settings (key,value) VALUES (?,?)", ("chats", json.dumps({
                "selected": [887766554433], "notes": PRIVATE, "enabled": True,
            })))
            conn.execute("INSERT INTO posts VALUES (1,7788998899,9191009,?,?,?,?,'{}')",
                         (PRIVATE, infernum_projection.iso(at), PRIVATE, "https://private.example/" + PRIVATE))
            conn.execute("""INSERT INTO stories(id,post,fingerprint,headline,summary,usefulness,tags,base)
                VALUES(1,1,?,?,?,?,'[]',80)""", (PRIVATE, PRIVATE, PRIVATE, PRIVATE))
            conn.execute("INSERT INTO news_collections VALUES ('main',?,?)", (PRIVATE, json.dumps([88977766])))
            conn.executemany("INSERT INTO events(at,level,stage,message) VALUES (?,?,?,?)", (
                (infernum_projection.iso(at - 35), "info", "Запуск", "Начат новостной процесс"),
                (infernum_projection.iso(at - 22), "info", "Сбор", PRIVATE),
                (infernum_projection.iso(at - 20), "info", PRIVATE, PRIVATE),
            ))
            conn.execute("INSERT INTO chat_events(at,level,stage,message) VALUES (?,'error','Ошибка',?)",
                         (infernum_projection.iso(at - 18), PRIVATE))
            conn.execute("INSERT INTO chat_sources_meta VALUES (887766554433,?,?)", (PRIVATE, PRIVATE))
            conn.execute("""INSERT INTO devils_tasks(node_id,title,description,status,created_at,updated_at,thread_id,reply)
                VALUES (1,?,?,'queued',?,?,?,?)""",
                (PRIVATE, PRIVATE, infernum_projection.iso(at - 160), infernum_projection.iso(at - 16), PRIVATE, PRIVATE))
        target = self.root / "playground"
        target.mkdir()
        with sqlite3.connect(target / "playground.sqlite") as conn:
            conn.executescript(playground.SCHEMA)
            conn.executemany("""INSERT INTO events(project_id,type,at,actor,correlation_id,data)
                VALUES(?,?,?,?,?,?)""", (
                ("infernum", "run.completed", infernum_projection.iso(at - 5), PRIVATE, PRIVATE,
                 json.dumps({"hidden": PRIVATE})),
                ("unrelated-project", "run.failed", infernum_projection.iso(at - 3), "runtime", PRIVATE, "{}"),
                ("infernum", "run.completed", infernum_projection.iso(at - 2), "system", PRIVATE, "{}"),
                ("infernum", PRIVATE, infernum_projection.iso(at - 1), PRIVATE, PRIVATE, "{}"),
            ))

    def test_authentication_prefix_and_get_only(self):
        gateway = FastAPI()
        gateway.mount("/agent-desk", api.app)
        browser = TestClient(gateway)
        url = "/agent-desk/api/infernum/projection"
        self.assertEqual(browser.get(url).status_code, 401)
        browser.cookies.set(api.COOKIE, "infernum-local-test", path="/agent-desk/")
        result = browser.get(url)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.headers["Cache-Control"], "no-store")
        self.assertFalse(result.json()["demo"])
        self.assertEqual(browser.post(url, json={}).status_code, 405)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_existing_database_only_and_content_free_history(self):
        self.populate(SAMPLE_TIME)
        originals = {path: path.read_bytes() for path in self.root.rglob("*.sqlite")}
        with (
            patch.object(store, "connection", side_effect=AssertionError("writer called")),
            patch.object(chats, "adapter", side_effect=AssertionError("Telegram called")),
            patch.object(devils, "service_agents", side_effect=AssertionError("process probe called")),
        ):
            result = infernum_projection.snapshot(at=SAMPLE_TIME)
        self.assertEqual({path: path.read_bytes() for path in originals}, originals)
        raw = json.dumps(result, ensure_ascii=False)
        for marker in (PRIVATE, "7788998899", "9191009", "887766554433", "88977766",
                       "private.example", "unrelated-project"):
            self.assertNotIn(marker, raw)
        self.assertEqual(len(result["topologySnapshot"]["services"]), 7)
        self.assertEqual(len(result["topologySnapshot"]["edges"]), 12)
        status = result["runtimeState"]["services"]
        self.assertEqual(status["telegram"]["status"], "active")
        self.assertEqual(status["telegram"]["metrics"], {"collections": 1})
        self.assertEqual(status["archive"]["status"], "fault")
        self.assertEqual(status["drafts"]["status"], "queued")
        self.assertEqual(status["hermes"]["status"], "unavailable")
        self.assertFalse(status["models"]["unitsAvailable"])
        self.assertEqual(status["feed"]["metrics"], {"stories": 1})
        history = result["history"]
        self.assertEqual([entry["type"] for entry in history],
                         ["run.completed", "task.queued", "worker.failed", "collection.completed", "worker.started"])
        expired = infernum_projection.snapshot(at=SAMPLE_TIME + 1800)
        self.assertEqual(expired["runtimeState"]["services"]["telegram"]["status"], "unavailable")
        self.assertEqual(expired["runtimeState"]["services"]["drafts"]["status"], "unavailable")

    def test_http_metrics_are_scoped_by_authenticated_route_template(self):
        self.populate(time.time())
        self.assertEqual(TestClient(api.app).get("/api/feed").status_code, 401)
        self.assertEqual(self.client.get("/api/feed", params={"q": PRIVATE}).status_code, 200)
        self.assertEqual(self.client.get("/api/unknown", params={"q": PRIVATE}).status_code, 404)
        self.assertEqual(self.client.get("/api/devils/tasks/9988776655").status_code, 404)
        result = self.client.get("/api/infernum/projection").json()
        self.assertNotIn(PRIVATE, json.dumps(result))
        self.assertNotIn("9988776655", json.dumps(result))
        activity = result["runtimeState"]["edges"]
        self.assertEqual(activity["feed-request"]["requests"], 1)
        self.assertEqual(activity["feed-response"]["requests"], 1)
        self.assertEqual(activity["feed-request"]["status"], "idle")
        self.assertEqual(activity["drafts-request"]["status"], "fault")
        self.assertEqual(activity["drafts-request"]["failures"], 1)
        self.assertEqual(activity["telegram-link-request"]["status"], "unavailable")

    def test_telemetry_caps_data_per_route_and_expires_old_evidence(self):
        ledger = infernum_projection.telemetry
        route = ("GET", "/api/models")
        for index in range(120):
            ledger.observe(*route, 502 if index == 119 else 200, at=10 * index)
        ledger.observe("GET", "/api/devils/tasks/9988776655", 200, at=1190)
        ledger.observe(*route, 401, at=1190)
        vote = ledger.snapshot(1190)
        self.assertEqual(set(vote), {"models"})
        self.assertEqual(vote["models"]["requests"], 30)
        self.assertEqual(vote["models"]["failures"], 1)
        self.assertEqual(vote["models"]["status"], "fault")
        self.assertEqual(ledger.snapshot(1501), {})
