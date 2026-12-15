"""Authenticated local API and desktop shell."""
import asyncio
import hmac
import json
import secrets
import subprocess
import sys
from urllib.parse import urlsplit
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from . import access, chats, collections as news_sets, config, models, news_history, store

app = FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
static = Path(__file__).resolve().parents[1]/"static"
app.mount("/assets",StaticFiles(directory=static),name="assets")
COOKIE = "workbench_session"


def access_key():
    store.ROOT.mkdir(mode=0o700,parents=True,exist_ok=True)
    file = store.ROOT/"access-key"
    if not file.exists():
        try:
            file.touch(mode=0o600,exist_ok=False)
            file.write_text(secrets.token_urlsafe(34))
        except FileExistsError:
            pass
    return file.read_text().strip()


def require(request: Request):
    key = request.cookies.get(COOKIE,"")
    expected = access_key()
    if not expected or not hmac.compare_digest(key.encode(),expected.encode()):
        raise HTTPException(401,"Войди по личной ссылке от Hermes")
    # SameSite rejects foreign form posts. The origin check also blocks same-site sibling origins.
    if request.method not in ("GET","HEAD","OPTIONS"):
        origin = request.headers.get("origin")
        allowed = {f"{scheme}://{request.headers.get('host')}" for scheme in ("http","https")}
        if origin and origin not in allowed:
            raise HTTPException(403,"Неверный источник запроса")


@app.middleware("http")
async def headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; "
        "script-src 'self'; style-src 'self'; form-action 'self'"
    )
    return response


class Login(BaseModel):
    key: str = Field(max_length=100)


@app.post("/api/login")
def login(data:Login, request:Request, response:Response):
    expected = access_key()
    if not expected or (not hmac.compare_digest(data.key.encode(),expected.encode()) and not access.redeem(data.key)):
        raise HTTPException(401,"Неверный ключ")
    response.set_cookie(COOKIE,expected,max_age=30*24*3600,httponly=True,
                        secure=request.url.scheme=="https",samesite="strict",
                        path=urlsplit(config.public_url()).path or "/")
    return {"ok":True}


@app.get("/")
def index():
    return FileResponse(static/"index.html")


@contextmanager
def news_scope(collection):
    try:
        news_sets.load(collection)
    except ValueError as error:
        raise HTTPException(404,str(error)) from error
    with news_sets.scope(collection) as cfg:
        yield cfg


@app.get("/api/state", dependencies=[Depends(require)])
def state(collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        return {"settings":store.settings(conn),"memory":store.learned(conn),
                "posts":conn.execute("SELECT COUNT(*) FROM posts").fetchone()[0],
                "stories":conn.execute("SELECT COUNT(*) FROM stories").fetchone()[0],
                "latest": next((dict(r) for r in conn.execute(
                    "SELECT * FROM events ORDER BY id DESC LIMIT 1")),None)}


@app.get("/api/feed", dependencies=[Depends(require)])
def feed(q:str="",tag:str="",marked:bool=False,sort:Literal["rating","recent"]="recent",offset:int=0,collection:str="main"):
    q = q.casefold().strip()
    with news_scope(collection),store.connection() as conn:
        stories = [s for s in store.story_rows(conn)
                   if (not q or q in " ".join((s["headline"],s["summary"],s["body"],s["channel_title"],*s["tags"])).casefold())
                   and (not tag or tag in s["tags"]) and (not marked or s["feedback"]==1)]
    stories.sort(key=lambda i:(i["rating"]["score"],i["published"]) if sort=="rating" else (i["published"],i["id"]),
                 reverse=True)
    offset = max(0,offset)
    return {"items":stories[offset:offset+36],"total":len(stories)}


@app.get("/api/story/{story_id}", dependencies=[Depends(require)])
def story(story_id:int,collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        result = next((s for s in store.story_rows(conn) if s["id"]==story_id),None)
        if not result:
            raise HTTPException(404,"Новость не найдена")
        result["sources"] = [dict(r) for r in conn.execute(
            """SELECT p.title,p.url,p.published FROM posts p JOIN analysis a ON a.post=p.id
               WHERE a.canonical=? ORDER BY p.published""",(story_id,))]
    return result


class Feedback(BaseModel):
    value: Literal[-1,0,1]


@app.post("/api/story/{story_id}/feedback", dependencies=[Depends(require)])
def feedback(story_id:int,data:Feedback,collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        recorded = conn.execute("UPDATE stories SET feedback=? WHERE id=?",(data.value,story_id))
        if not recorded.rowcount:
            raise HTTPException(404,"Новость не найдена")
    return {"ok":True}


class Preferences(BaseModel):
    threshold: Annotated[int, Field(ge=0,le=100)] | None
    topics: dict[Annotated[str, Field(min_length=1,max_length=35)],Annotated[int, Field(ge=-40,le=40)]]
    notes: str = Field(max_length=2000)
    send_enabled: bool
    read_enabled: bool | None = None


@app.put("/api/preferences", dependencies=[Depends(require)])
def preferences(data:Preferences,collection:str="main"):
    from .bridge import HERMES
    old_read = False
    with news_scope(collection),store.connection() as conn:
        old_read = store.settings(conn).get("read_enabled",True)
        conn.executemany("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                         [(k,json.dumps(v,ensure_ascii=False)) for k,v in data.model_dump(exclude_unset=True).items()])
    job_file = store.ROOT/"news-job-id"
    if data.read_enabled is not None and data.read_enabled != old_read and job_file.exists():
        job = job_file.read_text().strip()
        active = False
        for item in news_sets.all_collections():
            with news_sets.scope(item["id"]),store.connection() as conn:
                active = active or store.settings(conn).get("read_enabled",True)
        action = "resume" if active else "pause"
        try:
            subprocess.run([str(HERMES),"cron",action,job],capture_output=True,timeout=12,check=True)
        except (OSError,subprocess.SubprocessError) as error:
            with news_scope(collection):
                store.log("Настройки","Чтение обновлено, не удалось обновить расписание","error")
            raise HTTPException(503,"Настройки сохранены. Hermes не подтвердил изменение расписания.") from error
    with news_scope(collection):
        store.log("Настройки","Сохранены настройки интересов и Telegram")
    return {"ok":True}


@app.post("/api/memory/reset", dependencies=[Depends(require)])
def forget(collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        conn.execute("UPDATE stories SET feedback=0")
    with news_scope(collection):
        store.log("Настройки","Сброшены оценки новостей")
    return {"ok":True}


@app.get("/api/logs", dependencies=[Depends(require)])
def logs(collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM events ORDER BY id DESC LIMIT 160")]


@app.post("/api/run", dependencies=[Depends(require)],status_code=202)
def run(collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        if not store.settings(conn).get("read_enabled",True):
            raise HTTPException(409,"Сначала включи чтение в настройках новостей")
    args=[sys.executable,"-m","workbench.worker","--preview"]
    if collection!="main":
        args.extend(("--collection",collection))
    subprocess.Popen(args,
                     cwd=static.parent,stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
    return {"ok":True}


@app.get("/api/archive", dependencies=[Depends(require)])
def archive(q:str="",offset:int=0,collection:str="main"):
    q = q.casefold().strip()
    with news_scope(collection),store.connection() as conn:
        conn.create_function("fold",1,str.casefold,deterministic=True)
        args = (q,q)
        where = "instr(fold(p.title), ?) > 0 OR instr(fold(p.body), ?) > 0"
        total = conn.execute(f"SELECT count(*) FROM posts p WHERE {where}",args).fetchone()[0]
        rows = [dict(r) for r in conn.execute(
            f"""SELECT p.id,p.title,p.published,substr(p.body,1,420) AS excerpt,a.canonical
                FROM posts p LEFT JOIN analysis a ON p.id=a.post
                WHERE {where} ORDER BY p.published DESC,p.id DESC LIMIT 36 OFFSET ?""",
            (*args,max(0,offset)))]
    return {"items":rows,"total":total}


@app.get("/api/post/{post_id}", dependencies=[Depends(require)])
def post(post_id:int,collection:str="main"):
    with news_scope(collection),store.connection() as conn:
        row=conn.execute("""SELECT p.*,a.canonical FROM posts p LEFT JOIN analysis a
                            ON p.id=a.post WHERE p.id=?""",(post_id,)).fetchone()
        if not row:
            raise HTTPException(404,"Публикация не найдена")
    return dict(row)


class SourceSettings(BaseModel):
    paused: bool = False
    notify_threshold: int | None = Field(default=None,ge=0,le=100)
    description: Annotated[str, StringConstraints(strip_whitespace=True,max_length=1000)] = ""


class ChatSettings(BaseModel):
    enabled: bool
    selected: list[int] = Field(max_length=30)
    notify_threshold: int = Field(ge=0,le=100)
    overrides: dict[str,SourceSettings] | None = None
    interval_hours: Literal[1,2,3,4,6,8,12,24] | None = None
    minute: int | None = Field(default=None,ge=0,le=59)
    lookback_hours: int | None = Field(default=None,ge=1,le=168)
    max_messages: int | None = Field(default=None,ge=1,le=240)


@app.get("/api/chats/state", dependencies=[Depends(require)])
def chats_state():
    with chats.database() as conn:
        return chats.snapshot(conn)


@app.get("/api/chats/catalog", dependencies=[Depends(require)])
def chats_catalog():
    try:
        return asyncio.run(asyncio.wait_for(chats.catalog(),timeout=20))
    except Exception as error:
        if chats.CATALOG:
            return {"items":list(chats.CATALOG.values()),"cached":True}
        raise HTTPException(503,"Список чатов Telegram временно недоступен") from error


@app.put("/api/chats/settings", dependencies=[Depends(require)])
def chats_settings(data:ChatSettings):
    from .bridge import HERMES
    with chats.database() as conn:
        previous = chats.settings(conn)
        cfg = {**previous,**data.model_dump(exclude_none=True)}
        cfg["selected"] = list(dict.fromkeys(cfg["selected"]))
        cfg["overrides"] = {str(i):cfg["overrides"][str(i)] for i in cfg["selected"] if str(i) in cfg["overrides"]}
        job = store.ROOT/"chats-job-id"
        if job.exists() and any(previous[k]!=cfg[k] for k in ("interval_hours","minute")):
            interval = cfg["interval_hours"]
            hour = "0" if interval==24 else "*" if interval==1 else f"*/{interval}"
            schedule = f"{cfg['minute']} {hour} * * *"
            try:
                subprocess.run([str(HERMES),"cron","edit",job.read_text().strip(),
                                "--schedule",schedule],capture_output=True,timeout=12,check=True)
            except (OSError,subprocess.SubprocessError) as error:
                raise HTTPException(503,"Hermes не подтвердил новое расписание") from error
        chats.remember_sources(conn,cfg["selected"])
        conn.execute("INSERT INTO settings VALUES ('chats',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     (json.dumps(cfg,ensure_ascii=False),))
    chats.event("Настройки",f"Выбрано чатов: {len(cfg['selected'])}")
    return {"ok":True}


@app.get("/api/chats/check", dependencies=[Depends(require)])
def latest_chat_check():
    with chats.database() as conn:
        return chats.check_snapshot(conn)


@app.post("/api/chats/check", dependencies=[Depends(require)],status_code=202)
def chat_check():
    with chats.database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        cfg = chats.settings(conn)
        if not chats.active_sources(cfg):
            raise HTTPException(409,"Нужен хотя бы один выбранный чат без паузы")
        pending=chats.check_snapshot(conn)
        if pending and pending["status"] in ("queued","running"):
            return {"id":pending["id"]}
        ident=conn.execute("INSERT INTO chat_checks(status,started_at) VALUES ('queued',?)",
                           (chats.utcnow(),)).lastrowid
    try:
        subprocess.Popen([sys.executable,"-m","workbench.chats","--check",str(ident)],
                         cwd=static.parent,stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
    except OSError as error:
        chats.finish_check(ident,"error",[{"title":"Проверка","status":"error","message":"Не удалось запустить процесс"}])
        raise HTTPException(503,"Не удалось запустить проверку") from error
    return {"id":ident}


@app.get("/api/chats/logs", dependencies=[Depends(require)])
def chats_logs():
    with chats.database() as conn:
        return [dict(row) for row in conn.execute("SELECT * FROM chat_events ORDER BY id DESC LIMIT 100")]


@app.post("/api/chats/run", dependencies=[Depends(require)],status_code=202)
def chats_run():
    with chats.database() as conn:
        cfg = chats.settings(conn)
    if not cfg["enabled"] or not cfg["selected"]:
        raise HTTPException(409,"В настройках выбери чаты и включи чтение")
    subprocess.Popen([sys.executable,"-m","workbench.chats","--preview"],
                     cwd=static.parent,stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
    return {"ok":True}


class ModelsSettings(BaseModel):
    defaults: dict[str,str]
    apps: dict[str,dict[str,str]]
    dm_enabled: bool


@app.get("/api/models", dependencies=[Depends(require)])
def get_models():
    with store.connection() as conn:
        config = models.config(conn)
    return {"catalog":[{"id":key,"label":entry.get("label",key),"kind":entry.get("kind","llm"),"vision":entry.get("vision",False)}
                       for key,entry in models.catalog().items()],"config":config,"steps":models.STEPS}


@app.put("/api/models", dependencies=[Depends(require)])
def put_models(body:ModelsSettings):
    value = body.model_dump()
    if set(value["defaults"]) != set(models.LEVELS) or set(value["apps"]) != set(models.STEPS):
        raise HTTPException(422,"Нужны все уровни и приложения")
    try:
        models.validate(value)
    except ValueError as error:
        raise HTTPException(422,str(error)) from error
    with store.connection() as conn:
        conn.execute("INSERT INTO settings VALUES ('models',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     (json.dumps(value,ensure_ascii=False),))
    return {"ok":True}


@app.get("/api/chats/history/{chat_id}", dependencies=[Depends(require)])
def chats_history(chat_id:int):
    with chats.database() as conn:
        if chat_id not in chats.settings(conn)["selected"]:
            raise HTTPException(404,"Чат не выбран")
        items = [dict(r) for r in conn.execute(
            "SELECT * FROM chat_digests WHERE chat=? ORDER BY id DESC LIMIT 25",(chat_id,))]
    for item in items:
        item["important"] = json.loads(item["important"])
    return {"items":items}


@app.post("/api/attachment", dependencies=[Depends(require)])
async def read_attachment(request:Request, name:str, app:Literal["news","chats","dm"]="dm", question:str=""):
    from . import attachments
    data=bytearray()
    async for chunk in request.stream():
        if len(data)+len(chunk)>attachments.LIMIT:
            raise HTTPException(413,"Файл больше 10 МБ")
        data.extend(chunk)
    try:
        return await asyncio.to_thread(attachments.summarize,app,bytes(data),name,
                                       request.headers.get("content-type",""),question)
    except attachments.AttachmentError as error:
        raise HTTPException(422,str(error)) from error
    except Exception as error:
        raise HTTPException(503,"Локальная модель не завершила разбор вложения") from error


class NewsSource(BaseModel):
    kind: Literal["folder","channel"]
    id: int
    title: str = Field(max_length=180)


class NewsCollection(BaseModel):
    title: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=80)]
    sources: list[NewsSource] = Field(min_length=1,max_length=30)


class NewsDepth(BaseModel):
    depth: Annotated[int, Field(ge=1,le=120)]
    overrides: dict[str, Annotated[int, Field(ge=1,le=120)]] = Field(default_factory=dict)


class HistoryRequest(BaseModel):
    channel: int | None = None


@app.get("/api/news/collections",dependencies=[Depends(require)])
def news_collections():
    return {"items":news_sets.all_collections()}


@app.get("/api/news/catalog",dependencies=[Depends(require)])
def news_catalog():
    try:
        return {"items":asyncio.run(asyncio.wait_for(news_history.catalog(),timeout=25))}
    except Exception as error:
        raise HTTPException(503,"Каталог Telegram занят или недоступен") from error


def update_collection(data,ident=None):
    if any((source.kind=="channel" and source.id>=0) or (source.kind=="folder" and source.id<=0)
           for source in data.sources):
        raise HTTPException(422,"Недействительный идентификатор источника")
    try:
        return news_sets.save(data.title,[source.model_dump() for source in data.sources],ident)
    except ValueError as error:
        raise HTTPException(422,str(error)) from error


@app.post("/api/news/collections",dependencies=[Depends(require)],status_code=201)
def create_news_collection(data:NewsCollection):
    return update_collection(data)


@app.put("/api/news/collections/{ident}",dependencies=[Depends(require)])
def change_news_collection(ident:str,data:NewsCollection):
    return update_collection(data,ident)


@app.get("/api/news/history-depth",dependencies=[Depends(require)])
def news_depth(collection:str="main"):
    with news_scope(collection) as cfg,store.connection() as conn:
        return news_sets.depth_snapshot(conn,cfg)


@app.post("/api/news/resolve",dependencies=[Depends(require)])
def resolve_news_sources(collection:str="main"):
    from .chats import telegram_lock
    with news_scope(collection) as cfg:
        try:
            with telegram_lock(wait=False):
                _,sources=asyncio.run(asyncio.wait_for(news_history.resolve(cfg),timeout=30))
        except Exception as error:
            raise HTTPException(503,"Не удалось обновить список каналов") from error
        with store.connection() as conn:
            news_sets.initialize_local(conn)
            conn.execute("DELETE FROM news_sources_meta")
            conn.executemany("""INSERT INTO news_sources_meta VALUES (?,?) ON CONFLICT(channel)
                  DO UPDATE SET title=excluded.title""",[(k,v.get("title","")) for k,v in sources.items()])
            return news_sets.depth_snapshot(conn,cfg)


@app.put("/api/news/history-depth",dependencies=[Depends(require)])
def set_news_depth(data:NewsDepth,collection:str="main"):
    with news_scope(collection) as cfg,store.connection() as conn:
        try:
            news_sets.save_depth(conn,data.depth,data.overrides,cfg)
        except ValueError as error:
            raise HTTPException(422,str(error)) from error
    return {"ok":True}


@app.post("/api/news/backfill",dependencies=[Depends(require)],status_code=202)
def news_backfill(data:HistoryRequest,collection:str="main"):
    with news_scope(collection) as cfg:
        if data.channel is not None:
            with store.connection() as conn:
                if data.channel not in {x["id"] for x in news_sets.depth_snapshot(conn,cfg)["sources"]}:
                    raise HTTPException(404,"Канал не найден в сборке")
        ident,created=news_history.enqueue(data.channel)
        if created:
            try:
                subprocess.Popen([sys.executable,"-m","workbench.news_history",collection,str(ident)],
                    cwd=static.parent,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,start_new_session=True)
            except OSError as error:
                news_history.finish(ident,"error",[{"status":"error","message":"Не удалось запустить чтение"}])
                raise HTTPException(503,"Не удалось запустить чтение") from error
    return {"id":ident}


class ChatDepth(BaseModel):
    depth: Annotated[int, Field(ge=1,le=120)]
    overrides: dict[str, Annotated[int, Field(ge=1,le=120)]] = Field(default_factory=dict)


class ChatHistoryRequest(BaseModel):
    chat_id: int | None = None


@app.get("/api/chats/history-depth",dependencies=[Depends(require)])
def chat_history_depth():
    with chats.database() as conn:
        return chats.history_snapshot(conn)


@app.put("/api/chats/history-depth",dependencies=[Depends(require)])
def chat_history_preferences(data:ChatDepth):
    try:
        with chats.database() as conn:
            chats.set_history_settings(conn,data.depth,data.overrides)
    except ValueError as error:
        raise HTTPException(422,str(error)) from error
    return {"ok":True}


@app.post("/api/chats/backfill",dependencies=[Depends(require)],status_code=202)
def chat_backfill(data:ChatHistoryRequest):
    try:
        job=chats.queue_history(data.chat_id)
    except ValueError as error:
        raise HTTPException(409,str(error)) from error
    if job["created"]:
        try:
            subprocess.Popen([sys.executable,"-m","workbench.chats","--backfill",str(job["id"])],
                cwd=static.parent,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,start_new_session=True)
        except OSError as error:
            chats.finish_history(job["id"],"error",[{"status":"error","message":"Не удалось запустить чтение"}])
            raise HTTPException(503,"Не удалось запустить чтение") from error
    return job


class DevilsNode(BaseModel):
    kind: str = Field(max_length=32)
    name: str = Field(min_length=1,max_length=90)
    x: float = Field(ge=5,le=95)
    y: float = Field(ge=5,le=95)
    zone: Literal["sloboda","marsh","ridge"]


class DevilsNodePatch(BaseModel):
    name: str | None = Field(default=None,min_length=1,max_length=90)
    x: float | None = Field(default=None,ge=5,le=95)
    y: float | None = Field(default=None,ge=5,le=95)
    zone: Literal["sloboda","marsh","ridge"] | None = None


class DevilsTask(BaseModel):
    node_id: int
    title: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=140)]
    description: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=3500)]


class DevilsMessage(BaseModel):
    text: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=2500)]


@app.get("/api/devils",dependencies=[Depends(require)])
def devils_state():
    from . import devils
    return devils.snapshot()


@app.post("/api/devils/nodes",dependencies=[Depends(require)],status_code=201)
def devils_add_node(data:DevilsNode):
    from . import devils
    try:
        return devils.create_node(**data.model_dump())
    except ValueError as error:
        raise HTTPException(422,str(error)) from error


@app.patch("/api/devils/nodes/{ident}",dependencies=[Depends(require)])
def devils_update_node(ident:int,data:DevilsNodePatch):
    from . import devils
    try:
        return devils.update_node(ident,data.model_dump(exclude_none=True))
    except ValueError as error:
        raise HTTPException(422,str(error)) from error


@app.post("/api/devils/tasks",dependencies=[Depends(require)],status_code=202)
def devils_task(data:DevilsTask):
    from . import devils,devils_runner
    try:
        row=devils.create_task(**data.model_dump())
        devils_runner.start(row["id"])
    except ValueError as error:
        raise HTTPException(422,str(error)) from error
    except OSError as error:
        raise HTTPException(503,"Не удалось запустить Codex") from error
    return row


@app.get("/api/devils/tasks/{ident}",dependencies=[Depends(require)])
def devils_task_detail(ident:int):
    from . import devils
    try:
        return devils.task_detail(ident)
    except ValueError as error:
        raise HTTPException(404,str(error)) from error


@app.post("/api/devils/tasks/{ident}/messages",dependencies=[Depends(require)],status_code=202)
def devils_task_message(ident:int,data:DevilsMessage):
    from . import devils,devils_runner
    try:
        row=devils.append_message(ident,data.text)
        devils_runner.start(ident)
    except ValueError as error:
        raise HTTPException(409,str(error)) from error
    except OSError as error:
        raise HTTPException(503,"Не удалось запустить Codex") from error
    return row
