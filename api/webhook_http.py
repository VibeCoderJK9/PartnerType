"""SSRF-safe outbound HTTPS sender for outgoing webhooks.

Uses only the Python standard library (`http.client`, `ssl`, `socket`,
`ipaddress`). No redirects are followed and proxy environment variables are
never read. Every delivery resolves the host once, vets every returned IP
against an explicit deny-list plus global-address checks, pins the TCP socket
to the vetted IP while keeping TLS SNI and hostname verification on the
original host name, enforces a total deadline, and caps the response read.
"""
import http.client
import ipaddress
import re
import socket
import ssl
import threading
import time
from typing import NamedTuple, Optional
from urllib.parse import urlsplit


MAX_URL = 500
RESPONSE_CAP = 4096
CONNECT_TIMEOUT = 5.0
DEADLINE_SECONDS = 10.0
USER_AGENT = "PartnerType-Webhooks/1"

ERRORS = (
    "invalid_url",
    "dns",
    "blocked_address",
    "connect",
    "tls",
    "timeout",
    "redirect",
    "http_status",
    "bad_response",
)

_DENY = tuple(ipaddress.ip_network(n) for n in (
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.0.2.0/24",
    "192.88.99.0/24",
    "192.168.0.0/16",
    "198.18.0.0/15",
    "198.51.100.0/24",
    "203.0.113.0/24",
    "224.0.0.0/4",
    "240.0.0.0/4",
    "::/96",
    "::1/128",
    "::ffff:0:0/96",
    "64:ff9b::/96",
    "64:ff9b:1::/48",
    "100::/64",
    "2001::/32",
    "2001:db8::/32",
    "2002::/16",
    "fc00::/7",
    "fe80::/10",
    "fec0::/10",
    "ff00::/8",
))

_LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
_BLOCKED_TLDS = ("localhost", "local", "internal", "localdomain", "home", "lan")


class SendResult(NamedTuple):
    ok: bool
    status: Optional[int]
    error: Optional[str]


def address_allowed(text):
    """Return True only for globally routable public IPv4 or IPv6 addresses."""
    if not isinstance(text, str) or "%" in text:
        return False
    try:
        ip = ipaddress.ip_address(text)
    except ValueError:
        return False
    if any(ip.version == net.version and ip in net for net in _DENY):
        return False
    return ip.is_global and not (
        ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or ip.is_loopback
        or ip.is_link_local
    )


def parse_webhook_url(value):
    """Return `(host, port, path_and_query)` for an acceptable HTTPS URL, else ValueError."""
    if not isinstance(value, str):
        raise ValueError("url")
    value = value.strip(" ")
    if (
        not value
        or len(value) > MAX_URL
        or "\\" in value
        or "#" in value
        or any(not 32 < ord(c) < 127 for c in value)
    ):
        raise ValueError("url")
    try:
        parts = urlsplit(value)
        host, port = (parts.hostname or ""), parts.port
    except ValueError:
        raise ValueError("url")
    if (
        parts.scheme != "https"
        or not host
        or parts.username is not None
        or parts.password is not None
        or parts.fragment
        or port == 0
        or "%" in host
        or len(host) > 253
    ):
        raise ValueError("url")
    host = host[:-1] if host.endswith(".") else host
    labels = host.split(".")
    if (
        len(labels) < 2
        or not all(_LABEL.match(label) for label in labels)
        or labels[-1].isdigit()
        or not re.search(r"[a-z]", labels[-1])
        or labels[-1] in _BLOCKED_TLDS
    ):
        raise ValueError("url")
    path_and_query = (parts.path or "/") + ("?" + parts.query if parts.query else "")
    return host, port or 443, path_and_query


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    """Connect to a vetted literal IP while keeping TLS SNI and verification on `host`."""

    def __init__(self, host, port, pinned_ip, *, timeout, context):
        super().__init__(host, port, timeout=timeout, context=context)
        self._pinned_ip = pinned_ip

    def connect(self):
        sock = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        self.sock = sock
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except Exception:
            self.sock = None
            sock.close()
            raise


def send(
    url,
    body,
    headers,
    sign,
    *,
    resolver=None,
    policy=None,
    context=None,
    deadline=DEADLINE_SECONDS,
    connect_timeout=CONNECT_TIMEOUT,
):
    """POST `body` bytes to `url` with a fresh signature from `sign(body)`.

    Returns a `SendResult` whose `error` is always a short code from `ERRORS`
    or None; exception text, URLs and response bodies are never returned.
    """
    try:
        host, port, path_and_query = parse_webhook_url(url)
    except ValueError:
        return SendResult(False, None, "invalid_url")

    resolve = resolver or socket.getaddrinfo
    try:
        infos = resolve(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        return SendResult(False, None, "dns")
    if not infos:
        return SendResult(False, None, "dns")

    allow = policy or address_allowed
    addresses = []
    for info in infos:
        ip = info[4][0]
        if not allow(ip):
            return SendResult(False, None, "blocked_address")
        if ip not in addresses:
            addresses.append(ip)

    if context is None:
        tls_context = ssl.create_default_context()
        tls_context.minimum_version = ssl.TLSVersion.TLSv1_2
    else:
        tls_context = context

    end = time.monotonic() + deadline
    conn = None
    last_connect_error = "connect"

    for ip in addresses:
        remaining = end - time.monotonic()
        if remaining <= 0:
            return SendResult(False, None, "timeout")
        candidate = PinnedHTTPSConnection(
            host,
            port,
            ip,
            timeout=min(connect_timeout, remaining),
            context=tls_context,
        )
        try:
            candidate.connect()
        except ssl.SSLError:
            candidate.close()
            return SendResult(False, None, "tls")
        except (socket.timeout, TimeoutError):
            candidate.close()
            last_connect_error = "timeout"
            continue
        except OSError:
            candidate.close()
            last_connect_error = "connect"
            continue
        conn = candidate
        break

    if conn is None:
        return SendResult(False, None, last_connect_error)

    remaining = end - time.monotonic()
    if remaining <= 0:
        conn.close()
        return SendResult(False, None, "timeout")
    if conn.sock is not None:
        conn.sock.settimeout(remaining)

    timed_out = threading.Event()

    def _abort():
        timed_out.set()
        sock = conn.sock
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass

    timer = threading.Timer(remaining, _abort)
    timer.daemon = True
    timer.start()
    try:
        req_headers = {
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "Connection": "close",
        }
        if headers:
            req_headers.update(headers)
        req_headers["PartnerType-Signature"] = sign(body)
        conn.request("POST", path_and_query, body=body, headers=req_headers)
        resp = conn.getresponse()
        status = resp.status
        resp.read(RESPONSE_CAP)
    except (socket.timeout, TimeoutError):
        return SendResult(False, None, "timeout")
    except ssl.SSLError:
        if timed_out.is_set():
            return SendResult(False, None, "timeout")
        return SendResult(False, None, "tls")
    except http.client.HTTPException:
        if timed_out.is_set():
            return SendResult(False, None, "timeout")
        return SendResult(False, None, "bad_response")
    except OSError:
        if timed_out.is_set():
            return SendResult(False, None, "timeout")
        return SendResult(False, None, "connect")
    finally:
        timer.cancel()
        conn.close()

    if timed_out.is_set():
        return SendResult(False, None, "timeout")
    if 200 <= status <= 299:
        return SendResult(True, status, None)
    if 300 <= status <= 399:
        return SendResult(False, status, "redirect")
    return SendResult(False, status, "http_status")
