import json
import stat
from pathlib import Path

import pytest
from mcp.server.mcpserver.exceptions import ToolError

from ezxlabs_mcp.output import check_writable, write_private_file, write_private_json
from ezxlabs_mcp.redact import mask_proxy, redact_text, summarize_long_strings


def test_redact_text_masks_url_passwords_and_known_secrets() -> None:
    text = "proxy http://alice:hunter2@proxy.example.com:8080 failed for key KEY123"

    redacted = redact_text(text, ["KEY123", None])

    assert "hunter2" not in redacted
    assert "KEY123" not in redacted
    assert "http://alice:***@proxy.example.com:8080" in redacted


def test_mask_proxy_handles_both_formats() -> None:
    assert mask_proxy("http://alice:pw@proxy.example.com:8080") == (
        "http://alice:***@proxy.example.com:8080"
    )
    assert mask_proxy("http://proxy.example.com:8080:alice:pw") == (
        "http://proxy.example.com:8080:alice:***"
    )
    assert mask_proxy("not-a-proxy") == "***"


def test_summarize_long_strings_keeps_short_values() -> None:
    value = {"token": "x" * 100, "nested": [{"ua": "Mozilla"}], "count": 3}

    summary = summarize_long_strings(value)

    assert summary["token"].startswith("<100 chars, sha256 ")
    assert summary["nested"] == [{"ua": "Mozilla"}]
    assert summary["count"] == 3


def test_private_file_is_owner_only(tmp_path: Path) -> None:
    path = write_private_file(str(tmp_path / "out" / "result.txt"), "secret")

    assert path.read_text(encoding="utf-8") == "secret"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_private_file_refuses_to_overwrite(tmp_path: Path) -> None:
    target = tmp_path / "result.json"
    target.write_text("old", encoding="utf-8")

    with pytest.raises(ToolError) as info:
        write_private_file(str(target), "new")

    assert "overwrite=true" in str(info.value)
    assert target.read_text(encoding="utf-8") == "old"


def test_check_writable_spots_what_a_write_would_refuse(tmp_path: Path) -> None:
    existing = tmp_path / "result.json"
    existing.write_text("old", encoding="utf-8")

    check_writable(str(tmp_path / "new.json"))
    check_writable(str(existing), overwrite=True)
    with pytest.raises(ToolError, match="overwrite=true"):
        check_writable(str(existing))
    with pytest.raises(ToolError, match="is a directory"):
        check_writable(str(tmp_path), overwrite=True)


def test_private_file_overwrite_tightens_permissions(tmp_path: Path) -> None:
    target = tmp_path / "result.json"
    target.write_text("old", encoding="utf-8")
    target.chmod(0o644)

    write_private_json(str(target), {"a": 1}, overwrite=True)

    assert json.loads(target.read_text(encoding="utf-8")) == {"a": 1}
    assert stat.S_IMODE(target.stat().st_mode) == 0o600


def test_relative_paths_resolve_against_the_working_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)

    path = write_private_file("result.txt", "ok")

    assert path == tmp_path / "result.txt"
