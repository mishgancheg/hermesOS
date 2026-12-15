"""Private question channel using the established Hermes Telegram inbox."""
import argparse
import re
import sqlite3
import subprocess
from pathlib import Path

from . import config

HERMES = Path(config.hermes_binary())
OWNER = config.owner()


def plain_text(text):
    # Hermes interprets MEDIA: anywhere in a message as a local attachment path.
    return re.sub(r"(?i)\bMEDIA:", "MEDIA∶", text)


def send(text):
    if not OWNER:
        raise ValueError("WORKBENCH_OWNER_TELEGRAM_ID is required for delivery")
    return subprocess.run(
        [str(HERMES), "send", "--to", f"telegram:{OWNER}", "--file", "-", "--json"],
        input=plain_text(text), text=True, capture_output=True, timeout=100, check=True,
    )


def replies(nonce, after):
    pattern = re.compile(rf"\b{re.escape(nonce)}\s*[:：]\s*(.+)", re.IGNORECASE | re.DOTALL)
    path = config.hermes_home() / "state.db"
    with sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True) as db:
        rows = db.execute(
            """SELECT m.id,m.content FROM messages m JOIN sessions s ON s.id=m.session_id
               WHERE m.role='user' AND m.id>? AND s.source='telegram' AND
                 (s.chat_id=? OR s.session_key LIKE ? OR
                  json_extract(s.origin_json,'$.chat_id')=?)
               ORDER BY m.id""", (after, OWNER, f"%:telegram:dm:{OWNER}%", OWNER),
        )
        return [(ident, match.group(1).strip()) for ident, text in rows
                if (match := pattern.search(text or ""))]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["ask", "replies"])
    parser.add_argument("nonce")
    parser.add_argument("text", nargs="?")
    parser.add_argument("--after", type=int, default=0)
    args = parser.parse_args()
    if args.command == "ask":
        send(f"{args.text}\n\nОтветь в личку: {args.nonce}: <ответ>")
    else:
        for ident, reply in replies(args.nonce, args.after):
            print(f"{ident}: {reply}")


if __name__ == "__main__":
    main()
