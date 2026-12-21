"""Official EZXLabs MCP server for EzCaptchaSolver and EzProxy."""

from importlib.metadata import PackageNotFoundError, version

try:
    __version__ = version("ezxlabs-mcp")
except PackageNotFoundError:  # pragma: no cover - only when running from a raw checkout
    __version__ = "0.0.0-dev"

__all__ = ["__version__"]
