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


class _QuietThreadingHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False


class _Receiver:
    def __init__(self, cert_name, cert_pem, server):
        self.cert_name = cert_name
        self._cert_pem = cert_pem.decode("ascii")
        self._server = server
        self.port = server.server_address[1]
        self.requests = []
        self.sni = []
        self.bytes_sent = 0
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._response = {
            "mode": "normal",
            "status": 200,
            "delay": 0.0,
            "body": b"ok",
            "headers": None,
        }

    def respond(self, status=200, delay=0.0, body=b"ok", headers=None):
        with self._lock:
            self._response = {
                "mode": "normal",
                "status": status,
                "delay": delay,
                "body": body,
                "headers": dict(headers) if headers else None,
            }

    def redirect(self, status, location):
        self.respond(status=status, body=b"", headers={"Location": location})

    def delay(self, seconds, status=200):
        self.respond(status=status, delay=seconds)

    def drip_headers(self, interval, seconds):
        with self._lock:
            self._response = {
                "mode": "drip_headers",
                "interval": interval,
                "seconds": seconds,
            }

    def large_body(self, content_length, chunk_interval=0.05):
        with self._lock:
            self._response = {
                "mode": "large_body",
                "content_length": content_length,
                "chunk_interval": chunk_interval,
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

    def _add_bytes_sent(self, count):
        with self._lock:
            self.bytes_sent += count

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
                mode = cfg["mode"]
                try:
                    if mode == "drip_headers":
                        self.wfile.write(b"HTTP/1.1 200 OK\r\nX-Drip: ")
                        self.wfile.flush()
                        end_at = time.monotonic() + cfg["seconds"]
                        while time.monotonic() < end_at and not receiver._stop.is_set():
                            if receiver._stop.wait(cfg["interval"]):
                                break
                            self.wfile.write(b"a")
                            self.wfile.flush()
                        if not receiver._stop.is_set():
                            self.wfile.write(b"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            self.wfile.flush()
                        return

                    if mode == "large_body":
                        total = cfg["content_length"]
                        interval = cfg["chunk_interval"]
                        self.send_response(200)
                        self.send_header("Content-Length", str(total))
                        self.send_header("Connection", "close")
                        self.end_headers()
                        chunk = b"x" * 1024
                        sent = 0
                        while sent < total and not receiver._stop.is_set():
                            piece = chunk[: min(len(chunk), total - sent)]
                            self.wfile.write(piece)
                            self.wfile.flush()
                            sent += len(piece)
                            receiver._add_bytes_sent(len(piece))
                            if interval > 0 and sent < total:
                                if receiver._stop.wait(interval):
                                    break
                        return

                    if cfg["delay"] > 0:
                        if receiver._stop.wait(cfg["delay"]):
                            return
                    status = cfg["status"]
                    resp_body = b"" if status == 204 else cfg["body"]
                    self.send_response(status)
                    if status != 204:
                        self.send_header("Content-Length", str(len(resp_body)))
                    self.send_header("Connection", "close")
                    for key, value in (cfg["headers"] or {}).items():
                        self.send_header(key, value)
                    self.end_headers()
                    if resp_body:
                        self.wfile.write(resp_body)
                        receiver._add_bytes_sent(len(resp_body))
                except (BrokenPipeError, ConnectionResetError, OSError, ssl.SSLError):
                    pass

            do_POST = _handle
            do_GET = _handle

        server = _QuietThreadingHTTPServer(("127.0.0.1", 0), Handler)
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
            receiver._stop.set()
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)


class _PlainReceiver:
    def __init__(self, port):
        self.port = port
        self.requests = []


@contextmanager
def plain_http_receiver():
    """Run a plain HTTP (non-TLS) TCP listener on an ephemeral loopback port."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    sock.listen(8)
    sock.settimeout(0.1)
    receiver = _PlainReceiver(sock.getsockname()[1])
    stop = threading.Event()

    def _serve():
        while not stop.is_set():
            try:
                client, _ = sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                client.settimeout(1.0)
                data = client.recv(4096)
                receiver.requests.append(data)
                if data.startswith((b"GET ", b"POST ")):
                    client.sendall(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
                    )
                else:
                    client.sendall(
                        b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
            except OSError:
                pass
            finally:
                try:
                    client.close()
                except OSError:
                    pass

    thread = threading.Thread(target=_serve, daemon=True)
    thread.start()
    try:
        yield receiver
    finally:
        stop.set()
        try:
            sock.close()
        except OSError:
            pass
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
