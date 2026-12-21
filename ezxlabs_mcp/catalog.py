"""Task catalog generated from the SDK's task models.

Field names, types, defaults and descriptions are read from the dataclasses in
``ezcapsolver.tasks``, so the catalog always matches the installed SDK. Only
what the SDK cannot know lives in the hand-written ``_META`` table: the task
family, the documentation page and how the result must be used.
"""

from __future__ import annotations

import dataclasses
import difflib
import enum
import functools
import inspect
import re
import types
import typing
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal

from ezcapsolver import tasks as sdk_tasks

__all__ = [
    "DOCS_BASE_URL",
    "Binding",
    "Catalog",
    "FieldSpec",
    "TaskSpec",
    "load_catalog",
]

DOCS_BASE_URL = "https://docs.ezxlabs.com"

type ProxySupport = Literal["required", "optional", "unsupported"]
type ProxyFormat = Literal["normal", "fun"]

_WIRE_KEY = "ezcapsolver.wire"
_EXTRA_KEY = "ezcapsolver.extra"
_UA_FIELDS = frozenset({"ua", "user_agent", "useragent"})
_SECTION = re.compile(r"^(Args|Attributes|Returns|Raises|Examples?|Notes?|Yields):\s*$")
_ENTRY = re.compile(r"^(\w+):\s*(.*)$")
_RST_ROLE = re.compile(r":\w+:`~?(?:[\w.]+\.)?([\w]+)`")


@dataclass(frozen=True, slots=True)
class _Meta:
    """Hand-written facts the SDK models do not carry."""

    family: str
    doc_slug: str | None
    hidden: bool = False
    same_ip: bool = False
    same_tls_fingerprint: bool = False
    note: str = ""


_RECAPTCHA_V2 = _Meta("reCAPTCHA v2", "recaptcha-v2")
_RECAPTCHA_V3 = _Meta("reCAPTCHA v3", "recaptcha-v3")

_META: dict[str, _Meta] = {
    "ReCaptchaV2TaskProxyless": _RECAPTCHA_V2,
    "ReCaptchaV2TaskProxylessS9": _RECAPTCHA_V2,
    "ReCaptchaV2STaskProxyless": _RECAPTCHA_V2,
    "ReCaptchaV2EnterpriseTaskProxyless": _RECAPTCHA_V2,
    "ReCaptchaV2SEnterpriseTaskProxyless": _RECAPTCHA_V2,
    "ReCaptchaV2Classification": _Meta(
        "reCAPTCHA v2 image classification", "recaptcha-v2-classification"
    ),
    "ReCaptchaV3TaskProxyless": _RECAPTCHA_V3,
    "ReCaptchaV3TaskProxylessS9": _RECAPTCHA_V3,
    "ReCaptchaV3EnterpriseTaskProxyless": _RECAPTCHA_V3,
    "ReCaptchaV3EnterpriseTaskProxylessS9": _RECAPTCHA_V3,
    "FuncaptchaTaskProxyless": _Meta(
        "FunCaptcha",
        "funcaptcha",
        note="The proxy uses the FUN format protocol://host:port:username:password.",
    ),
    "FunCaptchaClassification": _Meta(
        "FunCaptcha image classification", "funcaptcha-classification"
    ),
    "HCaptcha": _Meta("hCaptcha", "hcaptcha"),
    "HCaptchaClassification": _Meta("hCaptcha image classification", None),
    "PerimeterX": _Meta("PerimeterX", "perimeterx"),
    "AkamaiWEBTaskProxyless": _Meta("Akamai", "akamai-web"),
    "AkamaiSBSDTaskProxyless": _Meta("Akamai", "akamai-sbsd"),
    "IncapsulaTaskProxyless": _Meta("Incapsula", "incapsula"),
    "DataDomeTaskProxyless": _Meta("DataDome", "datadome"),
    "DataDomeTagsTaskProxyless": _Meta("DataDome", "datadome"),
    "CloudFlareTurnstileTask": _Meta("Cloudflare Turnstile", "turnstile"),
    "CloudFlare5STask": _Meta(
        "Cloudflare challenge",
        "cloudflare-5s",
        same_ip=True,
        same_tls_fingerprint=True,
        note="The clearance cookies are tied to the solving environment: send follow-up "
        "requests through the same proxy, with the returned headers.",
    ),
    "CloudFlareTaskProxyless": _Meta(
        "Cloudflare challenge",
        None,
        hidden=True,
        note="Multi-step protocol driven by the SDK's Cloudflare workflow; not meant to be "
        "called directly.",
    ),
    "TlsTask": _Meta("TLS fingerprint forwarding", "tls-forward"),
}


@dataclass(frozen=True, slots=True)
class FieldSpec:
    """One request parameter of a task type.

    Attributes:
        wire: Name on the wire, as written in the API documentation.
        attribute: Attribute name on the SDK dataclass.
        schema: JSON Schema of the value, without description or default.
        required: Whether the parameter must be present.
        default: Default value; ``None`` when there is none.
        secret: Whether the value is a credential that must never be echoed.
        description: Human-readable description from the SDK docstring.
    """

    wire: str
    attribute: str
    schema: dict[str, Any]
    required: bool
    default: Any
    secret: bool
    description: str

    def json_schema(self) -> dict[str, Any]:
        """Return the full JSON Schema of this parameter."""
        schema = dict(self.schema)
        if self.description:
            schema["description"] = self.description
        if self.default is not None:
            schema["default"] = self.default
        return schema


@dataclass(frozen=True, slots=True)
class Binding:
    """How the result is bound to the environment it was solved in.

    Attributes:
        same_ip: Follow-up requests must come from the IP used while solving.
        same_user_agent: Follow-up requests must send the User-Agent used while solving.
        same_tls_fingerprint: Follow-up requests must use a matching TLS fingerprint.
    """

    same_ip: bool
    same_user_agent: bool
    same_tls_fingerprint: bool

    def as_dict(self) -> dict[str, bool]:
        """Serialise for a tool result."""
        return dataclasses.asdict(self)


@dataclass(frozen=True, slots=True)
class TaskSpec:
    """Everything an agent needs to call one task type.

    Attributes:
        task_type: Wire name of the task type.
        task_class: SDK dataclass that builds the request.
        mode: Endpoint the service serves this type on.
        summary: One-line description from the SDK.
        family: CAPTCHA family the type belongs to.
        doc_slug: Slug of the API reference page, if there is one.
        proxy: Whether the type requires, accepts or rejects a proxy.
        proxy_format: Proxy string format the type expects.
        hidden: Whether the type is left out of listings by default.
        binding: How the result is bound to the solving environment.
        note: Extra guidance for using this type.
        fields: Request parameters.
        solution_fields: Result fields as ``(wire name, description)`` pairs.
    """

    task_type: str
    task_class: type[Any]
    mode: Literal["sync", "polling"]
    summary: str
    family: str
    doc_slug: str | None
    proxy: ProxySupport
    proxy_format: ProxyFormat
    hidden: bool
    binding: Binding
    note: str
    fields: tuple[FieldSpec, ...]
    solution_fields: tuple[tuple[str, str], ...]

    @property
    def doc_url(self) -> str | None:
        """Return the URL of the API reference page, if there is one."""
        if self.doc_slug is None:
            return None
        return f"{DOCS_BASE_URL}/docs/captcha/api/{self.doc_slug}"

    def field(self, wire: str) -> FieldSpec | None:
        """Return the parameter with this wire name, if the type has it."""
        return next((spec for spec in self.fields if spec.wire == wire), None)

    def input_schema(self) -> dict[str, Any]:
        """Return the JSON Schema of the ``params`` object for this type."""
        return {
            "type": "object",
            "properties": {spec.wire: spec.json_schema() for spec in self.fields},
            "required": [spec.wire for spec in self.fields if spec.required],
            # Unmodelled parameters are passed through to the API.
            "additionalProperties": True,
        }

    def example_params(self) -> dict[str, Any]:
        """Return placeholder values for the required parameters."""
        return {spec.wire: _placeholder(spec) for spec in self.fields if spec.required}

    def overview(self) -> dict[str, Any]:
        """Return the short description used in listings."""
        return {
            "task_type": self.task_type,
            "family": self.family,
            "summary": self.summary,
            "mode": self.mode,
            "proxy": self.proxy,
            "binding_requirements": self.binding.as_dict(),
            "result_fields": [name for name, _ in self.solution_fields],
            "doc_url": self.doc_url,
        }

    def detail(self) -> dict[str, Any]:
        """Return everything needed to fill in and use this type."""
        detail = self.overview()
        detail.update(
            {
                "proxy_format": self.proxy_format if self.proxy != "unsupported" else None,
                "params_schema": self.input_schema(),
                "example_params": self.example_params(),
                "result": [
                    {"field": name, "description": description}
                    for name, description in self.solution_fields
                ],
                "note": self.note or None,
            }
        )
        return detail


class Catalog:
    """All task types, looked up case-insensitively like the service does."""

    def __init__(self, specs: Iterable[TaskSpec]) -> None:
        """Index the task types by their lowercase name."""
        self._specs = {spec.task_type.lower(): spec for spec in specs}

    def __len__(self) -> int:
        """Return the number of task types, hidden ones included."""
        return len(self._specs)

    def get(self, task_type: str) -> TaskSpec | None:
        """Return the task type with this name, ignoring case."""
        return self._specs.get(task_type.strip().lower())

    def listed(self, *, include_hidden: bool = False) -> list[TaskSpec]:
        """Return the task types sorted by family, then name."""
        specs = [spec for spec in self._specs.values() if include_hidden or not spec.hidden]
        return sorted(specs, key=lambda spec: (spec.family, spec.task_type))

    def suggest(self, task_type: str) -> list[str]:
        """Return known task types that a misspelled, partial or guessed name probably means.

        Names are compared without case, separators, an ``Anti`` prefix and the
        ``Task``/``Proxyless`` words, so ``TurnstileTaskProxyless`` finds
        ``CloudFlareTurnstileTask`` and ``HCaptchaTaskProxyless`` finds ``HCaptcha``.
        The best matches come first; anything else falls back to the closest
        spellings.
        """
        query = task_type.strip().lower()
        if not query:
            return []
        core = _name_core(query)
        listed = self.listed()
        ranks: dict[str, int] = {}
        for spec in listed:
            rank = _match_rank(query, core, spec)
            if rank is not None:
                ranks[spec.task_type] = rank
        if ranks:
            # sorted() is stable, so equally good matches keep the catalog order.
            return sorted(ranks, key=ranks.__getitem__)[:5]
        by_core: dict[str, list[str]] = {}
        for spec in listed:
            by_core.setdefault(_name_core(spec.task_type), []).append(spec.task_type)
        matches = difflib.get_close_matches(core, by_core, n=3, cutoff=0.75)
        return [name for match in matches for name in by_core[match]][:5]


#: Words in a task type name that say nothing about the CAPTCHA. They make
#: unrelated names look alike (``TurnstileTaskProxyless`` vs
#: ``FuncaptchaTaskProxyless``), so suggestions ignore them.
_NAME_NOISE = ("proxyless", "task")


def _compact(text: str) -> str:
    """Lowercase ``text`` and keep only its letters and digits."""
    return re.sub(r"[^a-z0-9]", "", text.lower())


def _name_core(task_type: str) -> str:
    """Reduce a task type name to the part that identifies the CAPTCHA.

    ``AntiTurnstileTaskProxyLess`` becomes ``turnstile`` and
    ``CloudFlareTurnstileTask`` becomes ``cloudflareturnstile``.
    """
    core = _compact(task_type).removeprefix("anti")
    for noise in _NAME_NOISE:
        core = core.replace(noise, "")
    return core


def _match_rank(query: str, core: str, spec: TaskSpec) -> int | None:
    """Rank how well ``spec`` matches a lookup: lower is better, ``None`` is no match.

    0: same core name. 1: the query is part of the type or family name, or one
    core contains the other. 2: the core and the family contain one another.
    """
    name_core = _name_core(spec.task_type)
    family = _compact(spec.family)
    if core and core == name_core:
        return 0
    if query in spec.task_type.lower() or query in spec.family.lower():
        return 1
    if core and name_core and (core in name_core or name_core in core):
        return 1
    if core and family and (core in family or family in core):
        return 2
    return None


@functools.cache
def load_catalog() -> Catalog:
    """Build the catalog from the installed SDK once per process."""
    return Catalog(_build_spec(cls) for cls in _task_classes())


def _task_classes() -> list[type[Any]]:
    """Return every concrete task dataclass the SDK exports."""
    classes = []
    for name in sdk_tasks.__all__:
        cls = getattr(sdk_tasks, name)
        # hasattr instead of dataclasses.is_dataclass: the latter's TypeIs narrowing
        # conflicts with the issubclass check for the type checker.
        if (
            inspect.isclass(cls)
            and issubclass(cls, sdk_tasks.Task)
            and hasattr(cls, "__dataclass_fields__")
            and "task_type" in cls.__dict__
        ):
            classes.append(cls)
    return classes


def _build_spec(cls: type[Any]) -> TaskSpec:
    """Derive a :class:`TaskSpec` from one SDK task dataclass."""
    task_type = str(cls.task_type.value)
    meta = _META.get(task_type) or _Meta(family="Other", doc_slug=None)
    fields = _field_specs(cls)
    solution_type = cls.solution_type
    solution_fields = _solution_fields(solution_type) if solution_type is not None else ()
    proxy_field = next((spec for spec in fields if spec.wire == "proxy"), None)
    proxy: ProxySupport = "unsupported"
    if proxy_field is not None:
        proxy = "required" if proxy_field.required else "optional"
    returns_ua = any(_is_ua(name) or name == "header" for name, _ in solution_fields)
    return TaskSpec(
        task_type=task_type,
        task_class=cls,
        mode="sync" if cls.mode.value == "sync" else "polling",
        summary=_clean_rst(_summary(cls)),
        family=meta.family,
        doc_slug=meta.doc_slug,
        proxy=proxy,
        proxy_format="fun" if task_type == "FuncaptchaTaskProxyless" else "normal",
        hidden=meta.hidden,
        binding=Binding(
            same_ip=meta.same_ip,
            same_user_agent=returns_ua or any(_is_ua(spec.wire) for spec in fields),
            same_tls_fingerprint=meta.same_tls_fingerprint,
        ),
        note=meta.note,
        fields=fields,
        solution_fields=solution_fields,
    )


def _field_specs(cls: type[Any]) -> tuple[FieldSpec, ...]:
    """Describe the request parameters of a task or nested model."""
    hints = typing.get_type_hints(cls)
    docs = _attribute_docs(cls)
    specs = []
    for item in dataclasses.fields(cls):
        if item.metadata.get(_EXTRA_KEY):
            continue
        has_default = (
            item.default is not dataclasses.MISSING
            or item.default_factory is not dataclasses.MISSING
        )
        default = item.default if item.default is not dataclasses.MISSING else None
        specs.append(
            FieldSpec(
                wire=_wire_name(item),
                attribute=item.name,
                schema=_schema_for(hints[item.name]),
                required=not has_default,
                default=default.value if isinstance(default, enum.Enum) else default,
                # The SDK marks credentials by hiding them from repr().
                secret=not item.repr,
                description=_clean_rst(docs.get(item.name, "")),
            )
        )
    return tuple(specs)


def _solution_fields(cls: type[Any]) -> tuple[tuple[str, str], ...]:
    """Describe the fields of a solution model."""
    docs = _attribute_docs(cls)
    return tuple(
        (_wire_name(item), _clean_rst(docs.get(item.name, "")))
        for item in dataclasses.fields(cls)
        if not item.metadata.get(_EXTRA_KEY)
    )


def _wire_name(item: dataclasses.Field[Any]) -> str:
    """Return a field's wire name, following the SDK's camelCase rule."""
    explicit = item.metadata.get(_WIRE_KEY)
    if explicit:
        return str(explicit)
    head, *rest = item.name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def _schema_for(annotation: Any) -> dict[str, Any]:
    """Translate a type annotation into JSON Schema."""
    origin = typing.get_origin(annotation)
    if annotation is Any:
        return {}
    if origin in (typing.Union, types.UnionType):
        members = [arg for arg in typing.get_args(annotation) if arg is not type(None)]
        schemas = [_schema_for(member) for member in members]
        if len(schemas) == 1:
            return schemas[0]
        kinds = {schema.get("type") for schema in schemas}
        # ``SomeIntEnum | int`` accepts any integer.
        if len(kinds) == 1 and None not in kinds:
            return {"type": kinds.pop()}
        return {"anyOf": schemas}
    if inspect.isclass(annotation) and issubclass(annotation, enum.Enum):
        values = [member.value for member in annotation]
        kind = "integer" if issubclass(annotation, int) else "string"
        return {"type": kind, "enum": values}
    simple = {bool: "boolean", int: "integer", float: "number", str: "string"}
    if annotation in simple:
        return {"type": simple[annotation]}
    if annotation is dict or origin is dict:
        return {"type": "object"}
    if origin is list:
        (item,) = typing.get_args(annotation) or (Any,)
        return {"type": "array", "items": _schema_for(item)}
    if inspect.isclass(annotation) and dataclasses.is_dataclass(annotation):
        nested = _field_specs(annotation)
        return {
            "type": "object",
            "properties": {spec.wire: spec.json_schema() for spec in nested},
        }
    return {}


def _summary(cls: type[Any]) -> str:
    """Return the first line of a class's own docstring."""
    doc = cls.__dict__.get("__doc__") or ""
    return inspect.cleandoc(doc).splitlines()[0] if doc.strip() else cls.__name__


def _attribute_docs(cls: type[Any]) -> dict[str, str]:
    """Collect ``Attributes:`` entries from a class and its bases.

    Variants that only override ``task_type`` document nothing themselves, so
    the descriptions of the base class are inherited; a subclass entry wins.
    """
    docs: dict[str, str] = {}
    for klass in reversed(cls.__mro__):
        doc = klass.__dict__.get("__doc__")
        if doc:
            docs.update(_parse_attributes(inspect.cleandoc(doc)))
    return docs


def _parse_attributes(doc: str) -> dict[str, str]:
    """Parse the Google-style ``Attributes:`` section of a docstring."""
    entries: dict[str, str] = {}
    in_section = False
    current: str | None = None
    for line in doc.splitlines():
        if _SECTION.match(line):
            in_section = line.startswith("Attributes")
            current = None
            continue
        if not in_section:
            continue
        if line and not line.startswith(" "):
            in_section = False
            continue
        stripped = line.strip()
        entry = _ENTRY.match(stripped)
        indent = len(line) - len(line.lstrip())
        if entry and indent <= 4:
            current = str(entry.group(1))
            entries[current] = str(entry.group(2))
        elif current and stripped:
            entries[current] = f"{entries[current]} {stripped}"
    return entries


def _clean_rst(text: str) -> str:
    """Turn reStructuredText markup into plain text."""
    text = _RST_ROLE.sub(r"\1", text)
    return text.replace("``", "`").strip()


def _is_ua(name: str) -> bool:
    """Return whether a field name carries a User-Agent."""
    return name.replace("-", "_").lower() in _UA_FIELDS


def _placeholder(spec: FieldSpec) -> Any:
    """Return an obviously fake value of the right type for an example."""
    kind = spec.schema.get("type")
    if "enum" in spec.schema:
        return spec.schema["enum"][0]
    if kind == "boolean":
        return False
    if kind in ("integer", "number"):
        return 0
    if kind == "object":
        return {}
    if kind == "array":
        return []
    if spec.wire.lower().endswith("url"):
        return "https://example.com/"
    if spec.wire == "proxy":
        return "http://username:password@proxy.example.com:8080"
    return f"<{spec.wire}>"
