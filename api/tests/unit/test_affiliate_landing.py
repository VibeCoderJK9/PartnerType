"""Landing paths of named links: the validator and the origin check, no database."""
import pytest

from api import affiliate

SHOP = "https://shop.example.com/"
SHOP_WITH_PORT_AND_PATH = "https://shop.example.com:8443/base?utm=1"

ACCEPTED_LANDING_PATHS = [
    ("/", "/"),
    ("/pricing", "/pricing"),
    ("/pricing?utm_source=newsletter&utm_medium=email",
     "/pricing?utm_source=newsletter&utm_medium=email"),
    ("/offer?utm_source=newsletter", "/offer?utm_source=newsletter"),
    ("/a/b-c_d~e.html", "/a/b-c_d~e.html"),
    ("/search?q=a%20b", "/search?q=a%20b"),
    ("/p?x=%2F", "/p?x=%2F"),
    ("  /pricing  ", "/pricing"),
    ("", None),
    ("   ", None),
    (None, None),
    ("/" + "a" * 299, "/" + "a" * 299),
]

REFUSED_LANDING_PATHS = [
    "//evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "javascript:alert(1)",
    "https://evil.example/x",
    "evil.example",
    "/a\\b",
    "/a/%2e%2e/b",
    "/a/%2E/b",
    "/a%2Fb",
    "/a%2fb",
    "/a%5cb",
    "/a/../b",
    "/a/./b",
    "/..",
    "/a@evil.example",
    "/@evil.example",
    "/a#frag",
    "/a b",
    "/a\tb",
    "/a\x00b",
    "/a\r\nLocation: x",
    "/a%00b",
    "/a%0d%0ab",
    "/a%7fb",
    "/p?x=%0d%0a",
    "/ł",
    "/a%",
    "/a%zz",
    "/" + "a" * 300,
    12,
    ["/a"],
]


@pytest.mark.parametrize("raw, expected", ACCEPTED_LANDING_PATHS)
def test_parse_landing_path_accepts_valid_relative_paths(raw, expected):
    assert affiliate.parse_landing_path(raw) == expected


@pytest.mark.parametrize("raw", REFUSED_LANDING_PATHS)
def test_parse_landing_path_refuses_hostile_or_malformed_values(raw):
    with pytest.raises(ValueError):
        affiliate.parse_landing_path(raw)


@pytest.mark.parametrize("raw, expected", [
    ("A", "A"),
    ("a" * 60, "a" * 60),
    ("  Newsletter  ", "Newsletter"),
    ("Kampania wiosenna — źródło", "Kampania wiosenna — źródło"),
])
def test_parse_link_name_accepts_valid_names(raw, expected):
    assert affiliate.parse_link_name(raw) == expected


@pytest.mark.parametrize("raw", [
    "",
    "   ",
    "a" * 61,
    "a" + chr(0x061C) + "b",
    chr(0x200B),
    "a" + chr(0x200B) + "b",
    "a" + chr(0x200E) + "b",
    "a" + chr(0x200F) + "b",
    "a" + chr(0x202E) + "b",
    "a" + chr(0x2066) + "b",
    chr(0xFEFF) + "Newsletter",
    "a\x07b",
    "a\nb",
    "\rNewsletter",
    None,
    42,
    ["Newsletter"],
])
def test_parse_link_name_refuses_invalid_names(raw):
    with pytest.raises(ValueError):
        affiliate.parse_link_name(raw)


@pytest.mark.parametrize("target, shop_url", [
    ("https://shop.example.com/x", "https://SHOP.example.com:443/"),
    ("https://shop.example.com:443/x", "https://shop.example.com/"),
    ("http://localhost:80/x", "http://localhost/"),
    ("https://shop.example.com:8443/a", "https://shop.example.com:8443/b"),
])
def test_same_origin_accepts_matching_scheme_host_and_port(target, shop_url):
    assert affiliate.same_origin(target, shop_url) is True


@pytest.mark.parametrize("target, shop_url", [
    ("https://evil.example/x", SHOP),
    ("http://shop.example.com/x", SHOP),
    ("https://shop.example.com:8443/x", SHOP),
    ("https://shop.example.com@evil.example/", SHOP),
    ("https://user@shop.example.com/", SHOP),
    ("https://user:pass@shop.example.com/", SHOP),
    ("//evil.example", SHOP),
    ("javascript:alert(1)", SHOP),
    ("https://shop.example.com:bad/", SHOP),
    (None, SHOP),
])
def test_same_origin_refuses_different_origin_or_userinfo(target, shop_url):
    assert affiliate.same_origin(target, shop_url) is False


def test_redirect_target_preserves_shop_url_when_no_landing_path():
    target = affiliate.redirect_target(SHOP_WITH_PORT_AND_PATH, "abcde12345", None, "clk_1")
    assert target == "https://shop.example.com:8443/base?utm=1&pt_ref=abcde12345&pt_click=clk_1"


def test_redirect_target_rebuilds_from_shop_origin_and_landing_path():
    target = affiliate.redirect_target(SHOP_WITH_PORT_AND_PATH, "abcde12345", "/pricing?x=1")
    assert target == "https://shop.example.com:8443/pricing?x=1&pt_ref=abcde12345"


def test_redirect_target_replaces_existing_tracking_params_in_landing_query():
    target = affiliate.redirect_target(
        SHOP_WITH_PORT_AND_PATH, "abcde12345", "/pricing?x=1&pt_ref=spoof&pt_click=spoof", "clk_2",
    )
    assert target == "https://shop.example.com:8443/pricing?x=1&pt_ref=abcde12345&pt_click=clk_2"


def test_redirect_target_falls_back_to_plain_shop_on_invalid_landing_path():
    target = affiliate.redirect_target(SHOP_WITH_PORT_AND_PATH, "abcde12345", "//evil.example")
    assert target == "https://shop.example.com:8443/base?utm=1&pt_ref=abcde12345"


def test_redirect_target_falls_back_to_plain_shop_when_origin_check_fails(monkeypatch):
    real_same_origin = affiliate.same_origin
    calls = []

    def fail_second(target, shop_url):
        calls.append(target)
        return len(calls) == 1 and real_same_origin(target, shop_url)

    monkeypatch.setattr(affiliate, "same_origin", fail_second)
    target = affiliate.redirect_target(SHOP_WITH_PORT_AND_PATH, "abcde12345", "/pricing?x=1")
    assert target == "https://shop.example.com:8443/base?utm=1&pt_ref=abcde12345"
