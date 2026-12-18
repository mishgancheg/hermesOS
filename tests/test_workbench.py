"""Integration checks with a temporary store and synthetic, local-only data."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from workbench import api, chats, devils, schedules, store, worker


class WorkbenchTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = patch.object(store, "ROOT", Path(temporary.name))
        root.start()
        self.addCleanup(root.stop)
        self.client = TestClient(api.app)
        self.addCleanup(self.client.close)

    def authenticate(self):
        response = self.client.post("/api/login", json={"key": api.access_key()})
        self.assertEqual(response.status_code, 200, response.text)

    def test_owner_can_remove_a_building_without_losing_its_tasks(self):
        node = devils.create_node("workshop", "Кузница", 30, 30, "sloboda")
        task = devils.create_task(node["id"], "Проверка", "Проверить синтетическую задачу")
        building_url = f"/api/devils/nodes/{node['id']}"
        origin = {"Origin": "http://testserver"}
        self.assertEqual(self.client.delete(building_url, headers=origin).status_code, 401)
        self.authenticate()
        self.assertEqual(self.client.delete(building_url, headers={"Origin": "https://else.test"}).status_code, 403)
        with patch.object(devils, "service_agents", return_value=[]), \
             patch.object(devils, "codex_state", return_value={"available": False}):
            self.assertEqual(self.client.get("/api/devils").json()["nodes"][0]["id"], node["id"])
            self.assertEqual(self.client.delete(building_url, headers=origin).json(), {"ok": True})
            state = self.client.get("/api/devils").json()
        self.assertEqual(state["nodes"], [])
        self.assertEqual(state["tasks"][0]["id"], task["id"])
        self.assertEqual(self.client.delete(building_url, headers=origin).status_code, 200)
        self.assertEqual(self.client.delete("/api/devils/nodes/999", headers=origin).status_code, 404)
        detail = self.client.get(f"/api/devils/tasks/{task['id']}").json()
        self.assertEqual(detail["messages"][0]["text"], "Проверить синтетическую задачу")
        self.assertEqual(self.client.patch(building_url, json={"name": "Переименование"}).status_code, 422)
        self.assertEqual(self.client.post("/api/devils/tasks", json={
            "node_id": node["id"], "title": "Новая", "description": "Проверка",
        }).status_code, 422)

    def story(self, number, base=50, tags=("дизайн",)):
        with store.connection() as conn:
            post = conn.execute(
                """INSERT INTO posts(channel,message,title,published,body,url,metadata)
                   VALUES (1,?,'Тестовый канал','2026-12-15T12:00:00+00:00','Локальный прототип',
                           'https://t.me/fixture/1','{}')""",
                (number,),
            ).lastrowid
            story = conn.execute(
                """INSERT INTO stories(post,fingerprint,headline,summary,usefulness,tags,base)
                   VALUES (?,?,'Рабочий стол','Прототип окна','Повторить у себя',?,?)""",
                (post, f"fixture-{number}", json.dumps(tags), base),
            ).lastrowid
            conn.execute("INSERT INTO analysis VALUES (?,?)", (post, story))
            return story

    def test_api_requires_authentication_and_rejects_cross_origin_write(self):
        for endpoint in ("/api/state", "/api/feed", "/api/logs"):
            with self.subTest(endpoint=endpoint):
                self.assertEqual(self.client.get(endpoint).status_code, 401)
        self.assertEqual(self.client.post("/api/login", json={"key": "invalid"}).status_code, 401)
        self.authenticate()
        unchanged = self.client.get("/api/state").json()["settings"]
        self.assertIsNone(unchanged["threshold"])
        request = self.client.put(
            "/api/preferences",
            headers={"Origin": "https://example.com"},
            json={**unchanged, "threshold": 70},
        )
        self.assertEqual(request.status_code, 403)
        self.assertIsNone(self.client.get("/api/state").json()["settings"]["threshold"])

    def test_existing_access_key_requires_authenticated_same_origin_post(self):
        key = "synthetic-workbench-access-key"
        key_file = store.ROOT / "access-key"
        key_file.write_text(key + "\n", encoding="utf-8")
        original_mtime = key_file.stat().st_mtime_ns
        endpoint = "/api/settings/access-key"
        origin = {"Origin": "http://testserver"}

        page = self.client.get("/")
        self.assertEqual(page.status_code, 200)
        self.assertNotIn(key, page.text)
        anonymous = self.client.post(endpoint, headers=origin)
        self.assertEqual(anonymous.status_code, 401)
        self.assertNotIn(key, anonymous.text)

        login = self.client.post("/api/login", json={"key": key})
        self.assertEqual(login.json(), {"ok": True})
        foreign = self.client.post(endpoint, headers={"Origin": "https://else.test"})
        self.assertEqual(foreign.status_code, 403)
        self.assertNotIn(key, foreign.text)
        self.assertEqual(self.client.get(endpoint).status_code, 405)
        state = self.client.get("/api/state")
        self.assertEqual(state.status_code, 200)
        self.assertNotIn(key, state.text)

        response = self.client.post(endpoint, headers=origin)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"key": key})
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertNotIn("Set-Cookie", response.headers)
        self.assertEqual(key_file.read_text(encoding="utf-8"), key + "\n")
        self.assertEqual(key_file.stat().st_mtime_ns, original_mtime)

    def test_preferences_persist_and_validate_an_explicit_zero_threshold(self):
        self.authenticate()
        prefs = {"threshold": 0, "topics": {"дизайн": -8}, "notes": "Только факты", "send_enabled": False}
        self.assertEqual(self.client.put("/api/preferences", json=prefs).status_code, 200)
        with store.connection() as conn:
            self.assertEqual(store.settings(conn), prefs)
        invalid = self.client.put("/api/preferences", json={**prefs, "threshold": 101})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(self.client.get("/api/state").json()["settings"], prefs)

    def test_feedback_search_and_explicit_weight_precedence(self):
        first = self.story(1, tags=("дизайн", "разработка"))
        self.story(2, base=20, tags=("другое",))
        self.authenticate()
        self.assertEqual(self.client.post(f"/api/story/{first}/feedback", json={"value": 1}).status_code, 200)
        response = self.client.get("/api/feed", params={"q": "ПРОТОТИП", "tag": "дизайн", "marked": True})
        result = response.json()
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["items"][0]["rating"]["score"], 58)
        prefs = self.client.get("/api/state").json()["settings"]
        self.assertEqual(
            self.client.put("/api/preferences", json={**prefs, "topics": {"дизайн": -5}}).status_code, 200
        )
        story = self.client.get(f"/api/story/{first}").json()
        self.assertEqual(story["rating"]["score"], 49)
        self.assertEqual(story["sources"][0]["title"], "Тестовый канал")
        self.assertEqual(self.client.post("/api/memory/reset").status_code, 200)
        self.assertEqual(self.client.get("/api/state").json()["memory"], {})

    def test_disabled_threshold_delivers_every_score_and_is_idempotent(self):
        low, high = self.story(1, base=0), self.story(2, base=100)
        with (
            patch.object(worker, "send_original", return_value="Переслано") as original,
            patch.object(worker, "send_hermes") as explanation,
        ):
            worker.deliver()
            worker.deliver()
        self.assertEqual([call.args[0]["id"] for call in original.call_args_list], [high, low])
        self.assertEqual(explanation.call_count, 2)
        with store.connection() as conn:
            self.assertEqual(
                {(r["original_state"], r["explanation_state"]) for r in store.story_rows(conn)},
                {("sent", "sent")},
            )

    def test_strict_threshold_and_uncertain_explanation_are_not_replayed(self):
        at_threshold, higher = self.story(1, base=40), self.story(2, base=41)
        with store.connection() as conn:
            conn.execute("INSERT INTO settings VALUES ('threshold','40')")
        with (
            patch.object(worker, "send_original", return_value="Переслано") as original,
            patch.object(worker, "send_hermes", side_effect=TimeoutError) as explanation,
        ):
            with self.assertRaises(TimeoutError):
                worker.deliver()
            worker.deliver()
        self.assertEqual([call.args[0]["id"] for call in original.call_args_list], [higher])
        self.assertEqual(explanation.call_count, 1)
        with store.connection() as conn:
            rows = {r["id"]: r for r in store.story_rows(conn)}
        self.assertEqual(rows[at_threshold]["original_state"], "pending")
        self.assertEqual(rows[higher]["original_state"], "sent")
        self.assertEqual(rows[higher]["explanation_state"], "uncertain")

    def test_web_manual_run_uses_preview(self):
        self.authenticate()
        with patch.object(api.subprocess, "Popen") as process:
            self.assertEqual(self.client.post("/api/run").status_code, 202)
            self.assertEqual(process.call_args.args[0][-2:], ["workbench.worker", "--preview"])

    def test_busy_news_worker_reports_to_collection_log(self):
        self.authenticate()
        with patch.object(worker.fcntl,"flock",side_effect=BlockingIOError), \
                patch.object(worker,"collect") as collect:
            worker.run(send=False)
        collect.assert_not_called()
        self.assertIn("сборка уже обрабатывается",self.client.get("/api/logs").json()[0]["message"])

    def test_registered_app_schedules_use_hermes_and_keep_source_settings(self):
        self.authenticate()
        jobs={"news":{"id":"news-job","enabled":True,"schedule":{"expr":"0 19 * * *"}},
              "chats":{"id":"chats-job","enabled":True,"schedule":{"expr":"15 * * * *"}}}
        with chats.database() as conn:
            conn.execute("INSERT INTO settings VALUES ('chats',?)",(json.dumps({"selected":[-10011]}),))
        with patch.object(schedules,"registered_jobs",return_value=jobs), \
                patch.object(schedules.subprocess,"run") as command:
            self.assertEqual(self.client.get("/api/schedules/news").json()["hour"],19)
            response=self.client.put("/api/schedules/news",json={"enabled":False,"interval_hours":24,"hour":19,"minute":0})
            self.assertEqual(response.status_code,200)
            self.assertEqual(command.call_args.args[0][1:],["cron","pause","news-job"])
            response=self.client.put("/api/schedules/chats",json={"enabled":True,"interval_hours":2,"hour":0,"minute":30})
            self.assertEqual(response.status_code,200)
            self.assertEqual(command.call_args.args[0][1:],["cron","edit","chats-job","--schedule","30 */2 * * *"])
        with chats.database() as conn:
            settings=chats.settings(conn)
            self.assertEqual((settings["selected"],settings["enabled"],settings["interval_hours"]),([-10011],True,2))


if __name__ == "__main__":
    unittest.main()
