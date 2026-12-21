from typing import Any

import pytest

from ezxlabs_mcp.catalog import ProxyFormat, TaskSpec, load_catalog
from ezxlabs_mcp.validation import check_proxy, has_errors, validate_params

catalog = load_catalog()
SECRET = "s3cr3t-pass"


def spec_of(task_type: str) -> TaskSpec:
    spec = catalog.get(task_type)
    assert spec is not None
    return spec


def recaptcha(**overrides: Any) -> dict[str, Any]:
    params: dict[str, Any] = {"websiteURL": "https://example.com/login", "websiteKey": "key"}
    params.update(overrides)
    return params


def test_valid_params_have_no_issues() -> None:
    assert validate_params(spec_of("ReCaptchaV2TaskProxyless"), recaptcha()) == []


def test_missing_required_field_is_an_error() -> None:
    issues = validate_params(spec_of("ReCaptchaV2TaskProxyless"), {"websiteURL": "https://a.com/"})

    assert has_errors(issues)
    assert issues[0].field == "websiteKey"
    assert "Missing required parameter" in issues[0].message


def test_null_counts_as_missing() -> None:
    issues = validate_params(spec_of("ReCaptchaV2TaskProxyless"), recaptcha(websiteKey=None))

    assert [issue.field for issue in issues] == ["websiteKey"]


def test_wrong_type_is_an_error() -> None:
    issues = validate_params(spec_of("ReCaptchaV2TaskProxyless"), recaptcha(isInvisible="yes"))

    assert issues[0].field == "isInvisible"
    assert issues[0].message == "Expected boolean, got string."


def test_enum_value_is_checked() -> None:
    params = {"ddk": "k", "jstype": "xx", "referer": "https://a.com/", "ua": "UA"}

    issues = validate_params(spec_of("DataDomeTagsTaskProxyless"), params)

    assert [issue.field for issue in issues] == ["jstype"]
    assert "'ch'" in issues[0].message


@pytest.mark.parametrize(
    ("key", "suggestion"),
    [("websiteUrl", "websiteURL"), ("website_url", "websiteURL"), ("websitekey", "websiteKey")],
)
def test_unknown_field_suggests_the_wire_name(key: str, suggestion: str) -> None:
    params = recaptcha()
    params[key] = params.pop("websiteURL" if "url" in key.lower() else "websiteKey")

    issues = validate_params(spec_of("ReCaptchaV2TaskProxyless"), params)

    warnings = [issue for issue in issues if issue.severity == "warning"]
    assert len(warnings) == 1
    assert f"Did you mean {suggestion!r}?" in warnings[0].message


def test_unknown_field_without_close_match_is_only_a_warning() -> None:
    issues = validate_params(spec_of("ReCaptchaV2TaskProxyless"), recaptcha(somethingNew=1))

    assert not has_errors(issues)
    assert "sent to the API as-is" in issues[0].message


def test_url_fields_must_be_absolute_http_urls() -> None:
    issues = validate_params(
        spec_of("ReCaptchaV2TaskProxyless"), recaptcha(websiteURL="example.com")
    )

    assert issues[0].field == "websiteURL"


def test_required_proxy_is_reported_with_the_default_proxy_hint() -> None:
    issues = validate_params(spec_of("CloudFlare5STask"), {"websiteURL": "https://a.com/"})

    assert issues[0].field == "proxy"
    assert "use_default_proxy" in issues[0].message


def test_required_proxy_is_satisfied_by_the_default_proxy() -> None:
    issues = validate_params(
        spec_of("CloudFlare5STask"), {"websiteURL": "https://a.com/"}, default_proxy_available=True
    )

    assert issues == []


def test_proxy_on_a_proxyless_type_is_flagged() -> None:
    issues = validate_params(
        spec_of("PerimeterX"), {"websiteKey": "k", "proxy": "http://u:p@1.2.3.4:80"}
    )

    assert issues[0].field == "proxy"
    assert "does not take a proxy" in issues[0].message


@pytest.mark.parametrize(
    "proxy",
    [
        "http://user:pass@proxy.example.com:8080",
        "https://user:pass@1.2.3.4:443",
        "socks5://user:p%40ss@proxy.example.com:1080",
    ],
)
def test_valid_normal_proxies(proxy: str) -> None:
    assert check_proxy(proxy, "normal") is None


@pytest.mark.parametrize(
    ("proxy", "message"),
    [
        ("proxy.example.com:8080", "Expected protocol://"),
        ("http://proxy.example.com:8080", "username and password"),
        ("http://user:@proxy.example.com:8080", "both username and password"),
        ("ftp://user:pass@proxy.example.com:21", "http, https or socks5"),
        ("http://user:pass@192.168.1.10:8080", "public address"),
        ("http://user:pass@127.0.0.1:8080", "public address"),
        ("http://user:pass@proxy.example.com:70000", "between 1 and 65535"),
        ("http://user:pass@proxy.example.com", "port is missing"),
    ],
)
def test_invalid_normal_proxies(proxy: str, message: str) -> None:
    problem = check_proxy(proxy, "normal")

    assert problem is not None
    assert message in problem


@pytest.mark.parametrize(
    "proxy",
    [
        "http://proxy.example.com:8080:user:pass",
        "http:proxy.example.com:8080:user:pass",
    ],
)
def test_valid_fun_proxies(proxy: str) -> None:
    assert check_proxy(proxy, "fun") is None


def test_normal_format_is_rejected_for_funcaptcha() -> None:
    problem = check_proxy("http://user:pass@proxy.example.com:8080", "fun")

    assert problem is not None
    assert "protocol://host:port:username:password" in problem


@pytest.mark.parametrize(
    ("proxy", "proxy_format"),
    [
        ("socks5h://ez_k7m9q2x4:secret@proxy.ezxlabs.com:39082", "normal"),
        ("socks5h://proxy.ezxlabs.com:39082:ez_k7m9q2x4:secret", "fun"),
    ],
)
def test_socks5h_is_rejected_with_a_hint(proxy: str, proxy_format: ProxyFormat) -> None:
    # EzProxy hands out socks5h by default, but the service does not accept it yet.
    problem = check_proxy(proxy, proxy_format)

    assert problem is not None
    assert "does not accept socks5h" in problem


def test_proxy_messages_never_echo_the_proxy() -> None:
    for proxy in (f"http://user:{SECRET}@10.0.0.1:80", f"bad-{SECRET}", f"ftp://u:{SECRET}@h:1"):
        for proxy_format in ("normal", "fun"):
            problem = check_proxy(proxy, proxy_format)
            assert problem is None or SECRET not in problem
    issues = validate_params(
        spec_of("ReCaptchaV2TaskProxyless"), recaptcha(proxy=f"http://u:{SECRET}@10.0.0.1:80")
    )
    assert issues
    assert all(SECRET not in issue.message for issue in issues)
