"""One loopback-only model router for every Workbench pipeline."""
import ipaddress
import json
import urllib.parse
import urllib.request

from . import store

LEVELS = ("low","medium","hard","decision")
STEPS = {"news":{"analyze":"hard","attachment":"medium","send_gate":"decision"},
         "chats":{"extract":"medium","attachment":"medium","consolidate":"hard","notify_gate":"decision"},
         "dm":{"intent":"low","reply":"medium","attachment":"medium"},
         "chat_agents":{"reply":"medium"}}
DEFAULTS = {"low":"qwen4-fast","medium":"qwen4-news","hard":"qwen4-deep","decision":"rules"}
BASE = "http://127.0.0.1:8080/v1/chat/completions"
BUILTINS = {
    "qwen4-fast":{"label":"Qwen4 · быстро","url":BASE,"model":"qwen4-news","effort":"none","vision":True},
    "qwen4-news":{"label":"Qwen4 · сбалансировано","url":BASE,"model":"qwen4-news","effort":"low","vision":True},
    "qwen4-deep":{"label":"Qwen4 · подробно","url":BASE,"model":"qwen4-news","effort":"high","vision":True},
    "rules":{"label":"Правило сравнения с порогом","kind":"rules"},
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())


def loopback(url):
    endpoint = urllib.parse.urlsplit(url)
    try:
        local = ipaddress.ip_address(endpoint.hostname or "").is_loopback
    except ValueError:
        local = endpoint.hostname == "localhost"
    if (endpoint.scheme != "http" or not local or endpoint.username or endpoint.password
            or endpoint.fragment or not endpoint.path.startswith("/")):
        raise ValueError("Разрешены только HTTP-адреса loopback")
    # Resolve localhost ourselves so system DNS cannot change its destination.
    if endpoint.hostname == "localhost":
        host = "127.0.0.1" + (f":{endpoint.port}" if endpoint.port else "")
        return urllib.parse.urlunsplit(endpoint._replace(netloc=host))
    return url


def catalog():
    path = store.ROOT/"local-models.json"
    extra = json.loads(path.read_text()) if path.exists() else {}
    for key, entry in extra.items():
        if key in BUILTINS or entry.get("kind","llm") not in {"llm","decision-http"}:
            raise ValueError("Недействительная запись локальной модели")
        loopback(entry["url"])
    return {**BUILTINS,**extra}


def config(conn):
    value = store.settings(conn).get("models",{})
    return {"defaults":{**DEFAULTS,**value.get("defaults",{})},
            "apps":{name:value.get("apps",{}).get(name,{}) for name in STEPS},
            "dm_enabled":value.get("dm_enabled",True)}


def validate(value):
    choices = catalog()
    for by_level in (value["defaults"],*value["apps"].values()):
        for level, ident in by_level.items():
            entry = choices.get(ident)
            if level not in LEVELS or not entry:
                raise ValueError(f"Неизвестный уровень или локальная модель: {level}")
            if level != "decision" and entry.get("kind","llm") != "llm":
                raise ValueError("Модель решений допустима только на уровне decision")


def route(app,step):
    level = STEPS[app][step]
    with store.system_connection() as conn:
        profile = config(conn)
    ident = profile["apps"][app].get(level) or profile["defaults"][level]
    return ident,catalog()[ident]


def call(url, payload, timeout):
    request = urllib.request.Request(loopback(url),json.dumps(payload,ensure_ascii=False).encode(),
                                    {"Content-Type":"application/json"})
    with OPENER.open(request,timeout=timeout) as response:
        return json.load(response)


def infer(app,step,system,data, *, images=(), max_tokens=1700, timeout=100):
    _, entry = route(app,step)
    if entry.get("kind","llm") != "llm":
        raise ValueError("Для этого шага требуется локальная языковая модель")
    content = json.dumps(data,ensure_ascii=False)
    if images:
        if not entry.get("vision"):
            raise ValueError("Для вложения выбери локальную модель с поддержкой изображений")
        content = [{"type":"text","text":content}]+[
            {"type":"image_url","image_url":{"url":image}} for image in images]
    payload = {"model":entry["model"],"temperature":0.1,"max_tokens":max_tokens,
               "response_format":{"type":"json_object"},
               "messages":[{"role":"system","content":system},{"role":"user","content":content}]}
    if "effort" in entry:
        payload["reasoning_effort"] = entry["effort"]
    answer = call(entry["url"],payload,timeout)
    return json.loads(answer["choices"][0]["message"]["content"])


def decision(app,step,score,threshold, *, strict=False):
    if threshold is None:
        return True
    payload = {"score":score,"threshold":threshold,"strict":strict}
    _, entry = route(app,step)
    kind = entry.get("kind","llm")
    if kind == "rules":
        return score > threshold if strict else score >= threshold
    if kind == "decision-http":
        result = call(entry["url"],{"application":app,"step":step,**payload},8)
    else:
        result = infer(app,step,
                       'Прими решение по настроенному порогу. Возвращай только JSON {"allow":true} '
                       'или {"allow":false}. Если strict=true, score должен быть строго больше порога.',
                       payload,max_tokens=220,timeout=25)
    if type(result.get("allow")) is not bool:
        raise ValueError("Модель решений должна вернуть allow: boolean")
    return result["allow"]
