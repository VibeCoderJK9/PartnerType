"""The mailbox client against a server speaking the real protocol."""
import pytest

from api.lead_inbox import imap
from api.tests.integration.lead_inbox_helpers import PASSWORD, USER, FakeMailbox, self_signed


@pytest.fixture
def box(monkeypatch):
    server = FakeMailbox()
    for name, value in {"HOST": "127.0.0.1", "PORT": str(server.port), "USER": USER,
                        "PASSWORD": PASSWORD, "TLS": "off"}.items():
        monkeypatch.setenv(f"PARTNERTYPE_INBOX_{name}", value)
    yield server
    server.close()


# ─── configuration ───────────────────────────────────────────────────────────

def test_without_a_host_there_is_no_mailbox(monkeypatch):
    monkeypatch.delenv("PARTNERTYPE_INBOX_HOST", raising=False)
    assert imap.settings() is None


def test_the_address_defaults_to_the_user_and_tls_is_the_default(monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_INBOX_HOST", "imap.producent.test")
    monkeypatch.setenv("PARTNERTYPE_INBOX_USER", USER)
    config = imap.settings()
    assert (config.address, config.port, config.tls, config.folder) == (USER, 993, True, "INBOX")


def test_the_password_is_read_from_a_file_and_never_printed(monkeypatch, tmp_path):
    (tmp_path / "p").write_text("from-file\n")
    monkeypatch.setenv("PARTNERTYPE_INBOX_HOST", "imap.producent.test")
    monkeypatch.setenv("PARTNERTYPE_INBOX_USER", USER)
    monkeypatch.setenv("PARTNERTYPE_INBOX_PASSWORD_FILE", str(tmp_path / "p"))
    config = imap.settings()
    assert config.password == "from-file"
    assert "from-file" not in repr(config)


@pytest.mark.parametrize("name,value", [
    ("PORT", "0"), ("PORT", "x"), ("USER", "login-without-address"), ("ADDRESS", "nonsense"),
    ("FOLDER", 'IN"BOX'), ("FOLDER", "a\r\nb"), ("TLS", "maybe"), ("POLL_SECONDS", "1"),
])
def test_a_wrong_setting_is_a_configuration_error(monkeypatch, name, value):
    monkeypatch.setenv("PARTNERTYPE_INBOX_HOST", "imap.producent.test")
    monkeypatch.setenv("PARTNERTYPE_INBOX_USER", USER)
    monkeypatch.setenv(f"PARTNERTYPE_INBOX_{name}", value)
    with pytest.raises(imap.MailboxError) as caught:
        imap.settings()
    assert caught.value.code == "configuration"


def test_production_refuses_a_connection_without_tls(monkeypatch, box):
    monkeypatch.setenv("PARTNERTYPE_ENV", "production")
    with pytest.raises(imap.MailboxError) as caught:
        imap.settings()
    assert caught.value.code == "configuration"


# ─── reading ─────────────────────────────────────────────────────────────────

def test_new_messages_are_listed_in_order_after_the_last_one(box):
    for number in range(4):
        box.add(b"m%d" % number)
    with imap.open_mailbox(imap.settings()) as mailbox:
        assert (mailbox.validity, mailbox.next_uid) == (111, 5)
        assert mailbox.uids_after(2) == [3, 4]
        assert mailbox.fetch(3) == b"m2"


def test_the_last_message_is_not_listed_again(box):
    box.add(b"only")
    with imap.open_mailbox(imap.settings()) as mailbox:
        assert mailbox.uids_after(1) == []


def test_the_mailbox_is_only_ever_read(box):
    box.add(b"hello")
    with imap.open_mailbox(imap.settings()) as mailbox:
        mailbox.fetch(mailbox.uids_after(0)[0])
    sent = " ".join(box.commands).upper()
    assert "EXAMINE" in sent and "BODY.PEEK" in sent and "LOGOUT" in sent
    assert not any(verb in sent for verb in ("SELECT", "STORE", "EXPUNGE", "DELETE", "MOVE", "COPY"))


def test_a_huge_message_is_cut_rather_than_loaded_whole(box, monkeypatch):
    monkeypatch.setattr(imap, "MAX_MESSAGE_BYTES", 1000)
    box.add(b"x" * 5000)
    with imap.open_mailbox(imap.settings()) as mailbox:
        assert mailbox.fetch(1) == b"x" * 1000


def test_a_message_deleted_meanwhile_is_nothing(box):
    with imap.open_mailbox(imap.settings()) as mailbox:
        assert mailbox.fetch(9) is None


def test_messages_since_a_day(box):
    box.add(b"old", days_ago=10)
    box.add(b"new")
    from datetime import datetime, timedelta, timezone
    with imap.open_mailbox(imap.settings()) as mailbox:
        assert mailbox.uids_since(datetime.now(timezone.utc) - timedelta(days=2)) == [2]


# ─── failures, each with its own code ────────────────────────────────────────

def _code():
    with pytest.raises(imap.MailboxError) as caught:
        with imap.open_mailbox(imap.settings()) as mailbox:
            mailbox.uids_after(0)
    return caught.value.code


def test_a_wrong_password(box, monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_INBOX_PASSWORD", "wrong")
    assert _code() == "sign_in"


def test_an_unknown_folder(box, monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_INBOX_FOLDER", "Leads")
    assert _code() == "folder"


def test_nobody_listening(box, monkeypatch):
    monkeypatch.setenv("PARTNERTYPE_INBOX_PORT", "1")
    assert _code() == "unreachable"


def test_a_connection_dropped_halfway(box):
    with pytest.raises(imap.MailboxError) as caught:
        with imap.open_mailbox(imap.settings()) as mailbox:
            box.broken = True
            mailbox.uids_after(0)
    assert caught.value.code == "unreachable"


def test_a_certificate_nobody_trusts(monkeypatch, tmp_path):
    server = FakeMailbox(self_signed(tmp_path))
    try:
        for name, value in {"HOST": "127.0.0.1", "PORT": str(server.port), "USER": USER,
                            "PASSWORD": PASSWORD}.items():
            monkeypatch.setenv(f"PARTNERTYPE_INBOX_{name}", value)
        assert _code() == "certificate"
        assert server.commands == []  # the password never left
    finally:
        server.close()
