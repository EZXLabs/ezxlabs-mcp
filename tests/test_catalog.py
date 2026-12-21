import pytest
from ezcapsolver.task_type import TaskType

from ezxlabs_mcp.catalog import _META, load_catalog

catalog = load_catalog()


def test_every_sdk_task_type_is_in_the_catalog() -> None:
    assert {spec.task_type for spec in catalog.listed(include_hidden=True)} == {
        member.value for member in TaskType
    }


def test_every_task_type_has_hand_written_metadata() -> None:
    assert set(_META) == {member.value for member in TaskType}


def test_every_field_and_result_field_is_described() -> None:
    for spec in catalog.listed(include_hidden=True):
        for field in spec.fields:
            assert field.description, (spec.task_type, field.wire)
        for name, description in spec.solution_fields:
            assert description, (spec.task_type, name)


def test_every_listed_type_has_a_doc_page_or_is_known_not_to() -> None:
    without_page = {
        spec.task_type for spec in catalog.listed(include_hidden=True) if not spec.doc_slug
    }

    assert without_page == {"HCaptchaClassification", "CloudFlareTaskProxyless"}


def test_cloudflare_multi_step_type_is_hidden() -> None:
    listed = {spec.task_type for spec in catalog.listed()}

    assert "CloudFlareTaskProxyless" not in listed
    assert len(listed) == 23


def test_recaptcha_v2_fields_follow_the_wire_format() -> None:
    spec = catalog.get("ReCaptchaV2TaskProxyless")
    assert spec is not None

    schema = spec.input_schema()
    assert schema["required"] == ["websiteURL", "websiteKey"]
    assert schema["properties"]["isInvisible"] == {
        "type": "boolean",
        "description": "Whether the challenge uses invisible mode.",
        "default": False,
    }
    proxy = spec.field("proxy")
    assert proxy is not None
    assert proxy.secret
    assert spec.proxy == "optional"
    assert spec.mode == "polling"
    assert spec.doc_url == "https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v2"


def test_variants_inherit_field_descriptions() -> None:
    spec = catalog.get("ReCaptchaV3EnterpriseTaskProxylessS9")
    assert spec is not None

    website_key = spec.field("websiteKey")
    assert website_key is not None
    assert website_key.description


def test_proxy_requirements_match_the_contract() -> None:
    required = {spec.task_type for spec in catalog.listed() if spec.proxy == "required"}

    assert required == {"CloudFlare5STask", "TlsTask"}
    funcaptcha = catalog.get("FuncaptchaTaskProxyless")
    assert funcaptcha is not None
    assert funcaptcha.proxy_format == "fun"


def test_enums_become_json_schema_enums() -> None:
    spec = catalog.get("DataDomeTagsTaskProxyless")
    assert spec is not None

    jstype = spec.input_schema()["properties"]["jstype"]
    assert jstype["type"] == "string"
    assert set(jstype["enum"]) == {"ch", "le"}


def test_sync_types_match_the_sdk_modes() -> None:
    sync = {spec.task_type for spec in catalog.listed(include_hidden=True) if spec.mode == "sync"}

    assert len(sync) == 10
    assert "TlsTask" in sync
    assert "HCaptcha" not in sync


def test_binding_requirements() -> None:
    cloudflare = catalog.get("CloudFlare5STask")
    recaptcha = catalog.get("ReCaptchaV2TaskProxyless")
    assert cloudflare is not None
    assert recaptcha is not None

    assert cloudflare.binding.as_dict() == {
        "same_ip": True,
        "same_user_agent": True,
        "same_tls_fingerprint": True,
    }
    # The token comes back with the User-Agent the worker used.
    assert recaptcha.binding.same_user_agent
    assert not recaptcha.binding.same_ip


def test_lookup_is_case_insensitive() -> None:
    assert catalog.get(" recaptchav2taskproxyless ") is catalog.get("ReCaptchaV2TaskProxyless")


def test_suggestions_for_misspelled_and_partial_names() -> None:
    assert "ReCaptchaV2TaskProxyless" in catalog.suggest("ReCaptchaV2Proxyless")
    assert catalog.suggest("turnstile") == ["CloudFlareTurnstileTask"]
    assert catalog.suggest("HCapcha") == ["HCaptcha"]
    assert catalog.suggest("ImageToTextTask") == []
    assert catalog.suggest("  ") == []


@pytest.mark.parametrize(
    ("guess", "best"),
    [
        ("TurnstileTaskProxyless", "CloudFlareTurnstileTask"),
        ("AntiTurnstileTaskProxyLess", "CloudFlareTurnstileTask"),
        ("HCaptchaTaskProxyless", "HCaptcha"),
        ("DataDomeSliderTask", "DataDomeTaskProxyless"),
        ("RecaptchaV2EnterpriseTask", "ReCaptchaV2EnterpriseTaskProxyless"),
        ("reCAPTCHA v2", "ReCaptchaV2TaskProxyless"),
        ("TlsForwardTask", "TlsTask"),
    ],
)
def test_guessed_names_suggest_the_right_type_first(guess: str, best: str) -> None:
    # The shared "TaskProxyless" suffix used to outweigh the CAPTCHA name itself.
    assert catalog.suggest(guess)[0] == best


def test_suggestions_skip_hidden_types() -> None:
    suggestions = catalog.suggest("AntiCloudflareTask")

    assert set(suggestions) == {"CloudFlareTurnstileTask", "CloudFlare5STask"}
    assert "CloudFlareTaskProxyless" not in suggestions


def test_example_params_cover_the_required_fields() -> None:
    for spec in catalog.listed():
        assert set(spec.example_params()) == set(spec.input_schema()["required"])
