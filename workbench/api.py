"""Authenticated local API and desktop shell."""
import asyncio
import hmac
import json
import secrets
import subprocess
import sys
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote, urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from fastapi.concurrency import run_in_threadpool
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from . import access, agents, chat_agents, chats, collections as news_sets, config, models, news_history, schedules, store
from . import infernum_projection, playground_bridge, playground_runner


@asynccontextmanager
async def lifespan(_app):
    stop = asyncio.Event()
    task = asyncio.create_task(playground_runner.consume(stop))
    chat_agent_task = asyncio.create_task(chat_agents.consume(stop))
    try:
        yield
    finally:
        stop.set()
        await asyncio.gather(task, chat_agent_task)


class ShellAssets(StaticFiles):
    def lookup_path(self, path):
        if path.replace("\\", "/").split("/", 1)[0].casefold() == "playground-infernum":
            return "", None
        return super().lookup_path(path)


app = FastAPI(docs_url=None,redoc_url=None,openapi_url=None,lifespan=lifespan)
static = Path(__file__).resolve().parents[1]/"static"
app.mount("/assets",ShellAssets(directory=static),name="assets")
COOKIE = "workbench_session"
PREVIEW_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; img-src data: blob:; font-src data:; frame-ancestors 'self'; "
    "base-uri 'none'; form-action 'none'"
)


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
    request.state.workbench_authenticated = True


def observe_endpoint(request, status):
    if getattr(request.state, "workbench_authenticated", False):
        template = getattr(request.scope.get("route"), "path", None)
        infernum_projection.telemetry.observe(request.method, template, status)


@app.middleware("http")
async def headers(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception:
        observe_endpoint(request, 500)
        raise
    observe_endpoint(request, response.status_code)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers.setdefault("Content-Security-Policy", (
        "default-src 'self'; frame-src 'self'; frame-ancestors 'none'; object-src 'none'; "
        "base-uri 'none'; script-src 'self'; style-src 'self'; form-action 'self'"
    ))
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


@app.post("/api/settings/access-key", dependencies=[Depends(require)])
def reveal_access_key(request: Request):
    # require already matched this cookie against the current stored key.
    return {"key": request.cookies[COOKIE]}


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
    with news_scope(collection),store.connection() as conn:
        conn.executemany("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                         [(k,json.dumps(v,ensure_ascii=False)) for k,v in data.model_dump(exclude_unset=True).items()])
    with news_scope(collection):
        store.log("Настройки","Сохранены настройки интересов и Telegram")
    return {"ok":True}


class ScheduleSettings(BaseModel):
    enabled: bool
    interval_hours: Literal[1,2,3,4,6,8,12,24]
    hour: int = Field(ge=0,le=23)
    minute: int = Field(ge=0,le=59)


@app.get("/api/schedules/{application}", dependencies=[Depends(require)])
def get_schedule(application:Literal["news","chats"]):
    return schedules.describe(application,schedules.registered_jobs().get(application,{}))


@app.put("/api/schedules/{application}", dependencies=[Depends(require)])
def put_schedule(application:Literal["news","chats"],data:ScheduleSettings):
    try:
        schedules.configure(application,data.enabled,data.interval_hours,data.hour,data.minute)
    except LookupError as error:
        raise HTTPException(409,str(error)) from error
    except (OSError,subprocess.SubprocessError) as error:
        raise HTTPException(503,"Hermes не подтвердил изменение расписания") from error
    return get_schedule(application)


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
    enabled: bool | None = None
    selected: list[int] = Field(max_length=30)
    notify_threshold: int = Field(ge=0,le=100)
    overrides: dict[str,SourceSettings] | None = None
    interval_hours: Literal[1,2,3,4,6,8,12,24] | None = None
    minute: int | None = Field(default=None,ge=0,le=59)
    lookback_hours: int | None = Field(default=None,ge=1,le=168)
    max_messages: int | None = Field(default=None,ge=1,le=240)


class AgentSchedule(BaseModel):
    interval_hours: Literal[1,2,3,4,6,8,12,24] = 1
    hour: int = Field(default=0, ge=0, le=23)
    minute: int = Field(default=0, ge=0, le=59)


class AgentCreate(AgentSchedule):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    prompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20000)]
    deliver: str = Field(default="local", pattern=r"^(local|telegram:-?[0-9]+)$")


def agent_call(operation, *args):
    try:
        return operation(*args)
    except PermissionError as error:
        raise HTTPException(403, str(error)) from error
    except LookupError as error:
        raise HTTPException(404, str(error)) from error
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        raise HTTPException(503, "Hermes не подтвердил операцию") from error


@app.get("/api/agents", dependencies=[Depends(require)])
def agents_list():
    return agent_call(agents.listing)


@app.get("/api/agents/{ident}", dependencies=[Depends(require)])
def agents_detail(ident: str):
    return agent_call(agents.detail, ident)


@app.post("/api/agents", dependencies=[Depends(require)], status_code=201)
def agents_create(data: AgentCreate):
    return agent_call(agents.create, data.name, data.prompt, data.interval_hours,
                      data.hour, data.minute, data.deliver)


@app.put("/api/agents/{ident}/schedule", dependencies=[Depends(require)])
def agents_schedule(ident: str, data: AgentSchedule):
    return agent_call(agents.mutate, ident, "schedule",
                      schedules.expression(data.interval_hours, data.hour, data.minute))


@app.post("/api/agents/{ident}/toggle", dependencies=[Depends(require)])
def agents_toggle(ident: str):
    return agent_call(agents.mutate, ident, "toggle")


@app.post("/api/agents/{ident}/run", dependencies=[Depends(require)], status_code=202)
def agents_run(ident: str):
    return agent_call(agents.mutate, ident, "run")


@app.delete("/api/agents/{ident}", dependencies=[Depends(require)])
def agents_delete(ident: str):
    return agent_call(agents.mutate, ident, "remove")


def chat_agent_call(operation, *args):
    try:
        return operation(*args)
    except LookupError as error:
        raise HTTPException(404, "AGENT_NOT_FOUND") from error
    except chat_agents.AgentError as error:
        status = 422 if error.code.startswith("INVALID_") else 409
        raise HTTPException(status, error.code) from error
    except (OSError, ValueError, RuntimeError) as error:
        raise HTTPException(503, "LOCAL_STATE_UNAVAILABLE") from error


async def chat_agent_data(request):
    try:
        data = await request.json()
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except (ValueError, TypeError) as error:
        raise HTTPException(422, "INVALID_CONFIGURATION") from error


@app.get("/api/chat-agents", dependencies=[Depends(require)])
def chat_agents_list():
    return chat_agent_call(chat_agents.listing)


@app.post("/api/chat-agents/catalog", dependencies=[Depends(require)])
def chat_agents_catalog():
    return chat_agent_call(chat_agents.catalog)


@app.post("/api/chat-agents", dependencies=[Depends(require)], status_code=201)
async def chat_agents_create(request: Request):
    return await run_in_threadpool(chat_agent_call, chat_agents.save, await chat_agent_data(request))


@app.put("/api/chat-agents/{ident}", dependencies=[Depends(require)])
async def chat_agents_save(ident: str, request: Request):
    return await run_in_threadpool(chat_agent_call, chat_agents.save, await chat_agent_data(request), ident)


@app.post("/api/chat-agents/{ident}/invite", dependencies=[Depends(require)], status_code=202)
async def chat_agents_invite(ident: str, request: Request):
    return await run_in_threadpool(chat_agent_call, chat_agents.queue_invite, ident, await chat_agent_data(request))


@app.post("/api/chat-agents/{ident}/membership", dependencies=[Depends(require)], status_code=202)
def chat_agents_membership(ident: str):
    return chat_agent_call(chat_agents.reconcile, ident)


@app.post("/api/chat-agents/{ident}/activate", dependencies=[Depends(require)])
def chat_agents_activate(ident: str):
    return chat_agent_call(chat_agents.activate, ident, True)


@app.post("/api/chat-agents/{ident}/pause", dependencies=[Depends(require)])
def chat_agents_pause(ident: str):
    return chat_agent_call(chat_agents.activate, ident, False)


@app.delete("/api/chat-agents/{ident}", dependencies=[Depends(require)])
def chat_agents_delete(ident: str):
    return chat_agent_call(chat_agents.remove, ident)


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
            schedule = schedules.expression(cfg["interval_hours"],0,cfg["minute"])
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


@app.get("/api/devils/citadel", dependencies=[Depends(require)])
def devils_citadel_state():
    try:
        return {"active": playground_runner.workspace().devils_citadel() is not None}
    except ValueError:
        return {"active": False}


@app.get("/api/devils/citadel/map", dependencies=[Depends(require)])
def devils_citadel_map():
    try:
        preview = playground_runner.workspace().devils_citadel(include_content=True)
    except ValueError:
        preview = None
    if preview is None:
        raise HTTPException(404, "Карта цитадели не активирована")
    _, content = preview
    return Response(content, media_type="text/html",
                    headers={"Content-Security-Policy": PREVIEW_CSP + "; worker-src blob:"})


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


@app.delete("/api/devils/nodes/{ident}", dependencies=[Depends(require)])
def devils_remove_node(ident: int):
    from . import devils
    if not devils.remove_node(ident):
        raise HTTPException(404, "Постройка не найдена")
    return {"ok": True}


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


@app.get("/api/playground", dependencies=[Depends(require)])
def playground_state(project_id: str | None = Query(None, max_length=80)):
    try:
        return playground_runner.workspace().state(project_id)
    except ValueError as error:
        raise HTTPException(404, str(error)) from error


@app.get("/api/infernum/projection", dependencies=[Depends(require)])
def infernum_state():
    return infernum_projection.snapshot()


@app.get("/api/orbit/projection", dependencies=[Depends(require)])
def orbit_state():
    return infernum_projection.snapshot()


@app.get("/api/playground/events", dependencies=[Depends(require)])
def playground_events(project_id: str | None = Query(None, max_length=80),
                      after: int = Query(0, ge=0, le=playground_bridge.MAX_EVENT_ID), limit: int = Query(50, ge=1, le=100)):
    try:
        return playground_bridge.events({"project_id": project_id, "after": after, "limit": limit})
    except ValueError as error:
        raise HTTPException(404, str(error)) from error


@app.get("/api/playground/artifacts/{ident}", dependencies=[Depends(require)])
def playground_artifact(ident: str, download: bool = False):
    try:
        metadata, content = playground_runner.workspace().artifact(ident)
    except ValueError as error:
        raise HTTPException(404, str(error)) from error
    mime = metadata.get("mime") or metadata.get("mime_type")
    if not download and metadata["type"] in {"preview", "component"} and metadata.get("trusted") and mime == "text/html":
        csp = PREVIEW_CSP
        if metadata.get("preview_profile") in {"infernum-adaptive", "infernum-terrain", "infernum-citadel", "infernum-operations", "orbit-demo"}:
            csp += "; worker-src blob:"
        return Response(content, media_type="text/html", headers={"Content-Security-Policy": csp})
    if not download and mime in {"image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "video/mp4", "video/webm"}:
        return Response(content, media_type=mime, headers={"X-Content-Type-Options": "nosniff"})
    name = metadata.get("filename") or metadata.get("name") or "artifact"
    disposition = "attachment; filename*=UTF-8''" + quote(name, safe="")
    return Response(content, media_type="application/octet-stream", headers={"Content-Disposition": disposition})


@app.get("/api/playground/runs/{ident}/handoff", dependencies=[Depends(require)])
def playground_handoff(ident: str, project_id: str = Query(max_length=80)):
    if not ident.isascii() or not ident.replace("-", "").replace("_", "").isalnum():
        raise HTTPException(404, "Запуск не найден")
    try:
        bundle = playground_bridge.handoff(playground_runner.workspace(), project_id, ident)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    return Response(bundle, media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="playground-{ident}.zip"'})


@app.post("/api/playground/{action}", dependencies=[Depends(require)])
async def playground_mutation(action: str, request: Request):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 1_500_000:
            raise HTTPException(413, "Запрос превышает лимит Playground")
        raw.extend(chunk)
    try:
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("Ожидается объект JSON")
    except (ValueError, RecursionError) as error:
        raise HTTPException(422, "Ожидается объект JSON") from error

    def apply():
        return playground_runner.workspace().mutate(action, payload, actor="owner")

    try:
        return await run_in_threadpool(apply)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
