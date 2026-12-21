import json
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_server_json() -> dict[str, object]:
    data: dict[str, object] = json.loads((ROOT / "server.json").read_text(encoding="utf-8"))
    return data


def test_server_json_matches_the_package() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    server = load_server_json()
    package = server["packages"][0]  # type: ignore[index]

    assert server["version"] == project["version"]
    assert package["version"] == project["version"]
    assert package["identifier"] == project["name"]
    assert len(str(server["description"])) <= 100


def test_readme_carries_the_registry_ownership_marker() -> None:
    readme = (ROOT / "README.md").read_text(encoding="utf-8")

    assert f"mcp-name: {load_server_json()['name']}" in readme


def test_server_json_lists_only_variables_the_server_reads() -> None:
    settings_source = (ROOT / "ezxlabs_mcp" / "settings.py").read_text(encoding="utf-8")
    package = load_server_json()["packages"][0]  # type: ignore[index]

    for variable in package["environmentVariables"]:
        assert f'"{variable["name"]}"' in settings_source, variable["name"]


def test_public_docs_never_mention_internal_details() -> None:
    for name in ("README.md", "README.zh-CN.md", "server.json", "skills/ezcapsolver/SKILL.md"):
        text = (ROOT / name).read_text(encoding="utf-8").lower()
        assert "x-api-key" not in text, name
        assert not re.search(r"\bbypass", text), name
