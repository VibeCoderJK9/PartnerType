"""The operator's mailbox, read over IMAP and never changed.

The mailbox opens read-only (EXAMINE) and messages are fetched with PEEK, so
nothing here marks, moves or deletes a mail: which messages were taken is
remembered in the database. Settings come from the environment, like the
outgoing mail in api/email_service.py, and every failure has a stable code the
administrator's screen explains.
"""
import imaplib
import os
import re
import ssl
from contextlib import contextmanager
from dataclasses import dataclass, field

from api.config import secret
from api.validation import parse_email

TIMEOUT_SECONDS = 20
# A mail is read up to here. The text comes first and attachments, which are
# never used, come after it, so a large mail loses nothing that matters.
MAX_MESSAGE_BYTES = 2 * 1024 * 1024
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


class MailboxError(Exception):
    """`code` is one of: configuration, unreachable, certificate, sign_in, folder, protocol."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class MailboxConfig:
    host: str
    port: int
    user: str
    password: str = field(repr=False)
    address: str
    folder: str
    tls: bool
    authserv_id: str
    poll_seconds: int


def _setting(name, default=""):
    return os.environ.get(f"PARTNERTYPE_INBOX_{name}", "").strip() or default


def _number(name, default, low, high):
    value = _setting(name, str(default))
    if not value.isdecimal() or not low <= int(value) <= high:
        raise ValueError(name)
    return int(value)


def settings():
    """The configured mailbox, or None when the operator set none up."""
    host = _setting("HOST")
    if not host:
        return None
    try:
        tls = {"on": True, "off": False}[_setting("TLS", "on").lower()]
        if not tls and os.environ.get("PARTNERTYPE_ENV") not in ("development", "test", "staging"):
            raise ValueError("TLS")
        user = _setting("USER")
        folder = _setting("FOLDER", "INBOX")
        if re.search(r'[\x00-\x1f\x7f"\\]|[^\x00-\x7f]', folder + user + host):
            raise ValueError("FOLDER")
        return MailboxConfig(
            host=host, port=_number("PORT", 993, 1, 65535), user=user,
            password=secret("PARTNERTYPE_INBOX_PASSWORD"),
            address=parse_email(_setting("ADDRESS", user)).lower(), folder=folder, tls=tls,
            authserv_id=_setting("AUTHSERV_ID"),
            poll_seconds=_number("POLL_SECONDS", 60, 15, 3600))
    except (KeyError, ValueError, OSError) as exc:
        raise MailboxError("configuration") from exc


@contextmanager
def _failures():
    """Every way a mailbox can fail, as one exception with a code."""
    try:
        yield
    except ssl.SSLCertVerificationError as exc:
        raise MailboxError("certificate") from exc
    except (imaplib.IMAP4.abort, OSError) as exc:
        raise MailboxError("unreachable") from exc
    except (imaplib.IMAP4.error, ValueError, IndexError, TypeError) as exc:
        raise MailboxError("protocol") from exc


class Mailbox:
    def __init__(self, connection):
        self._connection = connection
        self.validity = self._announced("UIDVALIDITY")
        self.next_uid = self._announced("UIDNEXT")

    def _announced(self, name):
        return int(self._connection.response(name)[1][0])

    def _search(self, *criteria):
        with _failures():
            _, data = self._connection.uid("SEARCH", *criteria)
            return sorted(int(uid) for uid in (data[0] or b"").split())

    def uids_after(self, last):
        # "n:*" always includes the newest message, even when it is below n.
        return [uid for uid in self._search("UID", f"{last + 1}:*") if uid > last]

    def uids_since(self, moment):
        return self._search("SINCE", f"{moment.day:02d}-{_MONTHS[moment.month - 1]}-{moment.year}")

    def fetch(self, uid):
        """The raw message, cut at MAX_MESSAGE_BYTES; None when it is gone."""
        with _failures():
            _, data = self._connection.uid("FETCH", str(uid), f"(BODY.PEEK[]<0.{MAX_MESSAGE_BYTES}>)")
            return next((bytes(part[1]) for part in data if isinstance(part, tuple)), None)


@contextmanager
def open_mailbox(config):
    """Sign in, open the folder read-only, sign out."""
    with _failures():
        if config.tls:
            connection = imaplib.IMAP4_SSL(config.host, config.port, timeout=TIMEOUT_SECONDS,
                                           ssl_context=ssl.create_default_context())
        else:
            connection = imaplib.IMAP4(config.host, config.port, timeout=TIMEOUT_SECONDS)
    try:
        with _failures():
            try:
                connection.login(config.user, config.password)
            except imaplib.IMAP4.abort:
                raise
            except (imaplib.IMAP4.error, UnicodeError) as exc:
                raise MailboxError("sign_in") from exc
            status, _ = connection.select(f'"{config.folder}"', readonly=True)
            if status != "OK":
                raise MailboxError("folder")
            mailbox = Mailbox(connection)
        yield mailbox
    finally:
        try:
            connection.logout()
        except (imaplib.IMAP4.error, OSError):
            pass
