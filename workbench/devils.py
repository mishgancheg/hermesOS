"""Persistent map nodes and sandboxed Codex workspaces for the Devils module."""
import argparse
import json
import os
import re
import shutil
import subprocess
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from uuid import UUID

from . import schedules, store

PROJECT = Path(__file__).resolve().parents[1]
KINDS = (
    {"id":"workshop","name":"Кузница модулей","description":"Проектирует и собирает новый модуль Workbench."},
    {"id":"friends","name":"Обитель мучеников","description":"Готовит процессы общения и помощников для друзей."},
    {"id":"scout","name":"Сторожевая вышка","description":"Собирает идеи для наблюдения, проверок и сигналов."},
    {"id":"observatory","name":"Око дозора","description":"Проектирует диагностику и отчёты о состоянии агентов."},
)
ZONES = frozenset(("sloboda","marsh","ridge"))
SCHEMA = """
CREATE TABLE IF NOT EXISTS devils_nodes(
 id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, x REAL NOT NULL, y REAL NOT NULL,
 zone TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devils_removed_nodes(
 node_id INTEGER PRIMARY KEY REFERENCES devils_nodes(id), removed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devils_tasks(
 id INTEGER PRIMARY KEY, node_id INTEGER NOT NULL REFERENCES devils_nodes(id), title TEXT NOT NULL,
 description TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 thread_id TEXT, reply TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS devils_messages(
 id INTEGER PRIMARY KEY, task INTEGER NOT NULL REFERENCES devils_tasks(id),
 role TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
);
"""
COPY = ("workbench","static","integrations","deploy","tests",".agents",".run",
        "scripts","package.json","README.md","AGENTS.md",".gitignore")
SKIP = {".git",".idea",".venv","__pycache__","node_modules",".pytest_cache",".env","local-models.json"}
SERVICES = {"hermes-workbench.service":"Рабочий стол",
            "hermes-gateway.service":"Шлюз Hermes","qwen4-news.service":"Локальная Qwen"}
MAX_RUNTIME = 1500


def now():
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def database():
    with store.system_connection() as conn:
        conn.executescript(SCHEMA)
        yield conn


def stamp(value):
    matched = re.search(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\s+(\S+))?",value or "")
    if not matched:
        return None
    local = datetime.fromisoformat(matched.group(1))
    zone = timezone(timedelta(hours=3)) if matched.group(2)=="MSK" else None
    return (local.replace(tzinfo=zone) if zone else local.astimezone()).isoformat()


def service_agents():
    args = ["systemctl","--user","show",*SERVICES,"-p","Id","-p","ActiveState",
            "-p","ActiveEnterTimestamp","-p","Result"]
    try:
        output = subprocess.run(args,capture_output=True,text=True,timeout=3,check=False).stdout
    except (OSError,subprocess.TimeoutExpired):
        output = ""
    reports = {}
    for block in output.split("\n\n"):
        parsed = dict(line.split("=",1) for line in block.splitlines() if "=" in line)
        if parsed.get("Id"):
            reports[parsed["Id"]] = parsed
    rows = []
    for unit,title in SERVICES.items():
        state = reports.get(unit,{})
        active = state.get("ActiveState")
        if active == "active":
            status,label = "active","Сервис запущен"
        elif not active or active=="failed" or state.get("Result") not in (None,"","success"):
            status,label = "repair","Сервис недоступен или требует проверки"
        else:
            status,label = ("paused","Сервис остановлен") if active=="inactive" else ("idle","Сервис меняет состояние")
        rows.append({"name":title,"status":status,"last_run":stamp(state.get("ActiveEnterTimestamp")),"detail":label})
    return rows


def cron_agents(conn):
    chats_enabled = store.settings(conn).get("chats",{}).get("enabled",False)
    rows = []
    for application,job in schedules.registered_jobs().items():
        if not schedules.enabled(job) or (application == "chats" and not chats_enabled):
            status,detail = "paused","Сбор приостановлен"
        elif job.get("state")=="running":
            status,detail = "active","Выполняется сбор"
        elif job.get("last_status")=="error":
            status,detail = "repair","Последний запуск завершился ошибкой"
        else:
            status,detail = "idle","Ожидает расписания"
        rows.append({"name":schedules.JOBS[application],"application":application,"status":status,
                     "last_run":job.get("last_run_at"),"detail":detail})
    return rows


def binary():
    executable = shutil.which("codex")
    if executable:
        return executable
    # A user systemd instance may not inherit the nvm PATH.
    paths = sorted((Path.home()/".nvm/versions/node").glob("*/bin/codex"),
                   key=lambda p:p.stat().st_mtime,reverse=True)
    return str(paths[0]) if paths else None


def command_env(executable):
    return {**{k:v for k,v in os.environ.items()
               if k in {"HOME","USER","LOGNAME","LANG","LC_ALL","TERM","HTTPS_PROXY","HTTP_PROXY","NO_PROXY",
                        "SSL_CERT_FILE","SSL_CERT_DIR","REQUESTS_CA_BUNDLE","XDG_RUNTIME_DIR"}},
            "PATH":str(Path(executable).parent)+":/usr/local/bin:/usr/bin:/bin",
            "GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null","GIT_TERMINAL_PROMPT":"0"}


@lru_cache(maxsize=3)
def codex_state(bucket):
    executable = binary()
    if not executable:
        return {"available":False,"detail":"Локальный Codex CLI не найден"}
    try:
        login = subprocess.run([executable,"login","status"],env=command_env(executable),
                              capture_output=True,timeout=4,check=False)
        if login.returncode!=0:
            return {"available":False,"detail":"Локальному Codex CLI нужен вход"}
    except (OSError,subprocess.TimeoutExpired):
        return {"available":False,"detail":"Локальный Codex CLI не отвечает"}
    return {"available":True,"detail":"Локальный Codex CLI на связи"}


def expire(conn):
    cutoff = (datetime.now(timezone.utc)-timedelta(seconds=MAX_RUNTIME+150)).isoformat()
    conn.execute("""UPDATE devils_tasks SET status='failed',updated_at=?,reply=?
        WHERE status IN ('running','queued') AND updated_at<?""",
        (now(),"Время ожидания рабочего процесса истекло.",cutoff))


def node_row(conn,key):
    row = conn.execute("""SELECT * FROM devils_nodes WHERE id=?
        AND id NOT IN (SELECT node_id FROM devils_removed_nodes)""",(key,)).fetchone()
    if not row:
        raise ValueError("Узел не найден")
    node = dict(row)
    recent = conn.execute("SELECT status,updated_at FROM devils_tasks WHERE node_id=? ORDER BY updated_at DESC LIMIT 1",
                          (key,)).fetchone()
    node.update(status=recent["status"] if recent else "idle",last_run=recent["updated_at"] if recent else None)
    return node


def snapshot():
    with database() as conn:
        expire(conn)
        nodes = [node_row(conn,row["id"]) for row in conn.execute(
            "SELECT id FROM devils_nodes WHERE id NOT IN (SELECT node_id FROM devils_removed_nodes) ORDER BY id")]
        tasks = [dict(row) for row in conn.execute("SELECT * FROM devils_tasks ORDER BY updated_at DESC LIMIT 80")]
        agents = cron_agents(conn)
    agents.extend(service_agents())
    agents.extend({"name":node["name"],"status":node["status"],"last_run":node["last_run"],
                   "detail":"Игровой узел Codex"} for node in nodes)
    stats = {"active":sum(a["status"] in {"active","running"} for a in agents),
             "total":len(agents),"repair":sum(a["status"] in {"failed","repair"} for a in agents)}
    return {"nodes":nodes,"agents":agents,"stats":stats,"tasks":tasks,
            "kinds":list(KINDS),"codex":codex_state(int(datetime.now().timestamp()//30))}


def clean_text(value,limit,label):
    if not isinstance(value,str):
        raise ValueError(f"{label} должно быть текстом")
    clean = value.strip()
    if not 1 <= len(clean) <= limit or "\x00" in clean:
        raise ValueError(f"{label}: от 1 до {limit} символов")
    return clean


def coordinate(value):
    if type(value) not in (float,int) or not 5 <= value <= 95:
        raise ValueError("Координата должна быть от 5 до 95")
    return float(value)


def zone_name(zone):
    if zone not in ZONES:
        raise ValueError("Неизвестный район карты")
    return zone


def create_node(kind,name,x,y,zone):
    by_id = {entry["id"]:entry["name"] for entry in KINDS}
    if kind not in by_id:
        raise ValueError("Неизвестный тип узла")
    label = clean_text(name if name else by_id[kind],90,"Название")
    with database() as conn:
        key = conn.execute("INSERT INTO devils_nodes(kind,name,x,y,zone,created_at) VALUES (?,?,?,?,?,?)",
                           (kind,label,coordinate(x),coordinate(y),zone_name(zone),now())).lastrowid
        return node_row(conn,key)


def update_node(ident,patch):
    known = {"name":lambda s:clean_text(s,90,"Название"),"x":coordinate,"y":coordinate,"zone":zone_name}
    if not patch or set(patch)-set(known):
        raise ValueError("Неизвестная настройка узла")
    with database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = node_row(conn,ident)
        existing.update({k:known[k](v) for k,v in patch.items()})
        conn.execute("UPDATE devils_nodes SET name=?, x=?, y=?, zone=? WHERE id=?",
                     (existing["name"],existing["x"],existing["y"],existing["zone"],ident))
        return node_row(conn,ident)


def remove_node(ident):
    with database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        # Keep the node row so that the task book and existing task links still resolve.
        if conn.execute("SELECT 1 FROM devils_nodes WHERE id=?", (ident,)).fetchone() is None:
            return False
        conn.execute("INSERT OR IGNORE INTO devils_removed_nodes VALUES (?,?)", (ident, now()))
        return True


def task_row(conn,key):
    row = conn.execute("SELECT * FROM devils_tasks WHERE id=?",(key,)).fetchone()
    if not row:
        raise ValueError("Поручение не найдено")
    return dict(row)


def add_message(conn,ident,role,text):
    conn.execute("INSERT INTO devils_messages(task,role,text,created_at) VALUES (?,?,?,?)",
                 (ident,role,text,now()))


def create_task(node_id,title,description):
    label = clean_text(title,140,"Название")
    prompt = clean_text(description,3500,"Описание")
    with database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        node_row(conn,node_id)
        stamp = now()
        key = conn.execute("""INSERT INTO devils_tasks(node_id,title,description,status,created_at,updated_at)
             VALUES (?,?,?,'queued',?,?)""",(node_id,label,prompt,stamp,stamp)).lastrowid
        add_message(conn,key,"user",prompt)
        return task_row(conn,key)


def append_message(ident,text):
    message = clean_text(text,2500,"Сообщение")
    with database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = task_row(conn,ident)
        if row["status"] in {"queued","running"}:
            raise ValueError("Узел ещё работает над предыдущим поручением")
        conn.execute("UPDATE devils_tasks SET status='queued',updated_at=? WHERE id=?",(now(),ident))
        add_message(conn,ident,"user",message)
        return task_row(conn,ident)


def workspace(ident):
    return store.ROOT/"devils"/f"task-{ident}"


def file_changes(path):
    if not (path/".git").is_dir():
        return []
    try:
        result = subprocess.run(["git","status","--porcelain=v1","-z","--untracked-files=all"],
                                cwd=path,capture_output=True,timeout=3,check=True)
    except (OSError,subprocess.SubprocessError):
        return []
    records = iter(result.stdout.decode("utf-8",errors="replace").split("\x00"))
    changes = []
    for entry in records:
        if len(entry)<4:
            continue
        code,name = entry[:2],entry[3:]
        if "R" in code or "C" in code:
            next(records,None)
        if Path(name).is_absolute() or ".." in Path(name).parts:
            continue
        status = "added" if "A" in code or code=="??" else "removed" if "D" in code else "modified"
        changes.append({"path":name[:300],"status":status})
    return changes[:120]


def task_detail(ident):
    with database() as conn:
        expire(conn)
        row = task_row(conn,ident)
        messages = [dict(r) for r in conn.execute(
            """SELECT role,text,created_at FROM
                 (SELECT id,role,text,created_at FROM devils_messages WHERE task=? ORDER BY id DESC LIMIT 150)
               ORDER BY id""",(ident,))]
    path = workspace(ident)
    return {**row,"messages":messages,"files":file_changes(path),"workspace":str(path) if path.is_dir() else None}


def initialize(path,env):
    if (path/".git").is_dir():
        return
    path.parent.mkdir(parents=True,mode=0o700,exist_ok=True)
    staging=path.with_name(path.name+".building")
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(mode=0o700)
    try:
        for name in COPY:
            origin = PROJECT/name
            if not origin.exists():
                continue
            candidates = origin.rglob("*") if origin.is_dir() else (origin,)
            for source in candidates:
                relative=source.relative_to(PROJECT)
                if (not source.is_file() or source.is_symlink() or not source.resolve().is_relative_to(PROJECT)
                        or any(part in SKIP or part.startswith(".env") for part in relative.parts)
                        or source.suffix.lower() in {".pem",".key",".session",".sqlite",".db"}
                        or source.stat().st_size>8_000_000):
                    continue
                destination=staging/relative
                destination.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(source,destination)
        for args in (["git","init","-q"],["git","add","-A"],
                     ["git","-c","user.name=Workbench","-c","user.email=workbench@localhost",
                      "commit","--quiet","--allow-empty","-m","Isolated Workbench snapshot"]):
            subprocess.run(args,cwd=staging,env=env,capture_output=True,timeout=15,check=True)
        staging.rename(path)
    finally:
        if staging.is_dir():
            shutil.rmtree(staging)


EDITOR = """Работаешь в отдельной копии Hermes Workbench. Ты можешь написать полноценный модуль,
добавить файлы и провести локальные тесты этой копии. Оставайся в текущем рабочем каталоге.
Не запускай службы, деплой, Telegram или команды за пределами рабочей копии. Не обращайся к
личным файлам, чатам, токенам и другим данным сервера. Не меняй production. Опиши результат,
тесты и ограничения владельцу по-русски. Учитывай AGENTS.md из этой копии."""


def build_command(executable,path,thread_id):
    common=[executable,"exec","--json","--ignore-user-config","--color","never","--cd",str(path),
            "-c",'approval_policy="never"',"-c","sandbox_workspace_write.network_access=false"]
    if thread_id:
        thread=str(UUID(thread_id))
        return [*common,"-c",'sandbox_mode="workspace-write"',"resume",thread,"-"]
    return [*common,"--sandbox","workspace-write","-"]


def stream_task(ident,cmd,prompt,path,env):
    reply = ""
    turn_failed = False
    process = subprocess.Popen(
        ["/usr/bin/timeout","--signal=TERM","--kill-after=10",str(MAX_RUNTIME),*cmd],
        cwd=path,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
        text=True,encoding="utf-8",errors="replace")
    try:
        with process.stdin as prompt_stream:
            try:
                prompt_stream.write(prompt)
            except BrokenPipeError:
                pass
        with process.stdout as stdout:
            for line in stdout:
                try:
                    event=json.loads(line)
                except ValueError:
                    continue
                if not isinstance(event,dict):
                    continue
                kind=event.get("type")
                item=event.get("item") or {}
                if kind=="thread.started" and event.get("thread_id"):
                    thread = str(UUID(event["thread_id"]))
                    with database() as conn:
                        conn.execute("UPDATE devils_tasks SET thread_id=? WHERE id=?",(thread,ident))
                elif kind=="item.completed" and item.get("type")=="agent_message" and item.get("text"):
                    reply=str(item["text"])[:20_000]
                    with database() as conn:
                        add_message(conn,ident,"assistant",reply)
                        conn.execute("UPDATE devils_tasks SET reply=? WHERE id=?",(reply,ident))
                elif kind=="item.started" and item.get("type")=="command_execution":
                    with database() as conn:
                        add_message(conn,ident,"system","Codex выполняет команду в рабочей копии")
                elif kind=="item.completed" and item.get("type")=="file_change":
                    with database() as conn:
                        add_message(conn,ident,"system","Codex изменил файлы рабочей копии")
                elif kind=="turn.failed":
                    turn_failed = True
        return process.wait(),reply,turn_failed
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=12)


def run_task(ident):
    with database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row=task_row(conn,ident)
        if row["status"]!="queued":
            return False
        conn.execute("UPDATE devils_tasks SET status='running',updated_at=? WHERE id=?",(now(),ident))
        last=conn.execute("SELECT text FROM devils_messages WHERE task=? AND role='user' ORDER BY id DESC LIMIT 1",
                          (ident,)).fetchone()
        add_message(conn,ident,"system","Узел запускает рабочую копию Codex")
    path=workspace(ident)
    executable=binary()
    error=""
    reply=""
    try:
        if not executable:
            raise FileNotFoundError("Codex")
        env=command_env(executable)
        initialize(path,env)
        latest=last["text"] if last else row["description"]
        prompt = latest if row["thread_id"] else (
            f"{EDITOR}\n\nПоручение: {row['title']}\n{row['description']}"
            + (f"\n\nДополнение владельца:\n{latest}" if latest!=row["description"] else ""))
        code,reply,failed=stream_task(ident,build_command(executable,path,row["thread_id"]),prompt,path,env)
        if code or failed or not reply:
            error= ("Codex не закончил в отведённое время" if code==124 else
                   "Codex завершился без готового ответа. Проверь подключение локального CLI.")
    except FileNotFoundError:
        error="Codex CLI не найден на сервере."
    except (OSError,ValueError,subprocess.SubprocessError):
        error="Не удалось запустить изолированный проект Codex."
    with database() as conn:
        conn.execute("UPDATE devils_tasks SET status=?,updated_at=?,reply=? WHERE id=?",
                     ("failed" if error else "ready",now(),error or reply,ident))
        add_message(conn,ident,"system",error or "Codex завершил поручение. Изменения доступны для проверки в рабочей копии.")
    return True


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--task",required=True,type=int)
    run_task(parser.parse_args().task)
