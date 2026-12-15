"""Portable settings. Secrets stay in the operator's environment and state directories."""
import os
from pathlib import Path


def hermes_home():
    return Path(os.environ.get('HERMES_HOME', '~/.hermes')).expanduser()


def public_url():
    return os.environ.get('WORKBENCH_PUBLIC_URL', 'http://127.0.0.1:8794/').rstrip('/') + '/'


def owner():
    return os.environ.get('WORKBENCH_OWNER_TELEGRAM_ID', '')


def hermes_binary():
    return os.environ.get('WORKBENCH_HERMES_BIN', str(Path.home() / '.local/bin/hermes'))
