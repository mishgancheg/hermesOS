"""Approved game requests run the scoped Codex worker and mirror the result to Hermes."""
import argparse
import subprocess
import sys
from pathlib import Path

from . import bridge

PROJECT=Path(__file__).resolve().parents[1]
APP="https://ml.bazilio.ru/agent-desk/?app=devils"


def start(ident):
    return subprocess.Popen([sys.executable,"-m","workbench.devils_runner",str(int(ident))],
                            cwd=PROJECT,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,start_new_session=True)


def run(ident,notify=True):
    from . import devils
    devils.run_task(ident)
    result=devils.task_detail(ident)
    if notify and result["status"] in {"ready","failed"}:
        text=str(result.get("reply") or "").strip()[:1000]
        title=result["title"]
        status="подготовлен черновик" if result["status"]=="ready" else "выполнение не завершилось"
        bridge.send(f"Черти · задача №{ident} «{title}»\nCodex: {status}.\n\n"
                    f"{text}\n\n{APP}&task={ident}\n"
                    f"Чтобы продолжить из лички: Черти {ident}: твой вопрос")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("task",type=int)
    parser.add_argument("--quiet",action="store_true")
    args=parser.parse_args()
    run(args.task,not args.quiet)
