"""Load optional host configuration before modules initialize their settings."""
import os
from pathlib import Path

from dotenv import load_dotenv

_config = Path(os.environ.get('WORKBENCH_CONFIG', '~/.config/hermes-workbench/runtime.env')).expanduser()
load_dotenv(_config, override=False)
