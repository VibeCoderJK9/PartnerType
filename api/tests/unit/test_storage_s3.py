"""Unit tests for pure-stdlib AWS SigV4 S3 object storage client (`api/storage.py`)."""
from __future__ import annotations

import hashlib
import http.server
import threading
import urllib.parse
import xml.etree.ElementTree as ET

import pytest

import uvicorn_server
from api.storage import ObjectStorage, S3Config, StorageError, storage_from_env


class _FakeS3State:
    def __init__(self):
        self.buckets: dict[str, dict[str, bytes]] = {}
        self.requests: list[tuple[str, str, dict[str, str]]] = []
        self.fail_next_status: int | None = None


def _start_fake_s3():
    state = _FakeS3State()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _parse(self):
            parsed = urllib.parse.urlsplit(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            parts = [urllib.parse.unquote(p) for p in parsed.path.lstrip("/").split("/") if p]
            bucket = parts[0] if parts else ""
            key = "/".join(parts[1:]) if len(parts) > 1 else ""
            headers = {k.lower(): v for k, v in self.headers.items()}
            state.requests.append((self.command, self.path, headers))
            return bucket, key, qs, headers

        def _maybe_fail(self):
            if state.fail_next_status is not None:
                code = state.fail_next_status
                state.fail_next_status = None
                self.send_response(code)
                self.end_headers()
                return True
            return False

        def do_HEAD(self):
            bucket, key, _, _ = self._parse()
            if self._maybe_fail():
                return
            if bucket not in state.buckets:
                self.send_response(404)
                self.end_headers()
                return
            if not key:
                self.send_response(200)
                self.end_headers()
                return
            data = state.buckets[bucket].get(key)
            if data is None:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()

        def do_PUT(self):
            bucket, key, _, _ = self._parse()
            length = int(self.headers.get("Content-Length") or "0")
            body = self.rfile.read(length) if length else b""
            if self._maybe_fail():
                return
            if not key:
                state.buckets.setdefault(bucket, {})
                self.send_response(200)
                self.end_headers()
                return
            if bucket not in state.buckets:
                self.send_response(404)
                self.end_headers()
                return
            state.buckets[bucket][key] = body
            self.send_response(200)
            self.send_header("ETag", f'"{hashlib.md5(body).hexdigest()}"')
            self.end_headers()

        def do_GET(self):
            bucket, key, qs, _ = self._parse()
            if self._maybe_fail():
                return
            if bucket not in state.buckets:
                self.send_response(404)
                self.end_headers()
                return
            if not key and qs.get("list-type") == ["2"]:
                prefix = (qs.get("prefix") or [""])[0]
                root = ET.Element("ListBucketResult", xmlns="http://s3.amazonaws.com/doc/2006-03-01/")
                for k, v in sorted(state.buckets[bucket].items()):
                    if prefix and not k.startswith(prefix):
                        continue
                    c = ET.SubElement(root, "Contents")
                    ET.SubElement(c, "Key").text = k
                    ET.SubElement(c, "Size").text = str(len(v))
                    ET.SubElement(c, "ETag").text = f'"{hashlib.md5(v).hexdigest()}"'
                ET.SubElement(root, "IsTruncated").text = "false"
                xml_bytes = ET.tostring(root, encoding="utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/xml")
                self.send_header("Content-Length", str(len(xml_bytes)))
                self.end_headers()
                self.wfile.write(xml_bytes)
                return
            data = state.buckets[bucket].get(key)
            if data is None:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_DELETE(self):
            bucket, key, _, _ = self._parse()
            if self._maybe_fail():
                return
            if bucket in state.buckets:
                state.buckets[bucket].pop(key, None)
            self.send_response(204)
            self.end_headers()

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, state


@pytest.fixture
def fake_s3():
    server, state = _start_fake_s3()
    host, port = server.server_address
    yield f"http://{host}:{port}", state
    server.shutdown()
    server.server_close()


def test_storage_from_env_disabled_by_default(monkeypatch):
    for name in (
        "PARTNERTYPE_S3_ENDPOINT",
        "PARTNERTYPE_S3_BUCKET",
        "PARTNERTYPE_S3_ACCESS_KEY",
        "PARTNERTYPE_S3_SECRET_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    assert storage_from_env() is None


def test_storage_config_fails_closed_on_partial_or_bad_env(monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", "http://127.0.0.1:9000")
    monkeypatch.delenv("PARTNERTYPE_S3_BUCKET", raising=False)
    with pytest.raises(ValueError, match="PARTNERTYPE_S3_BUCKET"):
        S3Config.from_env()

    monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "bad/bucket")
    monkeypatch.setenv("PARTNERTYPE_S3_ACCESS_KEY", "ak")
    monkeypatch.setenv("PARTNERTYPE_S3_SECRET_KEY", "sk")
    with pytest.raises(ValueError, match="PARTNERTYPE_S3_BUCKET"):
        S3Config.from_env()

    monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "valid-bucket")
    monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", "http://user:pass@127.0.0.1:9000")
    with pytest.raises(ValueError, match="PARTNERTYPE_S3_ENDPOINT"):
        S3Config.from_env()


def test_sigv4_crud_streaming_and_listing(fake_s3, monkeypatch, tmp_path):
    endpoint, state = fake_s3
    secret_file = tmp_path / "s3_secret"
    secret_file.write_text("super-secret-test-key\n")
    monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", endpoint)
    monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "pt-docs")
    monkeypatch.setenv("PARTNERTYPE_S3_REGION", "eu-central-1")
    monkeypatch.setenv("PARTNERTYPE_S3_ACCESS_KEY", "pt-access")
    monkeypatch.setenv("PARTNERTYPE_S3_SECRET_KEY_FILE", str(secret_file))
    monkeypatch.setenv("PARTNERTYPE_S3_PREFIX", "tenant-a")

    store = storage_from_env()
    assert isinstance(store, ObjectStorage)

    with pytest.raises(StorageError):
        store.head_bucket()

    store.ensure_bucket()
    assert store.head_bucket() is True

    key = store.full_key("knowledge/test file.pdf")
    assert key == "tenant-a/knowledge/test file.pdf"
    payload = b"%PDF-1.4\n" + b"A" * 5000
    store.put_object(key, payload, content_type="application/pdf")

    # Verify AWS SigV4 headers on PUT request.
    put_headers = [h for m, _, h in state.requests if m == "PUT"][-1]
    assert put_headers["authorization"].startswith("AWS4-HMAC-SHA256 Credential=pt-access/")
    assert "/eu-central-1/s3/aws4_request" in put_headers["authorization"]
    assert put_headers["x-amz-content-sha256"] == hashlib.sha256(payload).hexdigest()

    assert store.head_object(key) == len(payload)
    chunks = list(store.get_object_stream(key, chunk_size=1024))
    assert len(chunks) >= 5
    assert b"".join(chunks) == payload

    listed = store.list_objects(prefix="tenant-a/knowledge/")
    assert len(listed) == 1
    assert listed[0]["key"] == key
    assert listed[0]["size"] == len(payload)

    store.delete_object(key)
    assert store.head_object(key) is None
    with pytest.raises(LookupError):
        store.get_object_bytes(key)
    # Deleting a missing object stays idempotent.
    store.delete_object(key)

    state.fail_next_status = 500
    with pytest.raises(StorageError):
        store.put_object(key, b"x")


def _s3_env(monkeypatch, endpoint):
    monkeypatch.setenv("PARTNERTYPE_S3_ENDPOINT", endpoint)
    monkeypatch.setenv("PARTNERTYPE_S3_BUCKET", "pt-new")
    monkeypatch.setenv("PARTNERTYPE_S3_ACCESS_KEY", "pt-access")
    monkeypatch.setenv("PARTNERTYPE_S3_SECRET_KEY", "test-secret")


def test_the_server_creates_a_missing_bucket_before_it_takes_traffic(fake_s3, monkeypatch):
    endpoint, _state = fake_s3
    _s3_env(monkeypatch, endpoint)
    seen = []
    monkeypatch.setattr(
        "uvicorn.run", lambda *_a, **_k: seen.append(storage_from_env().head_bucket()))
    uvicorn_server.main()
    assert seen == [True]


@pytest.mark.parametrize("endpoint", ["http://127.0.0.1:1", "not an address"])
def test_the_server_starts_when_the_storage_cannot_be_prepared(monkeypatch, endpoint):
    _s3_env(monkeypatch, endpoint)
    started = []
    monkeypatch.setattr("uvicorn.run", lambda *_a, **_k: started.append(True))
    uvicorn_server.main()
    assert started == [True]
