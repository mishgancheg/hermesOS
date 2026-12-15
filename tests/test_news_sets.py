import asyncio
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from workbench import api, collections, news_history, store


class NewsSetsTest(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        p=patch.object(store,"ROOT",Path(temp.name))
        p.start()
        self.addCleanup(p.stop)
        self.client=TestClient(api.app)
        self.client.cookies.set(api.COOKIE,api.access_key())

    def test_collection_scopes_news_and_preferences(self):
        data={"title":"Инструменты","sources":[{"kind":"folder","id":9,"title":"Tools"}]}
        response=self.client.post("/api/news/collections",json=data)
        self.assertEqual(response.status_code,201,response.text)
        ident=response.json()["id"]
        self.assertFalse(self.client.get("/api/state",params={"collection":ident}).json()["settings"]["read_enabled"])
        self.assertEqual(self.client.put("/api/preferences",params={"collection":ident},
            json={"threshold":77,"topics":{"ai":5},"notes":"Инструменты","send_enabled":False}).status_code,200)
        self.assertEqual(self.client.get("/api/state",params={"collection":ident}).json()["settings"]["threshold"],77)
        self.assertIsNone(self.client.get("/api/state").json()["settings"]["threshold"])
        with collections.scope(ident),store.connection() as conn:
            collections.initialize_local(conn)
            news_history.save_posts(conn,[(-1001,20,"Канал","2026-12-01T10:00:00+00:00","Описание",
                                           "https://t.me/one/20",{})],archived=True)
        self.assertEqual(self.client.get("/api/archive",params={"collection":ident}).json()["total"],1)
        self.assertEqual(self.client.get("/api/archive").json()["total"],0)

    def test_two_history_clicks_progress_without_touching_forward_cursor(self):
        source=SimpleNamespace(id=-1001,title="Канал",entity=SimpleNamespace(megagroup=False,username="one"),
                               is_channel=True,input_entity="input")
        messages=[SimpleNamespace(id=i,date=datetime(2026,12,i,tzinfo=timezone.utc),raw_text=f"Новость {i}",
                                  media=None,views=0,forwards=0,replies=None,file=None) for i in range(1,8)]
        seen=[]
        async def dialogs():
            yield source
        async def read(_entity,*,max_id,limit):
            seen.append((max_id,limit))
            current=[m for m in reversed(messages) if not max_id or m.id<max_id]
            for m in current[:limit]:
                yield m
        class Adapter:
            async def __aenter__(self): return self
            async def __aexit__(self,*_): return False
            async def is_user_authorized(self): return True
            def iter_dialogs(self): return dialogs()
            def iter_messages(self,*a,**kw): return read(*a,**kw)
            def client(self): return self
        with collections.scope("main"),store.connection() as conn:
            collections.initialize_local(conn)
            news_history.remember(conn,[source])
            collections.save_depth(conn,4,{"-1001":2})
            conn.execute("INSERT INTO cursors VALUES (?,?)",(-1001,7))
            news_history.save_posts(conn,[(-1001,7,"Канал",messages[-1].date.isoformat(),"Новость 7",
                                           "https://t.me/one/7",{})])
        cfg=collections.load("main")
        with patch.object(news_history,"resolve",return_value=(Adapter(),{-1001:{}})):
            first=asyncio.run(news_history.fetch(cfg,None))
            second=asyncio.run(news_history.fetch(cfg,-1001))
        self.assertEqual((first[0]["count"],second[0]["count"]),(2,2))
        self.assertEqual(seen,[(7,2),(5,2)])
        with store.connection() as conn:
            self.assertEqual(conn.execute("SELECT message FROM cursors").fetchone()[0],7)
            self.assertEqual(conn.execute("SELECT count(*) FROM news_history_posts").fetchone()[0],4)
            self.assertEqual(collections.depth_snapshot(conn)["oldest_at"],messages[2].date.isoformat())
