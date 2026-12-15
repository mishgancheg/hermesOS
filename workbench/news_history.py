"""News source discovery and backward archive scans."""
import argparse
import asyncio
import fcntl
import json
from datetime import datetime, timedelta, timezone
from urllib.error import URLError

from . import attachments, collections, store
from .chats import telegram_lock


def now():
    return datetime.now(timezone.utc).isoformat()


def adapter():
    from hermes_telegram_listener.config import Settings
    from hermes_telegram_listener.telegram import TelethonAdapter
    return TelethonAdapter(Settings.from_env())


async def catalog():
    with telegram_lock(wait=False):
        client=adapter()
        return [dict(x,kind="folder") for x in await client.list_folders()]+[
            dict(x,kind="channel") for x in await client.list_channels()]


async def resolve(config):
    client=adapter()
    sources={}
    for source in config["sources"]:
        if source["kind"]=="folder":
            sources.update({c["id"]:c for c in await client.folder_channels(source["id"])})
        else:
            sources[source["id"]]=source
    return client,sources


async def get_record(post,dialog,*,media=True):
    body=post.raw_text or ""
    if not body and not post.media:
        return None
    username=getattr(dialog.entity,"username",None)
    slug=username or f"c/{str(dialog.id).removeprefix('-100')}"
    metadata={"views":post.views,"forwards":post.forwards,
              "replies":getattr(post.replies,"replies",None),
              "media":type(post.media).__name__ if post.media else None,"username":username}
    return (dialog.id,post.id,dialog.title,post.date.isoformat(),body,f"https://t.me/{slug}/{post.id}",metadata)


async def attach(client,post,record):
    try:
        file=await attachments.download(client,post) if post.file else None
    except TimeoutError:
        record[-1]["attachment"]={"name":getattr(post.file,"name",None) or "attachment",
                                  "note":"Истекло время загрузки вложения"}
        return True
    if not file:
        return False
    data,name,mime=file
    try:
        summary=await asyncio.to_thread(attachments.summarize,"news",data,name,mime)
        record[-1]["attachment"]={"name":name,"description":summary["summary"]}
    except attachments.AttachmentError as error:
        record[-1]["attachment"]={"name":name,"note":str(error)}
    except (TimeoutError,URLError) as error:
        if isinstance(error,URLError) and not isinstance(error.reason,TimeoutError):
            raise
        record[-1]["attachment"]={"name":name,"note":"Истекло время ожидания описания вложения"}
    return True


def enqueue(channel):
    with store.connection() as conn:
        collections.initialize_local(conn)
        conn.execute("BEGIN IMMEDIATE")
        queued=conn.execute("""SELECT id FROM news_history_runs WHERE status IN ('queued','running')
                                  AND created_at>=? ORDER BY id DESC LIMIT 1""",
                            ((datetime.now(timezone.utc)-timedelta(minutes=30)).isoformat(),)).fetchone()
        if queued:
            return queued["id"],False
        ident=conn.execute("INSERT INTO news_history_runs(created_at,status,channel) VALUES (?,'queued',?)",
                           (now(),channel)).lastrowid
    return ident,True


def finish(ident,status,result):
    with store.connection() as conn:
        collections.initialize_local(conn)
        conn.execute("UPDATE news_history_runs SET status=?, finished_at=?, result=? WHERE id=?",
                     (status,now(),json.dumps(result,ensure_ascii=False),ident))


def remember(conn, dialogs):
    conn.execute("DELETE FROM news_sources_meta")
    conn.executemany("INSERT INTO news_sources_meta VALUES (?,?)",[(d.id,d.title) for d in dialogs])


def save_posts(conn,records,archived=False):
    for record in records:
        cursor=conn.execute("""INSERT OR IGNORE INTO posts(channel,message,title,published,body,url,metadata)
                    VALUES(?,?,?,?,?,?,?)""",(*record[:-1],json.dumps(record[-1],ensure_ascii=False)))
        if archived and cursor.rowcount:
            conn.execute("INSERT INTO news_history_posts VALUES (?)",(cursor.lastrowid,))


async def fetch(config,channel):
    client_adapter,sources=await resolve(config)
    result=[]
    async with client_adapter.client() as client:
        if not await client.is_user_authorized():
            raise RuntimeError("Требуется пользовательская сессия Telegram")
        dialogs=[d async for d in client.iter_dialogs() if d.id in sources
                 and d.is_channel and not getattr(d.entity,"megagroup",False)]
        with store.connection() as conn:
            collections.initialize_local(conn)
            remember(conn,dialogs)
            depth=collections.depth_settings(conn)
        for dialog in dialogs:
            if channel is not None and dialog.id!=channel:
                continue
            with store.connection() as conn:
                history=conn.execute("SELECT * FROM news_backfill WHERE channel=?",(dialog.id,)).fetchone()
                boundary=conn.execute("SELECT message FROM posts WHERE channel=? ORDER BY message LIMIT 1",
                                      (dialog.id,)).fetchone()
            if history and history["exhausted"]:
                result.append({"title":dialog.title,"count":0,"status":"empty"})
                continue
            before=history["oldest_id"] if history else boundary["message"] if boundary else 0
            limit=depth["overrides"].get(str(dialog.id),depth["depth"])
            records=[]
            raw=0
            first=oldest=0
            oldest_at=None
            files=0
            async for post in client.iter_messages(dialog.input_entity,max_id=before,limit=limit):
                if not first:
                    first=post.id
                oldest,oldest_at=post.id,post.date.isoformat()
                raw+=1
                record=await get_record(post,dialog)
                if record is None:
                    continue
                if post.file and files<4:
                    files+=await attach(client,post,record)
                records.append(record)
            with store.connection() as conn:
                collections.initialize_local(conn)
                save_posts(conn,records,archived=True)
                conn.execute("""INSERT INTO news_backfill VALUES(?,?,?,?) ON CONFLICT(channel)
                    DO UPDATE SET oldest_id=excluded.oldest_id,
                    oldest_at=coalesce(excluded.oldest_at,news_backfill.oldest_at),
                    exhausted=excluded.exhausted""",(dialog.id,oldest or before,oldest_at,int(raw<limit)))
                if not before and first:
                    conn.execute("INSERT OR IGNORE INTO cursors VALUES(?,?)",(dialog.id,first))
            result.append({"title":dialog.title,"count":len(records),"status":"ok" if raw else "empty"})
    if not result:
        raise ValueError("Нет доступных каналов сборки для чтения")
    return result


def run(collection,ident):
    from . import worker
    with collections.scope(collection) as cfg:
        root=store.root_path()
        root.mkdir(mode=0o700,parents=True,exist_ok=True)
        with (root/"worker.lock").open("a") as lock:
            try:
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:
                finish(ident,"error",[{"status":"error","message":"Сборка уже обрабатывается"}])
                return
            with store.connection() as conn:
                collections.initialize_local(conn)
                row=conn.execute("SELECT channel FROM news_history_runs WHERE id=? AND status='queued'",(ident,)).fetchone()
                if not row:
                    return
                conn.execute("UPDATE news_history_runs SET status='running' WHERE id=?",(ident,))
            try:
                with telegram_lock(wait=False):
                    results=asyncio.run(fetch(cfg,row["channel"]))
                worker.analyze(manual=True,history_only=True)
            except BlockingIOError:
                finish(ident,"error",[{"status":"error","message":"Telegram уже занят сбором"}])
                return
            except Exception:
                finish(ident,"error",[{"status":"error","message":"Не удалось завершить чтение истории"}])
                return
            finish(ident,"done",results)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("collection")
    parser.add_argument("run",type=int)
    args=parser.parse_args()
    run(args.collection,args.run)
