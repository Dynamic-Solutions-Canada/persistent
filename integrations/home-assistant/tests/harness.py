"""Load the integration's pure modules without Home Assistant installed.

The tests use the standard library only. Modules that need no framework
(``model``, ``pkce``) are loaded from source under a synthetic
``custom_components.persistent`` package, so the package ``__init__`` (which wires
up Home Assistant) never runs. These prove the integration's own logic; they do
not claim a running Home Assistant installation.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
import types

ROOT = Path(__file__).resolve().parents[1]
INTEGRATION_ROOT = ROOT / "custom_components" / "persistent"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
PACKAGE = "custom_components.persistent"


def load_integration_module(name: str) -> types.ModuleType:
    """Import ``custom_components/persistent/<name>.py`` from source."""
    if "custom_components" not in sys.modules:
        sys.modules["custom_components"] = types.ModuleType("custom_components")
    if PACKAGE not in sys.modules:
        package = types.ModuleType(PACKAGE)
        package.__path__ = [str(INTEGRATION_ROOT)]
        sys.modules[PACKAGE] = package
    qualified = f"{PACKAGE}.{name}"
    if qualified in sys.modules:
        return sys.modules[qualified]
    spec = importlib.util.spec_from_file_location(
        qualified, INTEGRATION_ROOT / f"{name}.py"
    )
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {qualified}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[qualified] = module
    spec.loader.exec_module(module)
    return module


def stream_events() -> list[dict]:
    """The contract fixture the shared schema also validates."""
    return json.loads((FIXTURES / "stream-events.json").read_text(encoding="utf-8"))
