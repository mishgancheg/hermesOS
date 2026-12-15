"""Workbench tools and explicitly owner-scoped Telegram DM routing."""
import asyncio
import json
import re
import sys
from pathlib import Path

PROJECT = Path.home()/"proj/py/hermes-workbench"
if str(PROJECT) not in sys.path:
    sys.path.insert(0,str(PROJECT))

from workbench import dm, dm_media
from workbench.store import connection, learned, score, settings


def private_turn():
    from gateway.session_context import bound_session_env
    value = lambda field: bound_session_env("HERMES_SESSION_"+field)
    return dm.owns(value("PLATFORM"),value("CHAT_TYPE"),value("CHAT_ID"),
                   value("ACTOR_ID") or value("USER_ID"))


def protected(fn):
    def call(args, **_kwargs):
        if not private_turn():
            return json.dumps({"ok":False,"error":"Этот инструмент доступен владельцу в личке Telegram."},
                              ensure_ascii=False)
        return json.dumps({"ok":True,"data":fn(args)},ensure_ascii=False)
    return call


def rank(args, **_kwargs):
    from gateway.session_context import bound_session_env
    platform = bound_session_env("HERMES_SESSION_PLATFORM")
    if platform not in ("","cli") and not private_turn():
        return json.dumps({"ok":False,"error":"Private ranking"})
    base,tags = args["base"],args["tags"]
    if type(base) is not int or not 0 <= base <= 100 or not isinstance(tags,list):
        return json.dumps({"ok":False,"error":"Invalid score or tags"})
    tags = [t.casefold().strip("# ")[:35] for t in tags[:10] if isinstance(t,str)]
    with connection() as conn:
        prefs = settings(conn)
        result = score(base,tags,prefs,learned(conn))
    threshold = prefs["threshold"]
    return json.dumps({"ok":True,**result,"threshold":threshold,
                       "qualifies":threshold is None or result["score"]>threshold},ensure_ascii=False)


async def dm_admission(platform,source,text,message_id=None,**_kwargs):
    if not dm.owns(platform,source.get("chat_type"),source.get("chat_id"),source.get("user_id")):
        return None
    files=dm_media.take(message_id)
    if files:
        return {"action":"handled","reply":dm_media.start(files,text or "")}
    try:
        answer = await asyncio.to_thread(dm.handle,text or "")
    except Exception:
        return {"action":"handled","reply":"Не удалось получить данные Workbench. Приложение: "+dm.APP_URL}
    return {"action":"handled","reply":re.sub(r"(?i)\bMEDIA:", "MEDIA∶", answer)} if answer else None


def install_tool(ctx,name,description,handler,properties=None,required=None):
    ctx.register_tool(name=name,toolset="workbench_news",
        schema={"name":name,"description":description,
                "parameters":{"type":"object","properties":properties or {},
                              "required":required or [],"additionalProperties":False}},
        handler=handler,check_fn=lambda:(True,""),emoji="▤")


def register(ctx):
    install_tool(ctx,"workbench_rank_news","Score a story with the Workbench news preferences.",
                 rank,{"base":{"type":"integer","minimum":0,"maximum":100},
                       "tags":{"type":"array","items":{"type":"string"},"maxItems":10}},["base","tags"])
    options = {"query":{"type":"string","maxLength":160},"limit":{"type":"integer","minimum":1,"maximum":12}}
    install_tool(ctx,"workbench_get_news","Read saved Workbench news in the owner's Telegram DM.",
                 protected(lambda a:dm.news(a.get("query",""),a.get("limit",8))),options)
    install_tool(ctx,"workbench_get_chats","Read separate summaries of the owner's selected chats. Owner Telegram DM only.",
                 protected(lambda a:dm.dialogs(a.get("query",""),a.get("limit",6))),options)
    install_tool(ctx,"workbench_status","Get Workbench apps, schedules and local model status. Owner Telegram DM only.",
                 protected(lambda _:dm.status()))
    ctx.register_hook("pre_gateway_dispatch",dm_media.capture)
    ctx.register_hook("post_gateway_admission",dm_admission)
