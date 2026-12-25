"""S3-compatible object storage client using pure Python stdlib AWS SigV4.

Works with MinIO, AWS S3, Cloudflare R2, Hetzner Object Storage, and any
path-style S3-compatible endpoint with zero external SDK dependencies.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import hmac
import logging
import os
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass

from api.config import secret

logger = logging.getLogger(__name__)

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_DEFAULT_REGION = "us-east-1"
_DEFAULT_TIMEOUT = 30
_UNSIGNED_HASH = hashlib.sha256(b"").hexdigest()


class StorageError(RuntimeError):
    """Raised when S3-compatible object storage cannot complete an operation."""


@dataclass(frozen=True)
class S3Config:
    endpoint: str
    bucket: str
    region: str
    access_key: str
    secret_key: str
    prefix: str = ""
    timeout: int = _DEFAULT_TIMEOUT

    @classmethod
    def from_env(cls) -> S3Config | None:
        endpoint = os.environ.get("PARTNERTYPE_S3_ENDPOINT", "").strip().rstrip("/")
        bucket = os.environ.get("PARTNERTYPE_S3_BUCKET", "").strip()
        if not endpoint and not bucket:
            return None
        if not endpoint or not bucket:
            raise ValueError(
                "Set both PARTNERTYPE_S3_ENDPOINT and PARTNERTYPE_S3_BUCKET to enable object storage."
            )
        parsed = urllib.parse.urlsplit(endpoint)
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("PARTNERTYPE_S3_ENDPOINT must be a clean http:// or https:// origin.")
        if "/" in bucket or ".." in bucket or not bucket:
            raise ValueError("Invalid PARTNERTYPE_S3_BUCKET name.")

        access_key = secret("PARTNERTYPE_S3_ACCESS_KEY")
        secret_key = secret("PARTNERTYPE_S3_SECRET_KEY")
        if not access_key or not secret_key:
            raise ValueError(
                "PARTNERTYPE_S3_ACCESS_KEY and PARTNERTYPE_S3_SECRET_KEY are required for object storage."
            )

        region = os.environ.get("PARTNERTYPE_S3_REGION", _DEFAULT_REGION).strip() or _DEFAULT_REGION
        raw_prefix = os.environ.get("PARTNERTYPE_S3_PREFIX", "").strip().strip("/")
        if ".." in raw_prefix:
            raise ValueError("Invalid PARTNERTYPE_S3_PREFIX.")
        raw_timeout = os.environ.get("PARTNERTYPE_S3_TIMEOUT", str(_DEFAULT_TIMEOUT)).strip()
        try:
            timeout = int(raw_timeout)
        except ValueError as exc:
            raise ValueError("PARTNERTYPE_S3_TIMEOUT must be a positive integer.") from exc
        if timeout < 1 or timeout > 300:
            raise ValueError("PARTNERTYPE_S3_TIMEOUT must be between 1 and 300 seconds.")

        return cls(
            endpoint=endpoint,
            bucket=bucket,
            region=region,
            access_key=access_key,
            secret_key=secret_key,
            prefix=raw_prefix,
            timeout=timeout,
        )


def _hmac_sha256(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).digest()


def _signing_key(secret_key: str, datestamp: str, region: str, service: str = "s3") -> bytes:
    k_date = _hmac_sha256(("AWS4" + secret_key).encode("utf-8"), datestamp)
    k_region = _hmac_sha256(k_date, region)
    k_service = _hmac_sha256(k_region, service)
    return _hmac_sha256(k_service, "aws4_request")


def _encode_uri_path(path: str) -> str:
    return "/".join(urllib.parse.quote(seg, safe="-_.~") for seg in path.split("/"))


def _canonical_query(params: dict[str, str] | None) -> str:
    if not params:
        return ""
    pairs = sorted((str(k), str(v)) for k, v in params.items())
    return "&".join(
        f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}"
        for k, v in pairs
    )


class ObjectStorage:
    """Path-style S3-compatible object storage client."""

    def __init__(self, config: S3Config):
        self.config = config
        parsed = urllib.parse.urlsplit(config.endpoint)
        self._host = parsed.netloc
        self._base_path = parsed.path.rstrip("/")
        self._opener = (
            urllib.request.build_opener(urllib.request.ProxyHandler({}))
            if parsed.hostname in _LOOPBACK_HOSTS
            else urllib.request.build_opener()
        )

    def full_key(self, relative_key: str) -> str:
        clean = relative_key.lstrip("/")
        if not clean or ".." in clean.split("/"):
            raise ValueError("Invalid object key.")
        return f"{self.config.prefix}/{clean}" if self.config.prefix else clean

    def _signed_request(
        self,
        method: str,
        key: str | None = None,
        *,
        body: bytes | None = None,
        params: dict[str, str] | None = None,
        content_type: str | None = None,
    ) -> urllib.request.Request:
        now = _dt.datetime.now(_dt.timezone.utc)
        amz_date = now.strftime("%Y%m%dT%H%M%SZ")
        datestamp = now.strftime("%Y%m%d")

        if key is None:
            raw_path = f"{self._base_path}/{self.config.bucket}"
        else:
            raw_path = f"{self._base_path}/{self.config.bucket}/{key.lstrip('/')}"
        canonical_uri = _encode_uri_path(raw_path)
        canonical_qs = _canonical_query(params)

        payload_hash = (
            hashlib.sha256(body).hexdigest() if body is not None else _UNSIGNED_HASH
        )

        signed_map = {
            "host": self._host,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        if content_type:
            signed_map["content-type"] = content_type

        sorted_keys = sorted(signed_map)
        canonical_headers = "".join(f"{k}:{signed_map[k]}\n" for k in sorted_keys)
        signed_headers = ";".join(sorted_keys)

        canonical_request = "\n".join((
            method.upper(),
            canonical_uri,
            canonical_qs,
            canonical_headers,
            signed_headers,
            payload_hash,
        ))
        credential_scope = f"{datestamp}/{self.config.region}/s3/aws4_request"
        string_to_sign = "\n".join((
            "AWS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ))
        sig_key = _signing_key(self.config.secret_key, datestamp, self.config.region)
        signature = hmac.new(sig_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

        authorization = (
            f"AWS4-HMAC-SHA256 Credential={self.config.access_key}/{credential_scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        )

        url = f"{self.config.endpoint}{canonical_uri[len(self._base_path):]}"
        if canonical_qs:
            url = f"{url}?{canonical_qs}"

        headers = {
            "Host": self._host,
            "x-amz-date": amz_date,
            "x-amz-content-sha256": payload_hash,
            "Authorization": authorization,
        }
        if content_type:
            headers["Content-Type"] = content_type
        return urllib.request.Request(url, data=body, headers=headers, method=method.upper())

    def head_bucket(self, timeout: int | None = None) -> bool:
        req = self._signed_request("HEAD", None)
        try:
            with self._opener.open(req, timeout=timeout or min(self.config.timeout, 5)) as resp:
                return 200 <= resp.status < 300
        except urllib.error.HTTPError as exc:
            raise StorageError(f"Bucket check failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage is unreachable.") from exc

    def ensure_bucket(self, timeout: int | None = None) -> None:
        timeout = timeout or self.config.timeout
        req = self._signed_request("HEAD", None)
        try:
            with self._opener.open(req, timeout=timeout):
                return
        except urllib.error.HTTPError as exc:
            if exc.code != 404:
                raise StorageError(f"Bucket probe failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage is unreachable.") from exc

        create_req = self._signed_request("PUT", None, body=b"")
        try:
            with self._opener.open(create_req, timeout=timeout):
                return
        except urllib.error.HTTPError as exc:
            if exc.code not in (200, 409):
                raise StorageError(f"Bucket creation failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage is unreachable.") from exc

    def put_object(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
    ) -> str:
        req = self._signed_request("PUT", key, body=data, content_type=content_type)
        try:
            with self._opener.open(req, timeout=self.config.timeout) as resp:
                if not (200 <= resp.status < 300):
                    raise StorageError(f"Upload failed (HTTP {resp.status}).")
        except urllib.error.HTTPError as exc:
            raise StorageError(f"Upload failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage upload failed.") from exc
        return key

    def head_object(self, key: str) -> int | None:
        req = self._signed_request("HEAD", key)
        try:
            with self._opener.open(req, timeout=self.config.timeout) as resp:
                length = resp.headers.get("Content-Length")
                return int(length) if length and length.isdigit() else 0
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
            raise StorageError(f"Object stat failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage stat failed.") from exc

    def get_object_stream(self, key: str, chunk_size: int = 1024 * 1024):
        req = self._signed_request("GET", key)
        try:
            resp = self._opener.open(req, timeout=self.config.timeout)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise LookupError("Object not found in storage.") from exc
            raise StorageError(f"Object download failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage download failed.") from exc

        def _chunks():
            try:
                while True:
                    piece = resp.read(chunk_size)
                    if not piece:
                        break
                    yield piece
            finally:
                resp.close()

        return _chunks()

    def get_object_bytes(self, key: str) -> bytes:
        return b"".join(self.get_object_stream(key))

    def delete_object(self, key: str) -> None:
        req = self._signed_request("DELETE", key)
        try:
            with self._opener.open(req, timeout=self.config.timeout):
                return
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return
            raise StorageError(f"Object delete failed (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise StorageError("Object storage delete failed.") from exc

    def list_objects(self, prefix: str = "") -> list[dict]:
        """List objects under `prefix` using S3 ListObjectsV2."""
        items: list[dict] = []
        token: str | None = None
        while True:
            params = {"list-type": "2"}
            if prefix:
                params["prefix"] = prefix
            if token:
                params["continuation-token"] = token
            req = self._signed_request("GET", None, params=params)
            try:
                with self._opener.open(req, timeout=self.config.timeout) as resp:
                    payload = resp.read()
            except urllib.error.HTTPError as exc:
                raise StorageError(f"Object listing failed (HTTP {exc.code}).") from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                raise StorageError("Object storage listing failed.") from exc

            try:
                root = ET.fromstring(payload)
            except ET.ParseError as exc:
                raise StorageError("Invalid S3 listing XML.") from exc

            ns = ""
            if root.tag.startswith("{"):
                ns = root.tag.split("}", 1)[0] + "}"

            for node in root.findall(f"{ns}Contents"):
                k = node.findtext(f"{ns}Key")
                if not k:
                    continue
                size_raw = node.findtext(f"{ns}Size") or "0"
                etag = (node.findtext(f"{ns}ETag") or "").strip('"')
                items.append({
                    "key": k,
                    "size": int(size_raw) if size_raw.isdigit() else 0,
                    "etag": etag,
                })

            truncated = (root.findtext(f"{ns}IsTruncated") or "").lower() == "true"
            next_token = root.findtext(f"{ns}NextContinuationToken")
            if not truncated or not next_token:
                break
            token = next_token
        return items


def storage_from_env() -> ObjectStorage | None:
    cfg = S3Config.from_env()
    return ObjectStorage(cfg) if cfg is not None else None


def prepare_bucket() -> None:
    """Create the configured bucket when it is missing.

    A failure leaves the server running without file storage: `/readyz` reports
    it, and everything that needs only the database keeps working.
    """
    try:
        store = storage_from_env()
        if store is not None:
            store.ensure_bucket(timeout=5)
    except (StorageError, ValueError) as exc:
        logger.warning("Object storage is not ready: %s", exc)
