"""One raw e-mail, read defensively: who wrote it, what it says, who vouches for it.

Everything here comes from a stranger until proven otherwise. A damaged message
gives what could be read, attachments are counted and never opened, and an ambiguous
sender is nobody.
"""
import hashlib
import re
from dataclasses import dataclass
from email.header import decode_header, make_header
from email.parser import BytesParser
from email.policy import EmailPolicy
from html.parser import HTMLParser

from api.validation import parse_email

MAX_TEXT = 8000
MAX_SUBJECT = 200
_MAX_HTML = 500_000
_MAX_HEADER = 4000
_CUT = " <cut"  # left open, so no address and no verdict is read from such a header
# The parser compares every line with every open part. An ordinary mail of 2 MB
# with ten parts stays below a tenth of this.
_MAX_WORK = 3_000_000
# One address, alone or behind a display name. A second address, a second pair
# of brackets or a comma outside quotes makes the header ambiguous.
_FROM = re.compile(r'\A(?:(?:"(?:[^"\\]|\\.)*"|[^<>",])*<\s*([^<>\s,;"]+@[^<>\s,;"]+)\s*>|\s*([^<>\s,;"]+@[^<>\s,;"]+))\s*\Z')
# Control characters other than tab and line ends, then marks that hide text or
# turn its direction. A table, because str.translate reads it directly.
_INVISIBLE = dict.fromkeys(
    code
    for first, last in ((0x00, 0x08), (0x0B, 0x0C), (0x0E, 0x1F), (0x7F, 0x9F), (0xAD, 0xAD),
                        (0x200B, 0x200F), (0x202A, 0x202E), (0x2060, 0x2069), (0xFEFF, 0xFEFF))
    for code in range(first, last + 1)
)
_POLISH_LETTERS = re.compile("[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]")
_POLISH_WORDS = re.compile(r"\b(?:prosze|klient\w*|firma|dzien|pozdrawiam|licencji|zapytanie|oferta)\b", re.I)


@dataclass(frozen=True)
class InboundMail:
    key: str                  # identifies the message, so it is taken once
    sender: str               # lower case; empty when there is not exactly one
    subject: str
    text: str
    attachments: int
    automatic: bool           # sent by a machine: reply robot, list, bounce
    language: str             # for the receipt
    auth_results: "str | None"  # the topmost Authentication-Results header


class _Bounded(EmailPolicy):
    """The standard rules with every header cut short, in the mail and its parts.

    The standard library needs minutes for a header of a megabyte.
    """

    def header_source_parse(self, sourcelines):
        name, value = super().header_source_parse(sourcelines)
        return name, value if len(value) <= _MAX_HEADER else value[:_MAX_HEADER] + _CUT


class _Text(HTMLParser):
    """The visible words of an HTML mail, one line per block."""

    _SKIP = {"script", "style", "head", "title", "template"}
    _BREAK = {"p", "br", "div", "tr", "li", "h1", "h2", "h3", "h4", "table", "blockquote"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self._skipping = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in self._SKIP:
            self._skipping += 1
        elif tag in self._BREAK:
            self.parts.append("\n")
        elif tag in ("td", "th"):
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in self._SKIP:
            self._skipping = max(0, self._skipping - 1)
        elif tag in self._BREAK:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self._skipping:
            self.parts.append(re.sub(r"\s+", " ", data))


def _html_text(html):
    parser = _Text()
    try:
        parser.feed(html[:_MAX_HTML])
        parser.close()
    except Exception:
        pass  # keep the words read so far
    lines = (re.sub(r"[ \xa0]+", " ", line).strip() for line in "".join(parser.parts).split("\n"))
    return "\n".join(line for line in lines if line)


def _clean(text):
    text = str(text).replace("\r\n", "\n").replace("\r", "\n").translate(_INVISIBLE)
    text = "\n".join(line.rstrip() for line in text.split("\n"))
    # Half of a surrogate pair is no character; the database refuses it.
    text = text.encode("utf-8", "replace").decode("utf-8")
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _header(message, name):
    """A header as readable text, or an empty string."""
    try:
        value = message.get(name)
        if value is None:
            return ""
        return " ".join(str(make_header(decode_header(str(value)))).split())
    except Exception:
        return ""


def _raw_headers(message, name):
    """The untouched values of a header, unfolded: (name, value) as they stood."""
    return [" ".join(str(value).split()) for key, value in message.raw_items()
            if key.lower() == name.lower()]


def _sender(message):
    values = _raw_headers(message, "From")
    if len(values) != 1:
        return ""
    found = _FROM.match(values[0])
    if not found:
        return ""
    try:
        return parse_email(found.group(1) or found.group(2)).lower()
    except ValueError:
        return ""


def _content(part):
    try:
        return part.get_content()
    except Exception:
        payload = part.get_payload(decode=True)
        return payload.decode("latin-1") if isinstance(payload, bytes) else ""


def _body(message):
    """The plain text, or the words of the HTML version when the plain one is blank."""
    for kind, as_text in (("plain", str), ("html", _html_text)):
        try:
            part = message.get_body(preferencelist=(kind,))
        except Exception:
            continue
        text = as_text(str(_content(part) or "")) if part is not None else ""
        if _clean(text):
            return text
    return ""


def _parts(message):
    """(attached mails, number of other attachments), top level only."""
    mails, others = [], 0
    try:
        for part in message.iter_attachments():
            if part.get_content_type() == "message/rfc822":
                mails.append(part)
            elif part.get_content_disposition() != "inline":
                others += 1
    except Exception:
        pass
    return mails, others


def _forwarded(part):
    """A mail attached to the mail, written out the way mail programs quote one."""
    inner = part.get_payload(0) if part.is_multipart() else None
    if inner is None:
        return ""
    return f"From: {_header(inner, 'From')}\nSubject: {_header(inner, 'Subject')}\n\n{_body(inner)}"


def _is_automatic(message):
    def value(name):
        return _header(message, name).strip().lower()

    return bool(
        value("Auto-Submitted") not in ("", "no")
        or value("Precedence") in ("bulk", "list", "junk", "auto_reply")
        or value("List-Id")
        or value("X-Autoreply") or value("X-Autorespond")
        or value("Return-Path") == "<>"
        or message.get_content_type() == "multipart/report"
    )


def _language(text):
    return "pl" if _POLISH_LETTERS.search(text) or _POLISH_WORDS.search(text) else "en"


def parse(raw):
    """Read one message. ValueError when it is built to keep the parser busy."""
    lowered = raw.lower()
    if (lowered.count(b"multipart/") + lowered.count(b"message/")) * len(raw.splitlines()) > _MAX_WORK:
        raise ValueError("The message has too many parts for its length")
    message = BytesParser(policy=_Bounded()).parsebytes(raw)
    sender = _sender(message)
    attached, attachments = _parts(message)
    text = "\n\n".join(piece for piece in [_body(message), *map(_forwarded, attached[:3])] if piece)
    text = _clean(text)[:MAX_TEXT]
    subject = _clean(_header(message, "Subject")).replace("\n", " ")[:MAX_SUBJECT]
    identity = _header(message, "Message-ID")
    # The sender is part of the key: a stranger who reuses a partner's
    # Message-ID must not make the partner's own mail look already read.
    material = f"{sender}\n{identity}".encode("utf-8", "replace") if identity else bytes(raw)
    results = _raw_headers(message, "Authentication-Results")
    return InboundMail(
        key=hashlib.sha256(material).hexdigest(), sender=sender, subject=subject, text=text,
        attachments=attachments, automatic=_is_automatic(message),
        language=_language(f"{subject}\n{text}"), auth_results=results[0] if results else None)


def is_authenticated(mail, authserv_id):
    """Whether our own receiving server reported DMARC pass for the sender's domain.

    Only the topmost Authentication-Results header is read. The receiving server
    writes it above everything the sender put into the message, so a forged copy
    further down never counts (RFC 8601, section 5).
    """
    value = mail.auth_results or ""
    # The server repeats addresses the sender chose, and a quoted one can hold
    # "; dmarc=pass". Two verdicts, or a header cut short, are no verdict.
    if value.endswith(_CUT) or len(re.findall(r"dmarc\s*=", value, re.I)) != 1:
        return False
    value = re.sub(r'"(?:[^"\\]|\\.)*"', "", value)
    while True:  # comments nest; what stands inside them is no verdict
        shorter = re.sub(r"\([^()]*\)", " ", value)
        if shorter == value:
            break
        value = shorter
    server, *results = (piece.split() for piece in value.split(";"))
    if not server or server[0].lower() != authserv_id.strip().lower():
        return False
    domain = mail.sender.rpartition("@")[2]
    for words in results:
        if words and words[0].lower() == "dmarc=pass":
            claimed = [w[12:].lower() for w in words if w.lower().startswith("header.from=")]
            return bool(domain) and claimed in ([], [domain])
    return False
