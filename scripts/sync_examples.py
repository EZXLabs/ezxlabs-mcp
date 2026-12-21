"""Copy the official SDK examples into the package, from each SDK's release tag.

Run from the repository root, with the five SDK repositories checked out next
to it (``../ezcaptcha-sdk-<lang>``)::

    uv run python scripts/sync_examples.py
    uv run python scripts/sync_examples.py --ref rust=v0.1.1

Files are read with ``git show <tag>:<path>``, never from the working tree, so
an SDK checked out on a feature branch cannot leak unreleased code into the
package. Workflow examples (``*challenge*``) stay out until the workflows are
documented, and so do examples of task types the catalog hides.
"""

from __future__ import annotations

import argparse
import json
import logging
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from ezxlabs_mcp.catalog import load_catalog

logger = logging.getLogger("sync_examples")

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / "ezxlabs_mcp" / "data" / "examples"


@dataclass(frozen=True, slots=True)
class Source:
    """Where one language keeps its examples.

    Attributes:
        language: Language key used by the get_sdk_example tool.
        repo_dir: Directory name of the SDK checkout.
        examples_dir: Examples directory inside that repository.
        suffix: File extension of the examples.
    """

    language: str
    repo_dir: str
    examples_dir: str
    suffix: str


SOURCES = (
    Source("python", "ezcaptcha-sdk-python", "examples", ".py"),
    Source("go", "ezcaptcha-sdk-go", "examples", ".go"),
    Source("javascript", "ezcaptcha-sdk-js", "examples", ".ts"),
    Source("rust", "ezcaptcha-sdk-rust", "examples", ".rs"),
    Source("java", "ezcaptcha-sdk-java", "src/main/java/com/ezxlabs/ezcapsolver/examples", ".java"),
)


def main(argv: list[str] | None = None) -> int:
    """Sync every language and write the index.

    Args:
        argv: Command-line arguments; defaults to ``sys.argv``.

    Returns:
        The process exit code.
    """
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stderr)
    args = _parse_args(argv)
    catalog = load_catalog()
    listed = {_key(spec.task_type): spec.task_type for spec in catalog.listed()}
    hidden = {_key(spec.task_type) for spec in catalog.listed(include_hidden=True)} - set(listed)

    if TARGET.exists():
        shutil.rmtree(TARGET)
    sources: dict[str, dict[str, str]] = {}
    examples: dict[str, dict[str, dict[str, str]]] = {}
    for position, source in enumerate(SOURCES, start=1):
        repo = args.workspace / source.repo_dir
        ref = args.refs.get(source.language) or _latest_tag(repo)
        logger.info(
            "[%d/%d] %s from %s@%s", position, len(SOURCES), source.language, repo.name, ref
        )
        examples[source.language] = _sync_language(source, repo, ref, listed, hidden)
        sources[source.language] = {
            "repository": _repository_url(repo),
            "examples_dir": source.examples_dir,
            "ref": ref,
            "commit": _git(repo, "rev-parse", "--short", f"{ref}^{{commit}}").strip(),
        }
    index = {"sources": sources, "examples": examples}
    (TARGET / "index.json").write_text(json.dumps(index, indent=2, sort_keys=True) + "\n", "utf-8")
    logger.info("wrote %s", (TARGET / "index.json").relative_to(ROOT))
    return 0


def _parse_args(argv: list[str] | None) -> argparse.Namespace:
    """Parse the workspace location and per-language ref overrides."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0] if __doc__ else None)
    parser.add_argument("--workspace", type=Path, default=ROOT.parent, help="SDK checkouts root")
    parser.add_argument(
        "--ref", action="append", default=[], metavar="LANG=REF", help="override a release tag"
    )
    args = parser.parse_args(argv)
    args.refs = dict(item.split("=", 1) for item in args.ref)
    return args


def _sync_language(
    source: Source, repo: Path, ref: str, listed: dict[str, str], hidden: set[str]
) -> dict[str, dict[str, str]]:
    """Copy one language's examples and return its task type and topic index."""
    files = _git(repo, "ls-tree", "-r", "--name-only", ref, "--", source.examples_dir).splitlines()
    task_types: dict[str, str] = {}
    topics: dict[str, str] = {}
    for path in sorted(files):
        if not path.endswith(source.suffix):
            continue
        stem = Path(path).stem
        key = _key(stem)
        if "challenge" in key or key in hidden:
            continue
        relative = Path(path).relative_to(source.examples_dir)
        destination = TARGET / source.language / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(_git(repo, "show", f"{ref}:{path}"), "utf-8")
        if key in listed:
            task_types[listed[key]] = relative.as_posix()
        else:
            topics[_snake(stem)] = relative.as_posix()
    logger.info("    %d task type examples, %d topics", len(task_types), len(topics))
    return {"task_types": task_types, "topics": topics}


def _latest_tag(repo: Path) -> str:
    """Return the newest version tag of a repository."""
    tags = _git(repo, "tag", "--list", "v*", "--sort=-v:refname").splitlines()
    if not tags:
        raise SystemExit(f"{repo} has no version tag")
    return tags[0]


def _repository_url(repo: Path) -> str:
    """Return the public GitHub URL of a repository's origin.

    The origin may use an SSH host alias from the local ``~/.ssh/config``; only
    the ``owner/name`` part is kept, so no local setup leaks into the package.
    """
    url = _git(repo, "remote", "get-url", "origin").strip()
    match = re.search(r"[:/]([^/:]+/[^/]+?)(?:\.git)?$", url)
    if match is None:
        raise SystemExit(f"cannot parse the origin of {repo}: {url}")
    return f"https://github.com/{match.group(1)}"


def _git(repo: Path, *args: str) -> str:
    """Run a git command in ``repo`` and return its standard output."""
    result = subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True, text=True
    )
    return result.stdout


def _key(name: str) -> str:
    """Normalise a file stem or task type for matching: lowercase alphanumerics only."""
    return re.sub(r"[^a-z0-9]", "", name.lower())


def _snake(name: str) -> str:
    """Convert a CamelCase, kebab-case or snake_case stem to snake_case."""
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", name)
    return re.sub(r"[^a-z0-9]+", "_", spaced.lower()).strip("_")


if __name__ == "__main__":
    sys.exit(main())
