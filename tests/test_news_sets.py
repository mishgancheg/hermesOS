import asyncio
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.error import URLError

from fastapi.testclient import TestClient

from workbench import api, attachments, collections, news_history, store, worker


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

    def test_removed_sources_keep_history_and_overrides_when_they_return(self):
        direct={"kind":"channel","id":-1001,"title":"Прямой канал"}
        folder={"kind":"folder","id":9,"title":"Папка"}
        folder_channel=-1002
        data={"title":"История","sources":[direct,folder]}
        ident=self.client.post("/api/news/collections",json=data).json()["id"]
        params={"collection":ident}
        depth="/api/news/history-depth"
        resolve="/api/news/resolve"
        edit=f"/api/news/collections/{ident}"
        old_date="2026-12-01T10:00:00+00:00"

        def source_depths(response):
            self.assertEqual(response.status_code,200,response.text)
            return {item["id"]:item for item in response.json()["sources"]}

        self.assertEqual(set(source_depths(self.client.get(depth,params=params))),{-1001})
        with patch.object(news_history,"resolve",return_value=(None,{
                -1001:direct,folder_channel:{"title":"Канал папки"}})):
            self.assertEqual(set(source_depths(self.client.post(resolve,params=params))),{-1001,folder_channel})
        self.assertEqual(self.client.put(depth,params=params,json={"depth":8,
            "overrides":{"-1001":2,str(folder_channel):3}}).status_code,200)
        with collections.scope(ident),store.connection() as conn:
            news_history.save_posts(conn,[(-1001,20,direct["title"],old_date,"История",
                                           "https://t.me/one/20",{})],archived=True)
            conn.execute("INSERT INTO news_backfill VALUES (?,?,?,0)",(-1001,20,old_date))

        response=self.client.put(edit,json=data | {"sources":[folder]})
        self.assertEqual(response.status_code,200,response.text)
        self.assertEqual(source_depths(self.client.get(depth,params=params)),{})
        with patch.object(news_history,"resolve",return_value=(None,{folder_channel:{"title":"Канал папки"}})):
            self.assertEqual(set(source_depths(self.client.post(resolve,params=params))),{folder_channel})
        self.assertEqual(self.client.put(depth,params=params,json={"depth":12,
            "overrides":{str(folder_channel):3}}).status_code,200)
        self.assertEqual(self.client.get("/api/archive",params=params).json()["total"],1)

        response=self.client.put(edit,json=data)
        self.assertEqual(response.status_code,200,response.text)
        response=self.client.get(depth,params=params)
        direct_history=source_depths(response)[-1001]
        self.assertEqual((direct_history["depth"],direct_history["oldest_at"]),(2,old_date))
        self.assertEqual(response.json()["oldest_at"],old_date)
        self.assertIsNone(self.client.get(depth).json()["oldest_at"])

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

    def test_attachment_timeouts_preserve_posts_and_both_cursors(self):
        source=SimpleNamespace(id=-1001,title="Канал",entity=SimpleNamespace(megagroup=False,username="one"),
                               is_channel=True,input_entity="input")
        published=datetime.now(timezone.utc)
        filenames=["download.txt","summary.txt","wrapped.txt","empty.txt"]

        def posts(ids):
            for ident,name in zip(ids,[*filenames,None]):
                file=SimpleNamespace(name=name,mime_type="text/plain") if name else None
                yield SimpleNamespace(id=ident,date=published,raw_text=f"Новость {ident}",media=name,
                                      views=0,forwards=0,replies=None,file=file)

        seen=[]

        class Adapter:
            async def __aenter__(self): return self
            async def __aexit__(self,*_): return False
            async def is_user_authorized(self): return True
            def client(self): return self

            async def iter_dialogs(self):
                yield source

            async def iter_messages(self,_entity,*,min_id=None,max_id=None,**_):
                seen.append((min_id,max_id))
                for post in posts(range(7,12) if min_id is not None else range(5,0,-1)):
                    yield post

            async def iter_download(self,media,*,request_size):
                if media=="download.txt":
                    raise TimeoutError("private Telegram details")
                yield b" " if media=="empty.txt" else b"document"

        with store.connection() as conn:
            collections.initialize_local(conn)
            conn.execute("INSERT INTO cursors VALUES (?,?)",(-1001,6))
            news_history.save_posts(conn,[(-1001,6,source.title,published.isoformat(),"Новость 6",
                                           "https://t.me/one/6",{})])
        config=collections.load("main")
        with patch.object(news_history,"resolve",return_value=(Adapter(),{-1001:{}})), \
                patch.object(attachments.models,"infer",side_effect=[
                    TimeoutError("private model details"),URLError(TimeoutError("private model details")),
                    TimeoutError("private model details"),URLError(TimeoutError("private model details")),
                ]) as infer:
            asyncio.run(worker.collect(config))
            self.assertEqual(asyncio.run(news_history.fetch(config,None))[0]["count"],5)

        self.assertEqual(seen,[(6,None),(None,6)])
        self.assertEqual(infer.call_count,4)
        with store.connection() as conn:
            self.assertEqual(conn.execute("SELECT message FROM cursors").fetchone()[0],11)
            self.assertEqual(conn.execute("SELECT oldest_id FROM news_backfill").fetchone()[0],1)
            self.assertEqual(conn.execute("SELECT count(*) FROM news_history_posts").fetchone()[0],5)
            rows={row["message"]:row for row in conn.execute("SELECT message,body,metadata FROM posts")}
        self.assertEqual(set(rows),set(range(1,12)))
        for ids in (range(7,12),range(5,0,-1)):
            for ident,name,note in zip(ids,[*filenames,None],[
                    "Истекло время загрузки вложения","Истекло время ожидания описания вложения",
                    "Истекло время ожидания описания вложения","В документе не найдено содержимое",None]):
                self.assertEqual(rows[ident]["body"],f"Новость {ident}")
                self.assertEqual(json.loads(rows[ident]["metadata"]).get("attachment"),
                                 {"name":name,"note":note} if name else None)

    def test_history_editor_leaves_forward_queue_alone(self):
        published="2026-12-01T10:00:00+00:00"
        with store.connection() as conn:
            collections.initialize_local(conn)
            news_history.save_posts(conn,[(-1001,8,"Канал",published,"Текущая публикация","https://t.me/one/8",{})])
            news_history.save_posts(conn,[(-1001,7,"Канал",published,"Архивный пост","https://t.me/one/7",{})],archived=True)
            historical_id=conn.execute("SELECT id FROM posts WHERE message=7").fetchone()[0]
        row={"id":historical_id,"headline":"История","summary":"Итог","usefulness":"Причина",
             "tags":[],"base":55,"duplicate":None}
        with patch.object(worker.evidence,"enrich",return_value=0), \
                patch.object(worker.model,"editor",return_value=[row]) as editor:
            worker.analyze(manual=True,history_only=True)
        self.assertEqual([post["id"] for post in editor.call_args.args[0]],[historical_id])
        with store.connection() as conn:
            story=conn.execute("SELECT post,original_state,explanation_state FROM stories").fetchone()
            self.assertEqual(tuple(story),(historical_id,"archived","archived"))
