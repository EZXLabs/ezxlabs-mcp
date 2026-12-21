"""Writing results and secrets to files the user chose instead of the chat."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .errors import tool_error

__all__ = ["check_writable", "write_private_file", "write_private_json"]


def check_writable(path: str, *, overwrite: bool = False) -> None:
    """Fail early when writing ``path`` later is bound to fail.

    Lets a paid tool refuse a bad result_file before it submits anything.

    Raises:
        ToolError: The path is a directory, or the file exists and ``overwrite`` is false.
    """
    target = _resolve(path)
    if target.is_dir():
        raise tool_error("INVALID_PARAMS", f"{target} is a directory; pass a file path.")
    if target.exists() and not overwrite:
        raise tool_error(
            "INVALID_PARAMS", f"{target} already exists. Pass overwrite=true to replace it."
        )


def write_private_file(path: str, content: str, *, overwrite: bool = False) -> Path:
    """Write ``content`` to ``path`` readable only by the current user.

    Args:
        path: Target path; relative paths resolve against the server's working
            directory, which MCP clients set to the project folder.
        content: Text to write.
        overwrite: Whether an existing file may be replaced.

    Returns:
        The absolute path written.

    Raises:
        ToolError: The file exists and ``overwrite`` is false, or it cannot be written.
    """
    target = _resolve(path)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | (0 if overwrite else os.O_EXCL)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        descriptor = os.open(target, flags, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(content)
        # O_CREAT's mode only applies to new files; tighten an overwritten one too.
        target.chmod(0o600)
    except FileExistsError:
        raise tool_error(
            "INVALID_PARAMS", f"{target} already exists. Pass overwrite=true to replace it."
        ) from None
    except OSError as exc:
        raise tool_error("INVALID_PARAMS", f"Cannot write {target}: {exc.strerror}.") from None
    return target


def write_private_json(path: str, data: Any, *, overwrite: bool = False) -> Path:
    """Write ``data`` as indented JSON with :func:`write_private_file`."""
    return write_private_file(
        path, json.dumps(data, ensure_ascii=False, indent=2) + "\n", overwrite=overwrite
    )


def _resolve(path: str) -> Path:
    """Expand ``~`` and resolve a relative path against the server's working directory."""
    target = Path(path).expanduser()
    return target if target.is_absolute() else Path.cwd() / target
