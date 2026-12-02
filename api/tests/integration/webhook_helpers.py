"""Test-only helpers for outgoing webhooks. Everything writes to the per-test
database from api/tests/conftest.py."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import functools
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import ssl
import tempfile
import threading
import time

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from api import webhook_http, webhooks
from api.db import get_conn
from api.postgres import system_context


def endpoint_for(
    url="https://hooks.example.test/in",
    events=("lead.created",),
    enabled=True,
    description="",
):
    """Insert one webhook endpoint with a fresh secret under system context."""
    raw_secret = webhooks.new_secret()
    ciphertext = webhooks._cipher().encrypt(raw_secret.encode()).decode()
    fingerprint = webhooks._fingerprint(raw_secret)
    with system_context("test webhook endpoint"), get_conn() as conn:
        row = conn.execute(
            """INSERT INTO webhook_endpoints
                   (url, description, events, secret_ciphertext, secret_fingerprint, enabled)
               VALUES (?, ?, ?, ?, ?, ?)
               RETURNING id, url""",
            (url, description, list(events), ciphertext, fingerprint, bool(enabled)),
        ).fetchone()
    return {"id": row["id"], "url": row["url"], "secret": raw_secret}


def outbox():
    """Return every webhook_events row ordered by creation."""
    with system_context("test webhook outbox"), get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM webhook_events ORDER BY created_at, id"
        ).fetchall()
    return [dict(row) for row in rows]


def deliveries():
    """Return every webhook_deliveries row ordered by creation."""
    with system_context("test webhook deliveries"), get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM webhook_deliveries ORDER BY created_at, id"
        ).fetchall()
    return [dict(row) for row in rows]


def fake_resolver(answers):
    """Return a getaddrinfo-shaped callable backed by a host -> [ip, ...] map."""
    def _resolve(host, port, family=0, type=0, proto=0, flags=0):
        _resolve.calls += 1
        if host not in answers:
            raise socket.gaierror(socket.EAI_NONAME, f"unknown host: {host}")
        entries = []
        for addr in answers[host]:
            if isinstance(addr, str) and ":" in addr:
                entries.append((
                    socket.AF_INET6,
                    socket.SOCK_STREAM,
                    socket.IPPROTO_TCP,
                    "",
                    (addr, port, 0, 0),
                ))
            else:
                entries.append((
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    socket.IPPROTO_TCP,
                    "",
                    (addr, port),
                ))
        return entries

    _resolve.calls = 0
    return _resolve


def _make_self_signed_cert(cert_name):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cert_name)])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(hours=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DNSName(cert_name)]),
            critical=False,
        )
        .add_extension(
            x509.BasicConstraints(ca=True, path_length=None),
            critical=True,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=True,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(key.public_key()),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    cert_pem = cert.public_bytes(serialization.Encoding.PEM)
    key_pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.TraditionalOpenSSL,
        encryption_algorithm=serialization.NoEncryption(),
    )
    return cert_pem, key_pem


class _Receiver:
    def __init__(self, cert_name, cert_pem, server):
        self.cert_name = cert_name
        self._cert_pem = cert_pem.decode("ascii")
        self._server = server
        self.port = server.server_address[1]
        self.requests = []
        self.sni = []
        self._lock = threading.Lock()
        self._response = {
            "status": 200,
            "delay": 0.0,
            "body": b"ok",
            "headers": None,
        }

    def respond(self, status=200, delay=0.0, body=b"ok", headers=None):
        with self._lock:
            self._response = {
                "status": status,
                "delay": delay,
                "body": body,
                "headers": dict(headers) if headers else None,
            }

    def _current_response(self):
        with self._lock:
            return dict(self._response)

    def _record(self, method, path, headers, body):
        with self._lock:
            self.requests.append((method, path, headers, body))

    def _record_sni(self, server_name):
        with self._lock:
            self.sni.append(server_name)

    def client_context(self):
        ctx = ssl.create_default_context(cadata=self._cert_pem)
        ctx.check_hostname = True
        ctx.verify_mode = ssl.CERT_REQUIRED
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        return ctx


@contextmanager
def tls_receiver(cert_name="hooks.example.test"):
    """Run a local TLS HTTP server on an ephemeral loopback port with a throwaway cert."""
    cert_pem, key_pem = _make_self_signed_cert(cert_name)
    with tempfile.TemporaryDirectory() as tmpdir:
        cert_file = Path(tmpdir) / "cert.pem"
        key_file = Path(tmpdir) / "key.pem"
        cert_file.write_bytes(cert_pem)
        key_file.write_bytes(key_pem)

        receiver_holder = []

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                pass

            def _handle(self):
                receiver = receiver_holder[0]
                length = int(self.headers.get("Content-Length", "0") or "0")
                body = self.rfile.read(length) if length > 0 else b""
                receiver._record(self.command, self.path, dict(self.headers.items()), body)
                cfg = receiver._current_response()
                if cfg["delay"] > 0:
                    time.sleep(cfg["delay"])
                resp_body = cfg["body"]
                try:
                    self.send_response(cfg["status"])
                    self.send_header("Content-Length", str(len(resp_body)))
                    self.send_header("Connection", "close")
                    for key, value in (cfg["headers"] or {}).items():
                        self.send_header(key, value)
                    self.end_headers()
                    if resp_body:
                        self.wfile.write(resp_body)
                except (BrokenPipeError, ConnectionResetError, OSError, ssl.SSLError):
                    pass

            do_POST = _handle
            do_GET = _handle

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        server_ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        server_ctx.load_cert_chain(certfile=str(cert_file), keyfile=str(key_file))

        def _sni_callback(_ssl_sock, server_name, _ssl_ctx):
            if receiver_holder:
                receiver_holder[0]._record_sni(server_name)
            return None

        server_ctx.sni_callback = _sni_callback
        server.socket = server_ctx.wrap_socket(server.socket, server_side=True)

        receiver = _Receiver(cert_name, cert_pem, server)
        receiver_holder.append(receiver)

        thread = threading.Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.05},
            daemon=True,
        )
        thread.start()
        try:
            yield receiver
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


def tls_sender(receiver, resolver=None):
    """Return a webhook_http.send partial wired to `receiver` through pinned TLS."""
    if resolver is None:
        resolver = fake_resolver({receiver.cert_name: ["127.0.0.1"]})

    return functools.partial(
        webhook_http.send,
        resolver=resolver,
        policy=lambda ip: ip == "127.0.0.1",
        context=receiver.client_context(),
    )


def recording_sender(status=200):
    """Return `(send_fn, calls)` that signs without touching the network."""
    calls = []
    lock = threading.Lock()

    def _send(url, body, headers, sign):
        sent_headers = {
            "Content-Type": "application/json",
            "User-Agent": webhook_http.USER_AGENT,
            "Connection": "close",
            **(headers or {}),
            "PartnerType-Signature": sign(body),
        }
        with lock:
            calls.append({"url": url, "body": body, "headers": sent_headers})
        if 200 <= status <= 299:
            return webhook_http.SendResult(True, status, None)
        if 300 <= status <= 399:
            return webhook_http.SendResult(False, status, "redirect")
        return webhook_http.SendResult(False, status, "http_status")

    return _send, calls
