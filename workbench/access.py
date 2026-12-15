"""One-time URLs for the private Workbench login."""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from . import store


def issue():
    token = secrets.token_urlsafe(27)
    expiry = (datetime.now(timezone.utc) + timedelta(days=1)).timestamp()
    with store.connection() as conn:
        conn.execute("DELETE FROM login_tickets WHERE expires < unixepoch()")
        conn.execute("INSERT INTO login_tickets VALUES(?,?)",(digest(token),expiry))
    return token


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def redeem(token):
    with store.connection() as conn:
        return bool(conn.execute(
            "DELETE FROM login_tickets WHERE hash=? AND expires>=unixepoch()",(digest(token),)).rowcount)
