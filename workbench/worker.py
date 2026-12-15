"""Collect, analyze and deliver one bounded news run."""
import argparse
import asyncio
import fcntl
import hashlib
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from . import attachments, bridge, collections, config, evidence, model, models, news_history, store
from .chats import telegram_lock

LINK = config.public_url()
BATCH = 14
PASSES = 8


def reading():
    with store.connection() as conn:
        return store.settings(conn).get("read_enabled",True)


async def collect(config=None):
    config=config or collections.load(collections.DEFAULT_ID)
    adapter,sources=await news_history.resolve(config)
    if not sources:
        raise RuntimeError("Нет доступных каналов сборки")
    with store.connection() as conn:
        collections.initialize_local(conn)
        cursors=dict(conn.execute("SELECT channel,message FROM cursors"))
        depth=collections.depth_settings(conn)
    after=datetime.now(timezone.utc)-timedelta(days=1)
    count=0
    async with adapter.client() as client:
        if not await client.is_user_authorized():
            raise RuntimeError("Требуется пользовательская сессия Telegram")
        dialogs=[d async for d in client.iter_dialogs() if d.id in sources and d.is_channel
                 and not getattr(d.entity,"megagroup",False)]
        with store.connection() as conn:
            collections.initialize_local(conn)
            news_history.remember(conn,dialogs)
        for dialog in dialogs:
            if not reading():
                break
            cursor=cursors.get(dialog.id,0)
            last=cursor
            records=[]
            files=0
            limit=depth["overrides"].get(str(dialog.id),depth["depth"])
            async for post in client.iter_messages(dialog.input_entity,min_id=cursor,reverse=True,
                    limit=limit,offset_date=None if cursor else after):
                if post.file and files>=4:
                    break
                last=max(last,post.id)
                record=await news_history.get_record(post,dialog)
                if record is not None:
                    files+=await news_history.attach(client,post,record) if post.file else 0
                    records.append(record)
            with store.connection() as conn:
                news_history.save_posts(conn,records)
                count+=len(records)
                if last:
                    conn.execute("""INSERT INTO cursors VALUES(?,?) ON CONFLICT(channel)
                        DO UPDATE SET message=max(message,excluded.message)""",(dialog.id,last))
    store.log("Сбор", f"{config['title']} · {len(sources)} каналов, {count} новых публикаций")


def analyze(manual=False, *, history_only=False):
    for _ in range(PASSES):
        if not manual and not reading():
            break
        with store.connection() as conn:
            collections.initialize_local(conn)
            posts = [dict(r) for r in conn.execute("""SELECT p.id,p.title,p.body,p.published,p.metadata,
                EXISTS(SELECT 1 FROM news_history_posts hp WHERE hp.post=p.id) AS archived
                FROM posts p LEFT JOIN analysis a ON a.post=p.id WHERE a.post IS NULL
                AND (?=0 OR EXISTS(SELECT 1 FROM news_history_posts hp WHERE hp.post=p.id))
                ORDER BY p.published,p.id LIMIT ?""",(history_only,BATCH))]
            prefs = store.settings(conn)
            recent = [dict(r) for r in conn.execute(
                "SELECT post AS id,headline FROM stories ORDER BY id DESC LIMIT 50")]
        if not posts:
            break
        for p in posts:
            p["body"] = p["body"][:5800]
            p["metadata"] = json.loads(p["metadata"])
        checked = evidence.enrich(posts)
        rows = model.editor(posts,prefs["notes"],recent)
        with store.connection() as conn:
            for r in rows:
                original = next(p for p in posts if p["id"] == r["id"])
                normalized = re.sub(r"\s+"," ",original["body"]).strip().casefold()
                identical = normalized if len(normalized) > 160 else f"post:{r['id']}"
                fingerprint = hashlib.sha256(identical.encode()).hexdigest()
                canonical = (conn.execute("SELECT canonical FROM analysis WHERE post=?",(r["duplicate"],)).fetchone()
                             if r["duplicate"] else None)
                if not canonical or canonical[0] is None:
                    canonical = conn.execute("SELECT id FROM stories WHERE fingerprint=?",(fingerprint,)).fetchone()
                if canonical:
                    sid = canonical[0]
                else:
                    delivery="archived" if original["archived"] else "pending"
                    sid = conn.execute("""INSERT INTO stories(post,fingerprint,headline,summary,usefulness,tags,base,
                        original_state,explanation_state) VALUES (?,?,?,?,?,?,?,?,?)""",
                        (r["id"],fingerprint,r["headline"],r["summary"],r["usefulness"],
                         json.dumps(r["tags"],ensure_ascii=False),r["base"],delivery,delivery)).lastrowid
                conn.execute("INSERT INTO analysis VALUES(?,?)",(r["id"],sid))
        store.log("Агент",f"Разобрано публикаций: {len(posts)} · проверено ссылок GitHub: {checked}")


def set_delivery(story, field, state, detail=""):
    if field not in {"original_state","explanation_state"}:
        raise ValueError(field)
    with store.connection() as conn:
        conn.execute(f"UPDATE stories SET {field}=?, delivery_detail=? WHERE id=?",(state,detail,story))


def send_hermes(text):
    result = json.loads(bridge.send(text).stdout)
    if not result.get("success"):
        raise RuntimeError("Hermes не подтвердил отправку")


def send_original(story):
    from dotenv import dotenv_values
    from pathlib import Path
    username = story["metadata"].get("username")
    from_chat = f"@{username}" if username else str(story["channel"])
    token = dotenv_values(config.hermes_home()/".env").get("TELEGRAM_BOT_TOKEN")
    if not token:
        raise RuntimeError("Hermes Telegram не настроен")
    request = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/forwardMessage",
        urllib.parse.urlencode({"chat_id":bridge.OWNER,"from_chat_id":from_chat,
                                "message_id":story["message"]}).encode())
    try:
        with urllib.request.urlopen(request,timeout=18) as response:
            if json.load(response).get("ok"):
                return "Переслано из канала"
            raise RuntimeError("Telegram не подтвердил пересылку")
    except urllib.error.HTTPError as error:
        if error.code not in (400,403):
            raise RuntimeError(f"Ошибка Telegram HTTP {error.code}") from None
    send_hermes(f"Из канала «{story['channel_title']}»\n{story['url']}\n\n"
                f"{story['body'][:2600] or story['summary']}")
    return "Показан текст и ссылка: Telegram не разрешил пересылку"


def deliver(collection=collections.DEFAULT_ID):
    with store.connection() as conn:
        prefs = store.settings(conn)
        if not prefs["send_enabled"]:
            store.log("Telegram","Отправка выключена")
            return
        ordered = sorted(store.story_rows(conn),key=lambda s:(-s["rating"]["score"],-s["id"]))
    selected = 0
    query = "?" if collection==collections.DEFAULT_ID else f"?collection={collection}&"
    for position, s in enumerate(ordered):
        with store.connection() as conn:
            live = store.settings(conn)
            if not live["send_enabled"] or not live.get("read_enabled",True):
                break
        if s["explanation_state"] != "pending" or s["original_state"] not in ("pending","sent"):
            continue
        if (s["original_state"] == "pending" and prefs["threshold"] is not None
                and not models.decision("news","send_gate",s["rating"]["score"],prefs["threshold"],strict=True)):
            continue
        links = [f"• {x['headline']} — {LINK}{query}story={x['id']}"
                 for x in ordered[position + 1:position + 4]]
        if s["original_state"] == "pending":
            set_delivery(s["id"],"original_state","sending")
            try:
                detail = send_original(s)
            except Exception:
                set_delivery(s["id"],"original_state","uncertain","Проверь чат перед повтором")
                store.log("Telegram",f"Новость #{s['id']}: доставка оригинала не подтверждена","error")
                raise
            set_delivery(s["id"],"original_state","sent",detail)
        else:
            detail = s["delivery_detail"]
        set_delivery(s["id"],"explanation_state","sending",detail)
        text = f"Зачем это тебе\n{s['usefulness']}\n\nКарточка новости: {LINK}{query}story={s['id']}"
        if links:
            text += "\n\nСледом по рейтингу\n" + "\n".join(links)
        try:
            send_hermes(text)
        except Exception:
            set_delivery(s["id"],"explanation_state","uncertain","Проверь чат перед повтором")
            store.log("Telegram",f"Новость #{s['id']}: доставка объяснения не подтверждена","error")
            raise
        set_delivery(s["id"],"explanation_state","sent",detail)
        selected += 1
        store.log("Telegram",f"Новость #{s['id']} · {detail}")
    store.log("Telegram",f"Отправлено новостей: {selected}")


def run(send=True, collection=collections.DEFAULT_ID):
    with collections.scope(collection) as cfg:
        run_scoped(send,cfg)


def run_scoped(send,config):
    root=store.root_path()
    root.mkdir(mode=0o700,parents=True,exist_ok=True)
    with (root/"worker.lock").open("a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            message = "Запуск пропущен: сборка уже обрабатывается"
            store.log("Запуск",message)
            print(message)
            return
        with store.connection() as conn:
            can_read = store.settings(conn).get("read_enabled",True)
        if not can_read:
            print("Чтение новостей выключено")
            return
        store.log("Запуск","Начат новостной процесс")
        stage = "Сбор Telegram"
        try:
            with telegram_lock():
                asyncio.run(collect(config))
            stage = "Разбор новостей"
            analyze()
            if send:
                stage = "Доставка"
                deliver(config["id"])
        except Exception as error:
            store.log(stage, f"Сбой процесса: {type(error).__name__}", "error")
            raise SystemExit(f"Сбой процесса: {type(error).__name__}") from None
        store.log("Запуск","Новостной процесс завершён")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--preview",action="store_true",help="Собрать и разобрать без отправки")
    parser.add_argument("--collection",default=collections.DEFAULT_ID)
    parser.add_argument("--all",action="store_true")
    args=parser.parse_args()
    if args.all:
        for config in collections.all_collections():
            try:
                run(not args.preview,config["id"])
            except SystemExit as error:
                print(error,file=sys.stderr)
    else:
        run(not args.preview,args.collection)
