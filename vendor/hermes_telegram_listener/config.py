from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

_ENV_KEYS = {
    "TELEGRAM_API_ID",
    "TELEGRAM_API_HASH",
    "HERMES_TELEGRAM_DATA_DIR",
    "HERMES_TELEGRAM_COMMENT_LIMIT",
    "HERMES_TELEGRAM_CHANNEL_POSTS_COUNT",
    "HERMES_TELEGRAM_BATCH_MAX_CHARS",
    "HERMES_TELEGRAM_PHOTO_TTL_SECONDS",
}


def _load_hermes_env() -> None:
    """Load this plugin's values when a helper runs outside the Hermes CLI."""
    hermes_home = Path(os.getenv("HERMES_HOME", "~/.hermes")).expanduser()
    env_path = hermes_home / ".env"
    try:
        lines = env_path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        name, value = line.split("=", 1)
        name = name.strip()
        if name not in _ENV_KEYS or name in os.environ:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        os.environ[name] = value


def _bounded_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, default))
    except (TypeError, ValueError):
        value = default
    return max(minimum, min(maximum, value))


@dataclass(frozen=True)
class Settings:
    api_id: int
    api_hash: str
    data_dir: Path
    comment_limit: int = 20
    channel_posts_count: int = 20
    batch_max_chars: int = 60_000
    photo_ttl_seconds: int = 86_400

    @property
    def session_path(self) -> Path:
        return self.data_dir / "Hermes"

    @classmethod
    def from_env(cls, *, require_credentials: bool = True) -> Settings:
        _load_hermes_env()
        api_id_raw = os.getenv("TELEGRAM_API_ID", "").strip()
        api_hash = os.getenv("TELEGRAM_API_HASH", "").strip()
        if require_credentials and (not api_id_raw or not api_hash):
            raise ValueError("TELEGRAM_API_ID and TELEGRAM_API_HASH are required")
        try:
            api_id = int(api_id_raw or 0)
        except ValueError as exc:
            raise ValueError("TELEGRAM_API_ID must be an integer") from exc
        hermes_home = Path(os.getenv("HERMES_HOME", "~/.hermes")).expanduser()
        data_dir = Path(
            os.getenv(
                "HERMES_TELEGRAM_DATA_DIR",
                hermes_home / "plugin-data" / "hermes-telegram-listener",
            )
        ).expanduser()
        data_dir.mkdir(parents=True, exist_ok=True)
        return cls(
            api_id=api_id,
            api_hash=api_hash,
            data_dir=data_dir,
            comment_limit=_bounded_int("HERMES_TELEGRAM_COMMENT_LIMIT", 20, 0, 50),
            channel_posts_count=_bounded_int("HERMES_TELEGRAM_CHANNEL_POSTS_COUNT", 20, 1, 100),
            batch_max_chars=_bounded_int("HERMES_TELEGRAM_BATCH_MAX_CHARS", 60_000, 1_000, 500_000),
            photo_ttl_seconds=_bounded_int(
                "HERMES_TELEGRAM_PHOTO_TTL_SECONDS", 86_400, 300, 604_800
            ),
        )
