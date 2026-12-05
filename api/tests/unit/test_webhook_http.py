"""The outgoing webhook sender: which addresses it accepts, which it refuses, and how it connects."""
import socket
import ssl
import threading
import time

import pytest

from api import affiliate, webhook_http
from api.webhook_http import (
    ERRORS,
    SendResult,
    address_allowed,
    parse_webhook_url,
    send,
)
from api.tests.integration.webhook_helpers import fake_resolver


ACCEPTED_URLS = [
    (
        "https://hooks.zapier.com/hooks/catch/123/abc/",
        ("hooks.zapier.com", 443, "/hooks/catch/123/abc/"),
    ),
    (
        "https://hook.eu1.make.com/abcdef",
        ("hook.eu1.make.com", 443, "/abcdef"),
    ),
    (
        "https://n8n.example.com:8443/webhook/x?y=1",
        ("n8n.example.com", 8443, "/webhook/x?y=1"),
    ),
    (
        "https://Hooks.Example.COM/x",
        ("hooks.example.com", 443, "/x"),
    ),
    (
        "https://hooks.example.com./x",
        ("hooks.example.com", 443, "/x"),
    ),
    (
        "https://xn--bcher-kva.example/x",
        ("xn--bcher-kva.example", 443, "/x"),
    ),
    (
        "https://hooks.xn--p1ai/x",
        ("hooks.xn--p1ai", 443, "/x"),
    ),
    (
        "https://hooks.example.com",
        ("hooks.example.com", 443, "/"),
    ),
]

REFUSED_URLS = [
    "http://hooks.example.com/x",
    "ftp://hooks.example.com/x",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https:///x",
    "https://localhost/x",
    "https://a.localhost/x",
    "https://127.0.0.1/x",
    "https://127.1/x",
    "https://0x7f.1/x",
    "https://0x7f.0x0.0x0.0x1/x",
    "https://127.0.0.0x1/x",
    "https://0177.0.0.0x1/x",
    "https://1.1.1.0x1/x",
    "https://0x7f000001/x",
    "https://2130706433/x",
    "https://[::1]/x",
    "https://[::ffff:169.254.169.254]/x",
    "https://169.254.169.254/latest/meta-data/",
    "https://metadata.google.internal/x",
    "https://10.0.0.5:8443/x",
    "https://100.100.100.200/x",
    "https://user:pw@hooks.example.com/x",
    "https://hooks.example.com/x#frag",
    "https://hooks.example.com/x#",
    "https://hooks.example.com:0/x",
    "https://hooks.example.com:99999/x",
    "https://hooks.example.com/a b",
    "https://hooks.example.com\\@127.0.0.1/",
    "https://hooks.example.com%2f@127.0.0.1/",
    "https://bücher.example/x",
    "https://" + ("a" * 64) + ".example.com/x",
    "https://hooks.example.com/" + ("a" * 600),
    "https://a..b.com/x",
    "https://hooks.example.com../x",
    "https://-bad.com/x",
    "https://intranet/x",
    "https://printer.local/x",
    "https://host.localdomain/x",
    "https://host.home/x",
    "https://host.lan/x",
    "https://hooks.example.com/x\x00y",
    "https://hooks.example.com/x\ny",
    "https://hooks.example.com/x\n",
    "https://hooks.example.com/x\r\ny",
    "",
    None,
    42,
]

REFUSED_ADDRESSES = [
    "127.0.0.1",
    "127.255.255.254",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "169.254.0.1",
    "100.64.0.1",
    "100.100.100.200",
    "100.127.255.255",
    "0.0.0.0",
    "0.1.2.3",
    "224.0.0.1",
    "239.255.255.250",
    "240.0.0.1",
    "255.255.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.88.99.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "::1",
    "::",
    "fe80::1",
    "fe80::1%eth0",
    "fc00::1",
    "fd00:ec2::254",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:10.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2001::1",
    "2001:db8::1",
    "ff02::1",
    "::127.0.0.1",
    "100::1",
    "fec0::1",
    "not-an-ip",
    "",
    None,
]

ALLOWED_ADDRESSES = [
    "8.8.8.8",
    "1.1.1.1",
    "93.184.216.34",
    "104.18.32.7",
    "172.32.0.1",
    "100.63.255.255",
    "2606:4700:4700::1111",
    "2a00:1450:4001:81b::200e",
]

SECRET_URL = "https://hooks.example.test/hook/s3cr3t-path?token=topsecret"


def _assert_safe_error_result(result, expected_error):
    assert result.ok is False
    assert result.error == expected_error
    assert result.error in ERRORS
    text = repr(result)
    assert "s3cr3t-path" not in text
    assert "topsecret" not in text


# ─── URL GATE ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("raw,expected", ACCEPTED_URLS)
def test_url_gate_accepts_valid_https_urls(raw, expected):
    assert parse_webhook_url(raw) == expected


@pytest.mark.parametrize("raw", REFUSED_URLS)
def test_url_gate_refuses_hostile_and_malformed_urls(raw):
    with pytest.raises(ValueError):
        parse_webhook_url(raw)


def test_send_returns_invalid_url_without_resolving_or_leaking_path(mocker):
    resolver = fake_resolver({"hooks.example.test": ["93.184.216.34"]})
    connect_mock = mocker.patch("api.webhook_http.socket.create_connection")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(
        "http://hooks.example.test/hook/s3cr3t-path?token=topsecret",
        b"{}",
        {},
        sign_mock,
        resolver=resolver,
    )

    assert result == SendResult(False, None, "invalid_url")
    _assert_safe_error_result(result, "invalid_url")
    assert resolver.calls == 0
    assert connect_mock.call_count == 0
    assert sign_mock.call_count == 0


# ─── ADDRESS POLICY ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("address", REFUSED_ADDRESSES)
def test_address_policy_refuses_non_public_addresses(address):
    assert address_allowed(address) is False


@pytest.mark.parametrize("address", ALLOWED_ADDRESSES)
def test_address_policy_allows_public_addresses(address):
    assert address_allowed(address) is True


@pytest.mark.parametrize("address", REFUSED_ADDRESSES)
def test_send_refuses_every_non_public_resolved_address(address, mocker):
    resolver = fake_resolver({"hooks.example.test": [address]})
    connect_mock = mocker.patch("api.webhook_http.socket.create_connection")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "blocked_address")
    _assert_safe_error_result(result, "blocked_address")
    assert resolver.calls == 1
    assert connect_mock.call_count == 0
    assert sign_mock.call_count == 0


# ─── RESOLUTION ──────────────────────────────────────────────────────────────


def test_resolve_gaierror_returns_dns_without_connecting(mocker):
    resolver = fake_resolver({})
    connect_mock = mocker.patch("api.webhook_http.socket.create_connection")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "dns")
    _assert_safe_error_result(result, "dns")
    assert resolver.calls == 1
    assert connect_mock.call_count == 0
    assert sign_mock.call_count == 0


def test_resolve_empty_answer_returns_dns_without_connecting(mocker):
    resolver = fake_resolver({"hooks.example.test": []})
    connect_mock = mocker.patch("api.webhook_http.socket.create_connection")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "dns")
    _assert_safe_error_result(result, "dns")
    assert resolver.calls == 1
    assert connect_mock.call_count == 0
    assert sign_mock.call_count == 0


@pytest.mark.parametrize(
    "answers",
    [
        ["10.0.0.1"],
        ["93.184.216.34", "192.168.0.2"],
        ["::ffff:10.0.0.1"],
        ["64:ff9b::a00:1"],
        ["fd00::1"],
    ],
)
def test_resolve_blocked_or_mixed_answers_refuse_before_connect_and_sign(answers, mocker):
    resolver = fake_resolver({"hooks.example.test": answers})
    connect_mock = mocker.patch("api.webhook_http.socket.create_connection")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "blocked_address")
    _assert_safe_error_result(result, "blocked_address")
    assert resolver.calls == 1
    assert connect_mock.call_count == 0
    assert sign_mock.call_count == 0


# ─── PINNING & FAILOVER ──────────────────────────────────────────────────────


def test_pin_connects_to_vetted_literal_ip_and_maps_refusal_to_connect(mocker):
    resolver = fake_resolver({"hooks.example.test": ["93.184.216.34"]})
    connect_mock = mocker.patch(
        "api.webhook_http.socket.create_connection",
        side_effect=ConnectionRefusedError("refused"),
    )
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "connect")
    _assert_safe_error_result(result, "connect")
    assert resolver.calls == 1
    assert connect_mock.call_count == 1
    assert connect_mock.call_args[0][0] == ("93.184.216.34", 443)
    assert sign_mock.call_count == 0


def test_pin_tries_next_vetted_address_when_first_refuses(mocker):
    resolver = fake_resolver({"hooks.example.test": ["93.184.216.34", "104.18.32.7"]})
    connect_mock = mocker.patch(
        "api.webhook_http.socket.create_connection",
        side_effect=[
            ConnectionRefusedError("first refused"),
            ConnectionRefusedError("second refused"),
        ],
    )
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "connect")
    _assert_safe_error_result(result, "connect")
    assert resolver.calls == 1
    assert connect_mock.call_count == 2
    assert [call.args[0] for call in connect_mock.call_args_list] == [
        ("93.184.216.34", 443),
        ("104.18.32.7", 443),
    ]
    assert sign_mock.call_count == 0


def test_pin_deduplicates_identical_resolved_addresses(mocker):
    resolver = fake_resolver({"hooks.example.test": ["93.184.216.34", "93.184.216.34"]})
    connect_mock = mocker.patch(
        "api.webhook_http.socket.create_connection",
        side_effect=ConnectionRefusedError("refused"),
    )
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(SECRET_URL, b"{}", {}, sign_mock, resolver=resolver)

    assert result == SendResult(False, None, "connect")
    _assert_safe_error_result(result, "connect")
    assert resolver.calls == 1
    assert connect_mock.call_count == 1
    assert connect_mock.call_args[0][0] == ("93.184.216.34", 443)


def test_pin_passes_url_hostname_as_tls_server_hostname(mocker):
    resolver = fake_resolver({"hooks.example.test": ["2606:4700:4700::1111"]})
    fake_sock = mocker.Mock()
    connect_mock = mocker.patch(
        "api.webhook_http.socket.create_connection",
        return_value=fake_sock,
    )
    fake_context = mocker.Mock()
    fake_context.wrap_socket.side_effect = ssl.SSLCertVerificationError(1, "hostname mismatch")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(
        "https://hooks.example.test:8443/hook/s3cr3t-path?token=topsecret",
        b"{}",
        {},
        sign_mock,
        resolver=resolver,
        context=fake_context,
    )

    assert result == SendResult(False, None, "tls")
    _assert_safe_error_result(result, "tls")
    assert resolver.calls == 1
    assert connect_mock.call_args[0][0] == ("2606:4700:4700::1111", 8443)
    fake_context.wrap_socket.assert_called_once_with(
        fake_sock,
        server_hostname="hooks.example.test",
    )
    fake_sock.close.assert_called_once()
    assert sign_mock.call_count == 0


def test_the_signature_matches_the_documented_example():
    # Worked example documented in docs/WEBHOOKS.md ("Verifying the signature").
    body = (
        b'{"api_version":1,"created":"2023-11-14T22:13:20Z",'
        b'"data":{"partner_id":7},'
        b'"id":"evt_00000000000000000000000000000001",'
        b'"type":"partner.activated"}'
    )
    expected = (
        "t=1700000000,"
        "v1=c3260e51227ea4f78d6a56b20c5d8c037177d9c154c813978f5944b0cd8e2e67"
    )
    assert affiliate.sign("ptwh_example_secret", body, 1700000000) == expected


def test_slow_dns_exceeding_deadline_returns_timeout_without_connecting(mocker):
    def slow_resolver(host, port, type=0):
        time.sleep(0.2)
        return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("93.184.216.34", port))]

    connect_mock = mocker.patch("api.webhook_http.socket.create_connection")
    sign_mock = mocker.Mock(return_value="t=1,v1=abc")

    result = send(
        SECRET_URL,
        b"{}",
        {},
        sign_mock,
        resolver=slow_resolver,
        deadline=0.05,
    )

    assert result == SendResult(False, None, "timeout")
    assert connect_mock.call_count == 0
    assert sign_mock.call_count == 0


def test_slow_drip_tls_handshake_aborts_within_total_deadline():
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", 0))
    listener.listen(4)
    port = listener.getsockname()[1]
    stop = threading.Event()

    def serve_slow_tls():
        listener.settimeout(0.2)
        while not stop.is_set():
            try:
                client, _ = listener.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                client.settimeout(1.0)
                client.recv(4096)
                # Send a TLS 1.2 handshake record header promising 500 bytes,
                # then trickle 1 byte every 80ms so the per-read idle timeout never fires.
                client.sendall(b"\x16\x03\x03\x01\xf4")
                for _ in range(50):
                    if stop.wait(0.08):
                        break
                    client.sendall(b"\x00")
            except OSError:
                pass
            finally:
                try:
                    client.close()
                except OSError:
                    pass

    thread = threading.Thread(target=serve_slow_tls, daemon=True)
    thread.start()
    try:
        resolver = fake_resolver({"hooks.example.test": ["127.0.0.1"]})
        started = time.monotonic()
        result = send(
            f"https://hooks.example.test:{port}/in",
            b"{}",
            {},
            lambda _body: "t=1,v1=abc",
            resolver=resolver,
            policy=lambda ip: ip == "127.0.0.1",
            deadline=0.5,
            connect_timeout=0.35,
        )
        elapsed = time.monotonic() - started
    finally:
        stop.set()
        try:
            listener.close()
        except OSError:
            pass
        thread.join(timeout=2.0)

    assert result == SendResult(False, None, "timeout")
    assert elapsed < 1.5
