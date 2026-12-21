from importlib import resources

from mcp import Client

from ezxlabs_mcp.catalog import load_catalog
from ezxlabs_mcp.examples import (
    LANGUAGES,
    install_instructions,
    load_index,
    normalize_language,
    read_example,
)
from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import error_of, structured


def test_every_listed_task_type_has_an_example_in_every_language() -> None:
    listed = {spec.task_type for spec in load_catalog().listed()}

    for language in LANGUAGES:
        assert set(load_index()["examples"][language]["task_types"]) == listed, language


def test_sources_record_public_urls_and_release_tags() -> None:
    for language, source in load_index()["sources"].items():
        assert source["repository"].startswith("https://github.com/EZXLabs/"), language
        assert source["ref"].startswith("v"), language
        assert source["commit"], language


def test_workflow_and_hidden_examples_are_not_bundled() -> None:
    root = resources.files("ezxlabs_mcp").joinpath("data", "examples")
    for language in LANGUAGES:
        names: list[str] = []
        stack = [root.joinpath(language)]
        while stack:
            current = stack.pop()
            for child in current.iterdir():
                if child.is_dir():
                    stack.append(child)
                else:
                    names.append(child.name.lower())
        assert not [name for name in names if "challenge" in name], language
        assert not [name for name in names if "cloudflaretaskproxyless" in name.replace("_", "")]


def test_bundled_examples_never_mention_internal_details() -> None:
    for language in LANGUAGES:
        entries = load_index()["examples"][language]
        for path in [*entries["task_types"].values(), *entries["topics"].values()]:
            code = read_example(language, path)
            assert "x-api-key" not in code.lower(), (language, path)


def test_language_aliases_and_install_commands() -> None:
    assert normalize_language("TypeScript") == "javascript"
    assert normalize_language("golang") == "go"
    assert normalize_language("cobol") is None
    assert install_instructions("python") == "pip install ezcapsolver-py"
    version = load_index()["sources"]["java"]["ref"].removeprefix("v")
    assert f"<version>{version}</version>" in install_instructions("java")


async def test_get_sdk_example_tool() -> None:
    async with Client(build_server(Settings.from_env({}))) as client:
        example = structured(
            await client.call_tool(
                "get_sdk_example", {"language": "python", "task_type": "hcaptcha"}
            )
        )
        topic = structured(
            await client.call_tool("get_sdk_example", {"language": "rs", "topic": "Raw usage"})
        )
        listing = structured(await client.call_tool("get_sdk_example", {"language": "java"}))
        bad_language = error_of(
            await client.call_tool("get_sdk_example", {"language": "cobol", "topic": "x"})
        )
        bad_topic = error_of(
            await client.call_tool("get_sdk_example", {"language": "go", "topic": "magic"})
        )

    assert example["task_type"] == "HCaptcha"
    assert "ezcapsolver" in example["code"]
    assert example["source_url"].endswith(example["file"])
    assert topic["topic"] == "raw_usage"
    assert len(listing["task_types"]) == 23
    assert bad_language["code"] == "INVALID_PARAMS"
    assert "client_setup" in bad_topic["message"]
