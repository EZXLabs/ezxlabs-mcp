"""Official SDK examples, bundled by ``scripts/sync_examples.py``.

Each language's examples come from that SDK's release tag, so the code always
matches a version users can install.
"""

from __future__ import annotations

import functools
import json
from importlib import resources
from importlib.resources.abc import Traversable
from typing import Any, cast

__all__ = [
    "LANGUAGES",
    "install_instructions",
    "load_index",
    "normalize_language",
    "read_example",
    "source_url",
]

LANGUAGES = ("python", "go", "javascript", "rust", "java")

_ALIASES = {
    "py": "python",
    "golang": "go",
    "js": "javascript",
    "node": "javascript",
    "nodejs": "javascript",
    "ts": "javascript",
    "typescript": "javascript",
    "rs": "rust",
}

_INSTALL = {
    "python": "pip install ezcapsolver-py",
    "go": "go get github.com/EZXLabs/ezcapsolver-go",
    "javascript": "npm install ezcapsolver-js",
    "rust": "cargo add ezcapsolver-rs",
}


@functools.cache
def load_index() -> dict[str, Any]:
    """Load the example index written by the sync script."""
    text = _examples_root().joinpath("index.json").read_text("utf-8")
    return cast(dict[str, Any], json.loads(text))


def normalize_language(value: str) -> str | None:
    """Map a language name or common alias to a supported language key."""
    key = value.strip().lower()
    key = _ALIASES.get(key, key)
    return key if key in LANGUAGES else None


def install_instructions(language: str) -> str:
    """Return how to add the SDK of ``language`` to a project."""
    if language == "java":
        version = str(load_index()["sources"]["java"]["ref"]).removeprefix("v")
        return (
            "Maven: <dependency><groupId>com.ezxlabs</groupId>"
            f"<artifactId>ezcapsolver-java</artifactId><version>{version}</version></dependency>"
        )
    return _INSTALL[language]


def read_example(language: str, relative_path: str) -> str:
    """Return the source of one bundled example."""
    return _examples_root().joinpath(language, relative_path).read_text("utf-8")


def source_url(language: str, relative_path: str) -> str:
    """Return the URL of an example in its SDK repository at the synced tag."""
    source = load_index()["sources"][language]
    return f"{source['repository']}/blob/{source['ref']}/{source['examples_dir']}/{relative_path}"


def _examples_root() -> Traversable:
    """Return the traversable directory holding the bundled examples."""
    return resources.files("ezxlabs_mcp").joinpath("data", "examples")
