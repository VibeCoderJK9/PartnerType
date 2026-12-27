"""A small IMAP server that speaks the real protocol over a real socket."""
import re
import socketserver
import ssl
import threading
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage

USER, PASSWORD = "leady@producent.test", "synthetic mailbox \"password\""


def partner_mail(sender, body, *, subject="Nowy klient", message_id=None, headers=()):
    message = EmailMessage()
    message["From"] = sender
    message["To"] = USER
    message["Subject"] = subject
    message["Message-ID"] = message_id or f"<{abs(hash((sender, body, subject)))}@partner.test>"
    for name, value in headers:
        message[name] = value
    message.set_content(body)
    return message.as_bytes(policy=message.policy.clone(linesep="\r\n"))


class FakeMailbox:
    """The mailbox state plus every command the client sent."""

    def __init__(self, tls_context=None):
        self.messages = {}          # uid -> raw bytes
        self.validity = 111
        self.next_uid = 1
        self.commands = []
        self.broken = False         # drop the connection instead of answering
        self.arrived = {}           # uid -> datetime
        box = self

        class Handler(socketserver.StreamRequestHandler):
            def setup(self):
                if tls_context:
                    self.request = tls_context.wrap_socket(self.request, server_side=True)
                super().setup()

            def handle(self):
                box._serve(self.rfile, self.wfile)

        class Server(socketserver.ThreadingTCPServer):
            daemon_threads = allow_reuse_address = True

            def handle_error(self, request, client_address):
                pass

        self.server = Server(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def add(self, raw, days_ago=0):
        uid = self.next_uid
        self.next_uid += 1
        self.messages[uid] = raw
        self.arrived[uid] = datetime.now(timezone.utc) - timedelta(days=days_ago)
        return uid

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def _serve(self, reader, writer):
        def say(text):
            writer.write(text.encode() + b"\r\n")

        say("* OK ready")
        while True:
            line = reader.readline().decode().rstrip("\r\n")
            if not line or self.broken:
                return
            self.commands.append(line)
            tag, _, rest = line.partition(" ")
            verb = rest.upper()
            if verb.startswith("CAPABILITY"):
                say("* CAPABILITY IMAP4rev1")
            elif verb.startswith("LOGIN"):
                quoted = PASSWORD.replace('"', '\\"')
                if rest != f'LOGIN {USER} "{quoted}"' and rest != f'LOGIN "{USER}" "{quoted}"':
                    say(f"{tag} NO [AUTHENTICATIONFAILED] wrong")
                    continue
            elif verb.startswith(("EXAMINE", "SELECT")):
                if "INBOX" not in verb:
                    say(f"{tag} NO no such mailbox")
                    continue
                say(f"* {len(self.messages)} EXISTS")
                say(f"* OK [UIDVALIDITY {self.validity}] ok")
                say(f"* OK [UIDNEXT {self.next_uid}] ok")
                say(f"{tag} OK [READ-ONLY] done")
                continue
            elif verb.startswith("UID SEARCH"):
                since = re.search(r"SINCE (\S+)", rest)
                first = re.search(r"UID (\d+):\*", rest)
                uids = sorted(self.messages)
                if since:
                    day = datetime.strptime(since[1].strip('"'), "%d-%b-%Y").replace(tzinfo=timezone.utc)
                    uids = [uid for uid in uids if self.arrived[uid] >= day]
                if first and uids:
                    # "n:*" always includes the last message, even below n (RFC 3501).
                    uids = [uid for uid in uids if uid >= int(first[1])] or [uids[-1]]
                say("* SEARCH " + " ".join(map(str, uids)))
            elif verb.startswith("UID FETCH"):
                uid = int(rest.split()[2])
                raw = self.messages.get(uid)
                if raw is not None:
                    limit = int(re.search(r"<0\.(\d+)>", rest)[1])
                    raw = raw[:limit]
                    writer.write(f"* 1 FETCH (UID {uid} BODY[]<0> {{{len(raw)}}}\r\n".encode() + raw + b")\r\n")
            elif verb.startswith("LOGOUT"):
                say("* BYE")
                say(f"{tag} OK bye")
                return
            say(f"{tag} OK done")


def self_signed(tmp_path):
    """A TLS server context nobody trusts."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    now = datetime.now(timezone.utc)
    certificate = (x509.CertificateBuilder().subject_name(name).issuer_name(name)
                   .public_key(key.public_key()).serial_number(1)
                   .not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=1))
                   .sign(key, hashes.SHA256()))
    path = tmp_path / "server.pem"
    path.write_bytes(
        key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                          serialization.NoEncryption())
        + certificate.public_bytes(serialization.Encoding.PEM))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(path)
    return context
