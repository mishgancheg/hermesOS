"""Owner DM attachment hand-off. Store only trusted gateway cache paths briefly."""
import asyncio
import time
from pathlib import Path
from urllib.parse import unquote, urlsplit

from . import attachments, bridge, config, dm, models, store

_PENDING = {}
_RUNNING = set()
ROOT = config.hermes_home()
CACHE_DIRS = tuple((ROOT/p).resolve() for p in ("cache/images","cache/documents","images","documents","image_cache"))


def cache_path(raw):
    value=urlsplit(raw)
    if value.scheme == "file":
        if value.netloc not in ("","localhost"):
            return None
        raw=unquote(value.path)
    elif value.scheme:
        return None
    path=Path(raw).resolve()
    return path if path.is_file() and any(path.is_relative_to(root) for root in CACHE_DIRS) else None


def capture(event, **_kwargs):
    src=event.source
    platform=getattr(src.platform,"value",src.platform)
    if not event.message_id or not event.media_urls or not dm.owns(platform,src.chat_type,src.chat_id,src.user_id):
        return None
    with store.connection() as conn:
        if not models.config(conn)["dm_enabled"]:
            return None
    now=time.monotonic()
    for key in list(_PENDING):
        if now-_PENDING[key][0]>600:
            _PENDING.pop(key,None)
    files=[]
    for i,raw in enumerate(event.media_urls[:4]):
        path=cache_path(raw)
        if path:
            filename=event.media_filenames[i] if i<len(event.media_filenames) else ""
            mime=event.media_types[i] if i<len(event.media_types) else ""
            files.append((path,filename or path.name,mime))
    if files:
        _PENDING[str(event.message_id)]=(now,files)
    return None


def take(message_id):
    return _PENDING.pop(str(message_id),(0,[]))[1]


def reply(files,text):
    output=[]
    for path,name,mime in files:
        try:
            safe_question=text.partition("[Document")[0].strip()[:1000]
            info=attachments.summarize("dm",attachments.bounded(path),name,mime,safe_question)
            output.append(f"{Path(name).name[:100]}\n{info['summary']}")
        except attachments.AttachmentError as error:
            output.append(f"{Path(name).name[:100]} · {error}")
        except Exception:
            output.append(f"{Path(name).name[:100]} · Локальная модель не завершила разбор.")
    bridge.send("\n\n".join(output)[:3800])


def start(files,text):
    if len(_RUNNING)>=2:
        return "Локальный разбор вложений занят. Попробуй отправить файл позже."
    task=asyncio.create_task(asyncio.to_thread(reply,files,text))
    _RUNNING.add(task)
    def finished(done):
        _RUNNING.discard(done)
        if not done.cancelled():
            done.exception()
    task.add_done_callback(finished)
    return "Проверяю вложение на локальной модели. Ответ пришлю сюда."
