"""Tool list snapshot: any change to names, annotations or parameters must be deliberate.

Regenerate after an intended change with ``UPDATE_SNAPSHOTS=1 uv run pytest -q``.
"""

import json
import os
from pathlib import Path
from typing import Any

from mcp import Client

from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

SNAPSHOT = Path(__file__).resolve().parent / "snapshots" / "tools.json"


async def current_tools() -> dict[str, Any]:
    settings = Settings.from_env({"EZPROXY_API_KEY": "k" * 38})
    async with Client(build_server(settings)) as client:
        tools = (await client.list_tools()).tools
    snapshot: dict[str, Any] = {}
    for tool in sorted(tools, key=lambda item: item.name):
        annotations = tool.annotations.model_dump(exclude_none=True) if tool.annotations else {}
        properties = tool.input_schema.get("properties", {})
        snapshot[tool.name] = {
            "title": tool.title,
            "annotations": annotations,
            "parameters": {
                name: schema.get("type")
                or [option.get("type") for option in schema.get("anyOf", [])]
                for name, schema in properties.items()
            },
            "required": sorted(tool.input_schema.get("required", [])),
        }
    return snapshot


async def test_tool_schemas_are_self_contained() -> None:
    # Some clients cannot resolve "$ref"; a ``type X = ...`` alias in a parameter creates one.
    settings = Settings.from_env({"EZPROXY_API_KEY": "k" * 38})
    async with Client(build_server(settings)) as client:
        tools = (await client.list_tools()).tools

    assert [tool.name for tool in tools if "$ref" in json.dumps(tool.input_schema)] == []


async def test_tool_list_matches_the_snapshot() -> None:
    tools = await current_tools()
    if os.environ.get("UPDATE_SNAPSHOTS"):
        SNAPSHOT.parent.mkdir(parents=True, exist_ok=True)
        SNAPSHOT.write_text(json.dumps(tools, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    expected = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    assert tools == expected, "tool list changed; review it, then UPDATE_SNAPSHOTS=1 uv run pytest"
