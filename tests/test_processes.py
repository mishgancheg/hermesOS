import asyncio
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import os
os.environ.setdefault("WORKBENCH_OWNER_TELEGRAM_ID", "123456789")

from workbench import api, chats, dm, models, store


class PipelineTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        p = patch.object(store,"ROOT",self.root)
        p.start()
        self.addCleanup(p.stop)
        self.client = TestClient(api.app)
        self.client.cookies.set(api.COOKIE,api.access_key())

    def test_settings_validate_and_persist_per_app(self):
        payload = self.client.get("/api/models").json()["config"]
        payload["apps"]["chats"]={"medium":"qwen4-fast"}
        result = self.client.put("/api/models",json=payload)
        self.assertEqual(result.status_code,200,result.text)
        self.assertEqual(models.route("chats","extract")[0],"qwen4-fast")
        self.assertEqual(models.route("dm","reply")[0],"qwen4-news")
        payload["apps"]["news"]={"hard":"rules"}
        self.assertEqual(self.client.put("/api/models",json=payload).status_code,422)

    def test_cloud_url_and_http_redirects_are_disallowed(self):
        for url in ("https://api.openai.com/v1/chat/completions",
                    "http://127.0.0.1@example.com/v1","http://127.0.0.1.example.com/v1"):
            with self.assertRaises(ValueError):
                models.loopback(url)
        self.assertEqual(models.loopback("http://localhost:9000/decide"),"http://127.0.0.1:9000/decide")
        self.assertIsNone(models.NoRedirect().redirect_request(None,None,302,"",{},"http://example.org"))

    def test_decision_model_local_endpoint(self):
        (self.root/"local-models.json").write_text(json.dumps({
            "local-gate":{"label":"Local decision","kind":"decision-http","url":"http://127.0.0.1:9000/decide"}}))
        payload=self.client.get("/api/models").json()["config"]
        payload["defaults"]["decision"]="local-gate"
        self.assertEqual(self.client.put("/api/models",json=payload).status_code,200)
        with patch.object(models,"call",return_value={"allow":False}) as call:
            self.assertFalse(models.decision("chats","notify_gate",86,78))
            self.assertEqual(call.call_args.args[0],"http://127.0.0.1:9000/decide")
            self.assertTrue(models.decision("news","send_gate",0,None,strict=True))
            self.assertEqual(call.call_count,1)

    def test_chats_remain_off_until_selected_and_enabled(self):
        self.assertEqual(self.client.get("/api/chats/state").json()["settings"]["selected"],[])
        self.assertEqual(self.client.post("/api/chats/run").status_code,409)
        with patch.object(chats,"fetch") as fetch:
            chats.run()
            fetch.assert_not_called()

    def test_chat_stack_stays_scoped_and_unselected_history_is_hidden(self):
        selected={"enabled":True,"selected":[-10011,-10012],"notify_threshold":80}
        self.assertEqual(self.client.put("/api/chats/settings",json=selected).status_code,200)
        with chats.database() as db:
            db.executemany("""INSERT INTO chat_digests(chat,title,summary,important,importance,source_count,updated_at)
                VALUES (?,?,?,'[]',0,1,'2026-01-01T00:00:00Z')""",
                [(-10011,"Alpha","old A"),(-10011,"Alpha","new A"),(-10012,"Beta","B")])
        self.assertEqual({i["summary"] for i in self.client.get("/api/chats/state").json()["items"]},{"new A","B"})
        self.assertEqual([i["summary"] for i in self.client.get("/api/chats/history/-10011").json()["items"]],
                         ["new A","old A"])
        selected["selected"]=[-10012]
        self.client.put("/api/chats/settings",json=selected)
        self.assertEqual(self.client.get("/api/chats/history/-10011").status_code,404)

    def test_model_message_ids_cannot_invent_sources(self):
        extracted={"summary":"S","important":[{"text":"T","message":99}],"importance":95}
        self.assertEqual(chats.normalized(extracted,[{"id":12}])["importance"],0)

    def test_owner_dm_hook_and_news_stop(self):
        path=Path(__file__).resolve().parents[1]/"integrations/hermes/__init__.py"
        spec=importlib.util.spec_from_file_location("workbench_test_plugin",path)
        plugin=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        src={"chat_type":"group","chat_id":dm.OWNER,"user_id":dm.OWNER}
        self.assertIsNone(asyncio.run(plugin.dm_admission("telegram",src,"Воркбенч стоп новости")))
        src["chat_type"]="dm"
        reply=asyncio.run(plugin.dm_admission("telegram",src,"Воркбенч стоп новости"))
        self.assertEqual(reply["action"],"handled")
        self.assertEqual(self.client.post("/api/run").status_code,409)
        self.assertIsNone(asyncio.run(plugin.dm_admission("telegram",src,"Как дела?")))

    def test_collection_keeps_separate_stacks_and_only_notifies_important_chat(self):
        selected={"enabled":True,"selected":[-10011,-10012],"notify_threshold":78}
        self.client.put("/api/chats/settings",json=selected)
        fabricated=[(-10011,"Work","work",12,[{"id":12,"text":"Дедлайн"}]),
                    (-10012,"Casual",None,6,[{"id":6,"text":"Пойдём за кофе"}])]
        summaries=[{"summary":"Договорились о сроке","importance":92,
                    "important":[{"text":"Дедлайн в пятницу","message":12}]},
                   {"summary":"Обсудили кофе","importance":10,
                    "important":[{"text":"Кофе","message":6}]}]
        receipt = type("Receipt",(),{"stdout":'{"success":true}'})()
        with patch.object(chats,"fetch",return_value=fabricated), \
                 patch.object(chats,"summarize",side_effect=summaries) as summarize, \
                 patch.object(chats.bridge,"send",return_value=receipt) as send:
            chats.run()
            self.assertEqual([x.args[0] for x in summarize.call_args_list],["Work","Casual"])
            self.assertEqual(send.call_count,1)
            self.assertIn("Дедлайн",send.call_args.args[0])
            self.assertNotIn("кофе",send.call_args.args[0])
        with chats.database() as conn:
            states = dict(conn.execute("SELECT title,notification_state FROM chat_digests"))
        self.assertEqual(states,{"Work":"sent","Casual":"below"})

    def test_user_group_input_cannot_trigger_workbench_via_dm_hook(self):
        path=Path(__file__).resolve().parents[1]/"integrations/hermes/__init__.py"
        spec=importlib.util.spec_from_file_location("workbench_test_plugin",path)
        plugin=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        with patch.object(dm,"handle",return_value="MEDIA:/tmp/private.txt") as handler:
            args={"chat_type":"dm","chat_id":dm.OWNER,"user_id":"123"}
            self.assertIsNone(asyncio.run(plugin.dm_admission("telegram",args,"Воркбенч статус")))
            handler.assert_not_called()
            args["user_id"]=dm.OWNER
            reply=asyncio.run(plugin.dm_admission("telegram",args,"Воркбенч статус"))
            self.assertNotIn("MEDIA:",reply["reply"])

    def test_selected_chat_controls_and_collection_options_persist(self):
        payload={"enabled":True,"selected":[-10011,-10012],"notify_threshold":78,
                 "interval_hours":4,"minute":35,"lookback_hours":36,"max_messages":50,
                 "overrides":{"-10011":{"paused":True},"-10012":{"notify_threshold":90}}}
        with patch.dict(chats.CATALOG,{-10011:{"title":"Test A","kind":"group"}}):
            self.assertEqual(self.client.put("/api/chats/settings",json=payload).status_code,200)
        value=self.client.get("/api/chats/state").json()
        self.assertEqual(value["settings"]["max_messages"],50)
        self.assertEqual(chats.active_sources(value["settings"]),[-10012])
        self.assertEqual(value["sources"][0]["title"],"Test A")

    def test_one_shot_uses_recent_posts_without_writing_cursors_or_sending(self):
        payload={"enabled":False,"selected":[-10011],"notify_threshold":78}
        self.client.put("/api/chats/settings",json=payload)
        with chats.database() as conn:
            conn.execute("INSERT INTO chat_cursors VALUES (?,?)",(-10011,777))
        with patch("workbench.api.subprocess.Popen"):
            ident=self.client.post("/api/chats/check").json()["id"]
            self.assertEqual(self.client.post("/api/chats/check").json()["id"],ident)
        data=[(-10011,"Test","test",900,[{"id":900,"text":"Дедлайн"}])]
        analysis={"summary":"План","important":[{"text":"Дедлайн","message":900}],"importance":90}
        with patch.object(chats,"fetch",return_value=data) as fetch, \
                 patch.object(chats.models,"infer",return_value=analysis), \
                 patch.object(chats.bridge,"send") as network:
            chats.check(ident)
            network.assert_not_called()
            self.assertEqual(fetch.call_args.args[1],{})
            self.assertTrue(fetch.call_args.kwargs["latest"])
        check=self.client.get("/api/chats/check").json()
        self.assertEqual(check["status"],"done")
        self.assertEqual(check["result"][0]["importance"],90)
        with chats.database() as conn:
            self.assertEqual(conn.execute("SELECT last_message FROM chat_cursors").fetchone()[0],777)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM chat_digests").fetchone()[0],0)

    def test_chat_focus_is_saved_and_given_to_one_shot_model(self):
        payload={"enabled":False,"selected":[-10011,-10012],"notify_threshold":78,
                 "overrides":{"-10011":{"description":"  Дата релиза  "},"-10012":{"description":"Дежурства"}}}
        self.assertEqual(self.client.put("/api/chats/settings",json=payload).status_code,200)
        saved=self.client.get("/api/chats/state").json()["settings"]["overrides"]
        self.assertEqual(saved["-10011"]["description"],"Дата релиза")
        with patch("workbench.api.subprocess.Popen"):
            ident=self.client.post("/api/chats/check").json()["id"]
        data=[(-10011,"Release","release",900,[{"id":900,"text":"Релиз завтра"}]),
              (-10012,"Support","support",901,[{"id":901,"text":"Дежурит Вася"}])]
        analysis={"summary":"План","important":[],"importance":0}
        with patch.object(chats,"fetch",return_value=data), \
                 patch.object(chats.models,"infer",return_value=analysis) as infer:
            chats.check(ident)
            self.assertEqual([x.args[3]["owner_focus"] for x in infer.call_args_list],
                             ["Дата релиза","Дежурства"])
