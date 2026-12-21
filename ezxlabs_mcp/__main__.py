"""Command-line entry point: ``ezxlabs-mcp``."""

from __future__ import annotations

import argparse
import logging
import sys
from collections.abc import Sequence

from . import __version__
from .server import build_server
from .settings import Settings, SettingsError

__all__ = ["main"]


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    """Parse the command-line arguments."""
    parser = argparse.ArgumentParser(
        prog="ezxlabs-mcp",
        description=(
            "EZXLabs MCP server for the EzCaptcha and EzProxy APIs. "
            "Configure it with environment variables."
        ),
    )
    parser.add_argument(
        "--transport",
        choices=("stdio", "http"),
        default="stdio",
        help="stdio (default) for local clients, or http for Streamable HTTP",
    )
    parser.add_argument("--host", default="127.0.0.1", help="address for --transport http")
    parser.add_argument("--port", type=int, default=8000, help="port for --transport http")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return parser.parse_args(argv)


def _configure_logging(level: str) -> None:
    """Send all logs to stderr: in stdio mode stdout carries only MCP messages."""
    logging.basicConfig(
        stream=sys.stderr,
        level=level,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )


def main(argv: Sequence[str] | None = None) -> int:
    """Run the server until the client disconnects.

    Args:
        argv: Arguments to parse instead of ``sys.argv``.

    Returns:
        The process exit code.
    """
    args = _parse_args(argv)
    try:
        settings = Settings.from_env()
    except SettingsError as exc:
        print(f"ezxlabs-mcp: {exc}", file=sys.stderr)
        return 2
    _configure_logging(settings.log_level)
    server = build_server(settings)
    if args.transport == "http":
        server.run(transport="streamable-http", host=args.host, port=args.port)
    else:
        server.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
