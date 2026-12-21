import pytest

from ezxlabs_mcp import __version__
from ezxlabs_mcp.__main__ import main


def test_version_flag(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as info:
        main(["--version"])

    assert info.value.code == 0
    assert capsys.readouterr().out.strip() == f"ezxlabs-mcp {__version__}"


def test_invalid_settings_exit_with_code_2(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("EZXLABS_MCP_MAX_TASKS", "many")

    assert main([]) == 2

    captured = capsys.readouterr()
    assert captured.out == ""
    assert "EZXLABS_MCP_MAX_TASKS" in captured.err
