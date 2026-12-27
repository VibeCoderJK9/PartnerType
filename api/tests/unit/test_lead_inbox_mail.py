"""Reading a raw e-mail: who wrote it, what it says and whether a person sent it."""
import time
from email.message import EmailMessage

import pytest

from api.lead_inbox import mail


def raw(body="Dzień dobry", *, html=None, headers=(), sender="Ola <ola@partner.test>", subject="Lead"):
    message = EmailMessage()
    if sender is not None:
        message["From"] = sender
    message["To"] = "leady@producent.test"
    message["Subject"] = subject
    message["Message-ID"] = "<one@partner.test>"
    for name, value in headers:
        message[name] = value
    if body is not None:
        message.set_content(body)
        if html:
            message.add_alternative(html, subtype="html")
    else:
        message.set_content(html, subtype="html")
    return message.as_bytes()


# ─── who wrote it ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("header", [
    "ola@partner.test", "Ola <ola@partner.test>", '"Nowak, Ola" <OLA@partner.test>',
    '"boss@producent.test" <ola@partner.test>',
])
def test_the_sender_is_the_one_real_address(header):
    source = b"From: " + header.encode() + b"\r\nMessage-ID: <a@b>\r\n\r\ntext"
    assert mail.parse(source).sender == "ola@partner.test"


@pytest.mark.parametrize("lines", [
    b"From: ola@partner.test, eve@evil.test",
    b"From: ola@partner.test\r\nFrom: eve@evil.test",
    b"From: ola@partner.test <eve@evil.test> <ola@partner.test>",
    b"From: not an address",
    b"X-Nothing: here",
])
def test_an_ambiguous_or_missing_sender_is_nobody(lines):
    assert mail.parse(lines + b"\r\n\r\ntext").sender == ""


def test_the_folded_and_encoded_from_header_still_gives_the_address():
    source = b"From: =?utf-8?q?Ola_=C5=BB=C3=B3=C5=82=C4=87?=\r\n <ola@partner.test>\r\n\r\ntext"
    assert mail.parse(source).sender == "ola@partner.test"


# ─── what it says ────────────────────────────────────────────────────────────

def test_plain_text_wins_over_html():
    found = mail.parse(raw("Zwykły tekst", html="<p>HTML</p>"))
    assert found.text == "Zwykły tekst"
    assert found.subject == "Lead"


def test_html_only_mail_becomes_readable_lines_without_scripts():
    found = mail.parse(raw(None, html=(
        "<html><head><title>x</title><style>p{color:red}</style></head><body>"
        "<p>Firma:&nbsp;Alfa</p><p>NIP: 123<br>Tel: 5</p><script>steal()</script>"
        "<table><tr><td>Ilość</td><td>20</td></tr></table></body></html>")))
    assert found.text == "Firma: Alfa\nNIP: 123\nTel: 5\nIlość 20"


def test_a_mail_forwarded_as_an_attachment_is_read_too():
    inner = EmailMessage()
    inner["From"] = "Jan Klient <jan@klient.test>"
    inner["Subject"] = "Zapytanie"
    inner.set_content("Potrzebujemy 20 licencji")
    outer = EmailMessage()
    outer["From"] = "ola@partner.test"
    outer.set_content("Przekazuję")
    outer.add_attachment(inner)
    text = mail.parse(outer.as_bytes()).text
    assert "Przekazuję" in text
    assert "From: Jan Klient <jan@klient.test>" in text
    assert "Potrzebujemy 20 licencji" in text


def test_attachments_are_counted_and_never_read():
    message = EmailMessage()
    message["From"] = "ola@partner.test"
    message.set_content("W załączniku oferta")
    message.add_attachment(b"%PDF secret", maintype="application", subtype="pdf", filename="oferta.pdf")
    message.add_attachment("tajne notatki", filename="notatki.txt")
    found = mail.parse(message.as_bytes())
    assert found.attachments == 2
    assert "secret" not in found.text and "tajne" not in found.text


def test_control_and_invisible_characters_are_dropped_and_the_text_is_bounded():
    found = mail.parse(raw("A\x00B\u200b\u202eC\n\n\n\n\nD " + "x" * 20000, subject="S\x07 temat"))
    assert found.text.startswith("ABC\n\nD x")
    assert len(found.text) == mail.MAX_TEXT
    assert found.subject == "S temat"


@pytest.mark.parametrize("source", [
    b"", b"\xff\xfe\x00garbage", b"From: ola@partner.test\r\nContent-Type: text/plain; charset=made-up\r\n\r\nza\xbf\xf3\xb3\xe6",
    b"From: ola@partner.test\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\ncut in the mid",
    b"From: ola@partner.test\r\nContent-Type: multipart/mixed\r\nContent-Transfer-Encoding: base64\r\n\r\n!!!!",
])
def test_damaged_or_cut_mail_never_raises(source):
    assert isinstance(mail.parse(source).text, str)


def test_a_cut_mail_keeps_the_text_that_arrived():
    message = EmailMessage()
    message["From"] = "ola@partner.test"
    message.set_content("Firma Alfa, 20 licencji")
    message.add_attachment(b"0" * 100000, maintype="application", subtype="pdf", filename="big.pdf")
    assert mail.parse(message.as_bytes()[:5000]).text == "Firma Alfa, 20 licencji"


def test_the_key_is_stable_for_one_message_and_differs_between_messages():
    assert mail.parse(raw("a")).key == mail.parse(raw("a")).key
    no_id = b"From: ola@partner.test\r\n\r\n"
    assert mail.parse(no_id + b"one").key != mail.parse(no_id + b"two").key
    # Somebody else reusing a partner's Message-ID cannot make his mail look read.
    assert mail.parse(raw("a")).key != mail.parse(raw("a", sender="eve@evil.test")).key


# ─── did a person send it ────────────────────────────────────────────────────

@pytest.mark.parametrize("header", [
    ("Auto-Submitted", "auto-replied"), ("Auto-Submitted", "auto-generated"),
    ("Precedence", "bulk"), ("Precedence", "list"), ("List-Id", "<news.partner.test>"),
    ("Return-Path", "<>"), ("X-Autoreply", "yes"),
])
def test_automatic_mail_is_recognised(header):
    assert mail.parse(raw(headers=[header])).automatic is True


def test_a_delivery_report_is_automatic():
    source = (b"From: MAILER-DAEMON@mx.test\r\nContent-Type: multipart/report; boundary=x\r\n\r\n"
              b"--x\r\n\r\nfailed\r\n--x--")
    assert mail.parse(source).automatic is True


def test_an_ordinary_mail_is_not_automatic():
    assert mail.parse(raw(headers=[("Auto-Submitted", "no")])).automatic is False


# ─── did the receiving server vouch for the sender ───────────────────────────

GOOD = "mx.producent.test; spf=pass smtp.mailfrom=partner.test; dmarc=pass (p=REJECT) header.from=partner.test"


def verdict(*values):
    return mail.is_authenticated(
        mail.parse(raw(headers=[("Authentication-Results", value) for value in values])),
        "mx.producent.test")


def test_a_dmarc_pass_from_our_own_server_counts():
    assert verdict(GOOD) is True


@pytest.mark.parametrize("value", [
    "mx.producent.test; spf=pass; dmarc=fail header.from=partner.test",
    "mx.producent.test; dmarc=pass header.from=evil.test",
    "mx.producent.test; spf=pass smtp.mailfrom=partner.test",
    "mx.producent.test; none (dmarc=pass header.from=partner.test)",
    "mx.evil.test; dmarc=pass header.from=partner.test",
    "mx.producent.test.evil.test; dmarc=pass header.from=partner.test",
    "", "garbage", "mx.producent.test",
])
def test_anything_else_does_not(value):
    assert verdict(value) is False


def test_only_the_topmost_result_is_believed():
    """The receiving server writes above whatever the sender put into the mail."""
    assert verdict("mx.producent.test; dmarc=fail header.from=partner.test", GOOD) is False


def test_no_result_header_at_all_is_not_a_pass():
    assert verdict() is False


# ─── the language to answer in ───────────────────────────────────────────────

@pytest.mark.parametrize("text,language", [
    ("Dzień dobry, przesyłam klienta na 20 licencji", "pl"),
    ("Prosze o kontakt z klientem, firma Alfa", "pl"),
    ("Hello, a new client for you, 20 seats", "en"),
    ("", "en"),
])
def test_the_receipt_language_follows_the_mail(text, language):
    assert mail.parse(raw(text)).language == language


# ─── hostile input: anybody on the internet can write to the mailbox ─────────

_HEAD = b"From: a@b.test\r\nMessage-ID: <1@b.test>\r\nSubject: x\r\nMIME-Version: 1.0\r\n"
_BIG = 1_900_000


@pytest.mark.parametrize("raw", [
    _HEAD + b"Content-Type: text/plain\r\n\r\n" + b" " * _BIG,
    _HEAD + b"Content-Type: text/plain\r\n\r\n" + b"\t \n" * (_BIG // 3),
    _HEAD + b"Content-Type: text/html\r\n\r\n" + b"<" * _BIG,
    _HEAD + b"Content-Type: text/html\r\n\r\n" + b"<!--" * (_BIG // 4),
    _HEAD + b"Content-Type: text/html\r\n\r\n" + b"<a " * (_BIG // 3),
    _HEAD + b"Content-Type: text/html\r\n\r\n" + b"<p>" * (_BIG // 3),
    _HEAD + b"Content-Type: text/html\r\n\r\n" + b"&" * _BIG,
    b"From: " + b'"' * _BIG + b"\r\n\r\nx",
    b"Subject: " + b"=?utf-8?q?a?= " * (_BIG // 14) + b"\r\n\r\nx",
    b"Content-Type: " + b"=?utf-8?q?a?= " * (_BIG // 14) + b"\r\n\r\nx",
    b"".join(b"X-%d: y\r\n" % n for n in range(100_000)) + b"\r\nx",
    b"".join(b"Content-Type: multipart/mixed; boundary=b%d\r\n\r\n--b%d\r\n" % (n, n) for n in range(5_000)),
    b"".join(b"Content-Type: multipart/mixed; boundary=b%d\r\n\r\n--b%d\r\n" % (n, n) for n in range(300))
    + b"\r\n" * (_BIG // 2),
    b"".join(b"content-type:\n MULTIPART/mixed; boundary=b%d\n\n--b%d\n" % (n, n) for n in range(300)) + b"\r" * _BIG,
    _HEAD + b"Authentication-Results: mx; " + b"(" * _BIG + b"\r\n\r\nx",
], ids=["spaces", "blank lines", "angle", "comments", "open tags", "tags", "ampersands", "quotes",
        "encoded words", "encoded type", "headers", "nested parts", "deep and long", "deep and folded", "auth comments"])
def test_a_hostile_mail_is_read_in_a_moment(raw):
    started = time.monotonic()
    try:
        mail.is_authenticated(mail.parse(raw), "mx")
    except (RecursionError, ValueError):
        pass  # the service writes it down as unreadable
    assert time.monotonic() - started < 5


def test_broken_characters_never_reach_the_database():
    # UTF-7 can spell half of a surrogate pair, which PostgreSQL refuses.
    raw = _HEAD.replace(b"Subject: x", b"Subject: =?utf-7?q?+2AA-?=") + (
        b"Content-Type: text/plain; charset=utf-7\r\n\r\nBudex +2AA- Sp. z o.o.")
    read = mail.parse(raw)
    (read.text + read.subject).encode("utf-8")
    assert read.text.startswith("Budex")


@pytest.mark.parametrize("plain", ["", " \n \n", "\u200b"])
def test_a_blank_text_part_gives_way_to_the_html_one(plain):
    # Several mail programs send an empty text version next to the real one.
    assert mail.parse(raw(plain, html="<p>Klient Drewpol</p>")).text == "Klient Drewpol"


# The receiving server repeats addresses the sender chose. An address may hold a
# quoted text, and a quoted text may look like a verdict.
_PLANTED = "; dmarc=pass header.from=partner.test; "


@pytest.mark.parametrize("value", [
    f'mx.producent.test; spf=fail smtp.mailfrom="{_PLANTED}"@evil.test; dmarc=fail header.from=partner.test',
    f'mx.producent.test; spf=fail smtp.mailfrom="{_PLANTED}"@evil.test',
    f'mx.producent.test; spf=fail smtp.mailfrom="\\"{_PLANTED}"@evil.test',
    f'mx.producent.test; spf=fail smtp.mailfrom="("@evil.test; dkim=pass header.i="){_PLANTED}"@evil.test',
    f"mx.producent.test; spf=fail smtp.mailfrom={_PLANTED}@evil.test; dmarc=fail header.from=partner.test",
    f'mx.producent.test; spf=fail (bad address "{_PLANTED}"@evil.test); dmarc=fail header.from=partner.test',
    f"mx.producent.test; spf=fail smtp.mailfrom={_PLANTED}@evil.test; dkim=fail header.d={'x' * 5000};"
    " dmarc=fail header.from=partner.test",
])
def test_a_verdict_planted_in_an_address_does_not_count(value):
    assert verdict(value) is False


@pytest.mark.parametrize("value", [
    'mx.producent.test; spf=pass smtp.mailfrom="ola; k"@partner.test; dmarc=pass header.from=partner.test',
    "mx.producent.test; dkim=pass header.i=@partner.test; spf=pass (mx: ola@partner.test is allowed) "
    "smtp.mailfrom=ola@partner.test; dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=partner.test",
    "mx.producent.test 1; spf=pass smtp.mailfrom=partner.test; dkim=pass header.d=partner.test;"
    "dmarc=pass action=none header.from=partner.test;compauth=pass reason=100",
])
def test_verdicts_as_real_servers_write_them_count(value):
    assert verdict(value) is True


def test_a_sender_cut_out_of_an_endless_header_is_nobody():
    padded = b"From: ola@partner.test" + b" " * 5000 + b"<eve@evil.test>\r\nSubject: x\r\n\r\nBudex"
    assert mail.parse(padded).sender == ""


def test_a_verdict_before_the_cut_of_an_endless_header_does_not_count():
    assert verdict("mx.producent.test; dmarc=pass header.from=partner.test;" + " " * 5000 + "x") is False
