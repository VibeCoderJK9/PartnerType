"""Answering a person who asks what you hold about them, or to be forgotten.

Two different people can ask. A partner has an account here. A lead's client
never did -- their name and telephone number are in the system because somebody
else typed them in, which is exactly the case the law cares most about.

Erasure is not a single DELETE. A lead that produced a commission is also an
accounting record, and a producer who deletes it stops being able to explain
what he paid his partner. So money keeps its rows and the person loses their
identity inside them.
"""
import re
from datetime import datetime

from api import audit
from api.db import get_conn
from api.postgres import system_context
from api.validation import parse_email
from api.i18n import N_, t

# Wiped when a lead is anonymised. Everything else on the row is either a
# business fact (value, commission, stage) or a reference somebody else owns.
LEAD_PERSONAL_COLUMNS = (
    "client_name", "client_email", "client_phone", "notes", "nip", "website",
)
_ANONYMISED = N_("[erased on request]")

# Shown in every export, in both languages, whoever reads it: the text says
# what the export withholds, why, and where to turn. Neither text names a
# review reason.
NOTICE_EN = (
    "Withheld from this export: the review signals that the fraud checks of "
    "PartnerType attach to affiliate orders (the reasons an order waits for "
    "review). Article 15(4) GDPR protects the rights and freedoms of others, "
    "and showing which checks fired would weaken fraud detection for every "
    "participant. You can address your request to the controller first: the "
    "company that runs this PartnerType installation. You can also lodge a "
    "complaint with the supervisory authority in your country (in Poland: the "
    "President of the Personal Data Protection Office, Prezes UODO) and seek "
    "a judicial remedy. On request, the controller shows the withheld signals "
    "to that authority or court, which weighs the interests involved."
)
NOTICE_PL = (
    "Wyłączone z tego eksportu: sygnały kontroli, które mechanizmy PartnerType "
    "przeciwdziałające nadużyciom dopisują do zamówień afiliacyjnych (powody, "
    "dla których zamówienie czeka na sprawdzenie). Art. 15 ust. 4 RODO chroni "
    "prawa i wolności innych osób, a pokazanie, które kontrole zadziałały, "
    "osłabiłoby wykrywanie nadużyć dla wszystkich uczestników programu. Z "
    "wnioskiem możesz zwrócić się najpierw do administratora danych, czyli "
    "firmy, która prowadzi tę instalację PartnerType. Możesz też wnieść skargę "
    "do organu nadzorczego w swoim kraju (w Polsce: Prezes Urzędu Ochrony "
    "Danych Osobowych, Prezes UODO) i skorzystać z prawa do skutecznego środka "
    "ochrony prawnej przed sądem. Na żądanie tego organu albo sądu "
    "administrator danych pokazuje mu wyłączone sygnały, aby mógł wyważyć "
    "interesy stron."
)


def _blank_email_like(value):
    """Shop-supplied identifiers may hold a buyer's e-mail address, so the
    export leaves such a value empty and keeps the numeric row id."""
    if isinstance(value, str) and "@" in value:
        return None
    return value


# An e-mail address inside free text. The domain ends in a label of letters
# that no further letter, digit or ".label" continues, so in an order id such
# as "anna@example.com-17" the address is "anna@example.com".
_EMAIL_IN_TEXT = re.compile(
    r"(?<![\w.%+\-])[\w.%+\-]+@"
    r"(?:[^\W_](?:[\w\-]*[^\W_])?\.)+[^\W\d_]{2,}"
    r"(?!\w|\.\w)")
_EMAIL_PLACEHOLDER = "[e-mail]"


def _mask_other_emails(text, subject):
    """Replace every e-mail address in the text, except the subject's own,
    with a placeholder: notifications and order entries repeat the shop's
    order id, which may hold a buyer's address."""
    if not isinstance(text, str) or "@" not in text:
        return text
    return _EMAIL_IN_TEXT.sub(
        lambda found: found.group(0) if found.group(0).lower() == subject
        else _EMAIL_PLACEHOLDER, text)


# The order entries write "order id | commission", the commission always with
# two decimals; an approval of an order that waited for review appends
# " | code,code". Whatever follows the last " | <amount>" is reason codes,
# whatever their names, today's or retired ones.
_REASON_STRIPPED_ACTIONS = ("affiliate.approve", "affiliate.reverse")
_ORDER_AND_COMMISSION = re.compile(r"\A(.* \| -?\d+\.\d{2})(?: \| .*)?\Z", re.DOTALL)


def _without_reason_codes(entries):
    """Remove the review reasons a staff approval wrote after the commission.

    The audit table is append-only, so the codes are cut when the export is
    read. The cut keeps the text up to the last " | <amount>", which is the
    commission: the reasons that follow it never hold one. It depends on the
    structure of the detail alone, so a code renamed or retired later is cut
    as well, and the text is never split on " | ", because an order id may
    contain it.
    """
    for entry in entries:
        if entry["action"] in _REASON_STRIPPED_ACTIONS and isinstance(entry["detail"], str):
            entry["detail"] = _ORDER_AND_COMMISSION.sub(r"\1", entry["detail"])
    return entries


def anonymise_settled_leads(conn, lead_ids, client_name=None):
    """Strip the client out of leads that must keep their amounts.

    Shared by erasure on request and by the retention period, so both remove
    the same things: the lead's personal columns, the snapshots of them in the
    history payloads, the comments written about the lead (free text, often
    the richest personal data of all) and the answers to the producer's own
    lead questions. Runs on the caller's connection and does not commit.
    """
    if client_name is None:
        client_name = t(_ANONYMISED)
    removed = {"leads_anonymised": 0, "history_scrubbed": 0,
               "comments_deleted": 0, "field_values_deleted": 0}
    if not lead_ids:
        return removed
    placeholders = ",".join("?" for _ in lead_ids)
    columns = ", ".join(f"{name} = ?" for name in LEAD_PERSONAL_COLUMNS)
    removed["leads_anonymised"] = conn.execute(
        f"UPDATE leads SET {columns} WHERE id IN ({placeholders})",
        [client_name if name == "client_name" else "" for name in LEAD_PERSONAL_COLUMNS]
        + list(lead_ids)).rowcount
    removed["history_scrubbed"] = conn.execute(
        f"""UPDATE lead_workflow_events SET payload_json = '{{}}'
             WHERE lead_id IN ({placeholders})""", list(lead_ids)).rowcount
    removed["comments_deleted"] = conn.execute(
        f"DELETE FROM lead_comments WHERE lead_id IN ({placeholders})",
        list(lead_ids)).rowcount
    removed["field_values_deleted"] = conn.execute(
        f"DELETE FROM lead_field_values WHERE lead_id IN ({placeholders})",
        list(lead_ids)).rowcount
    return removed


# Drafts read from e-mails (api/lead_inbox): the partner's own, and those that
# name the person. No staff role reads a draft, so both uses run as the system.
_DRAFTS_OF_PERSON = "(partner_id = ? OR strpos(lower(subject || ' ' || body || ' ' || fields_json), ?) > 0)"


def _find(conn, email):
    """Every place this address appears, as an account and as a lead's client.

    `email` is already lower-case. Leads keep the client's address exactly as
    it was typed, so the comparison lower-cases the stored value as well:
    "Jan.Kowalski@Firma.pl" is the same person as "jan.kowalski@firma.pl".
    """
    account = conn.execute(
        "SELECT id, email, name, role, company, phone, bio, created_at "
        "FROM users WHERE email = ?", (email,)
    ).fetchone()
    leads = conn.execute(
        """SELECT id, client_name, client_email, client_phone, company, nip,
                  website, notes, value, commission, status, registration_status,
                  created_at, partner_id
             FROM leads WHERE lower(client_email) = ? ORDER BY created_at""",
        (email,),
    ).fetchall()
    return account, leads


def export_person(email: str, actor=None):
    """Everything held about one address, in one document.

    Deliberately generous: an export that omits a table is worse than useless,
    because the person cannot tell it is incomplete.
    """
    email = parse_email(email, N_("E-mail")).lower()
    with get_conn() as conn:
        account, leads = _find(conn, email)
        document = {
            "generated_at": datetime.utcnow().isoformat(),
            "subject": email,
            "notice": {"pl": NOTICE_PL, "en": NOTICE_EN},
            "account": dict(account) if account else None,
            "leads": [dict(row) for row in leads],
            "lead_comments": [],
            "lead_history": [],
            "lead_answers": [],
            "registration_answers": [],
            "notifications": [],
            "audit_entries": [],
            "login_attempts": [],
            "affiliate_links": [],
            "affiliate_coupons": [],
            "affiliate_clicks": [],
            "affiliate_subscriptions": [],
            "affiliate_orders": [],
            "lead_drafts": [],
        }
        with system_context("gdpr export lead drafts"):
            document["lead_drafts"] = [dict(r) for r in conn.execute(
                f"""SELECT id, subject, body, fields_json, attachments, status,
                           CAST(received_at AS TEXT) AS received_at
                      FROM lead_drafts WHERE {_DRAFTS_OF_PERSON} ORDER BY id""",
                (account["id"] if account else None, email)).fetchall()]
        lead_ids = [row["id"] for row in leads]
        if lead_ids:
            placeholders = ",".join("?" for _ in lead_ids)
            document["lead_comments"] = [dict(r) for r in conn.execute(
                f"SELECT id, lead_id, user_id, body, created_at FROM lead_comments "
                f"WHERE lead_id IN ({placeholders}) ORDER BY id", lead_ids).fetchall()]
            document["lead_history"] = [dict(r) for r in conn.execute(
                f"SELECT id, lead_id, event_type, payload_json, created_at "
                f"FROM lead_workflow_events WHERE lead_id IN ({placeholders}) ORDER BY id",
                lead_ids).fetchall()]
            document["lead_answers"] = [dict(r) for r in conn.execute(
                f"""SELECT v.lead_id, f.label, v.value FROM lead_field_values v
                     JOIN lead_fields f ON f.id = v.field_id
                    WHERE v.lead_id IN ({placeholders}) ORDER BY v.lead_id, f.sort_order, f.id""",
                lead_ids).fetchall()]
        if account:
            document["registration_answers"] = [dict(r) for r in conn.execute(
                """SELECT f.label, v.value FROM registration_field_values v
                   JOIN registration_fields f ON f.id = v.field_id
                   WHERE v.user_id = ?""", (account["id"],)).fetchall()]
            notifications = [dict(r) for r in conn.execute(
                "SELECT id, title, body, created_at FROM notifications WHERE user_id = ?",
                (account["id"],)).fetchall()]
            for row in notifications:
                row["title"] = _mask_other_emails(row["title"], email)
                row["body"] = _mask_other_emails(row["body"], email)
            document["notifications"] = notifications
            document["affiliate_links"] = [dict(r) for r in conn.execute(
                "SELECT id, code, name, landing_path, created_at, revoked_at FROM affiliate_links "
                "WHERE partner_id = ? ORDER BY id", (account["id"],)).fetchall()]
            document["affiliate_coupons"] = [dict(r) for r in conn.execute(
                "SELECT id, code, stripe_promotion_code_id, created_at, revoked_at "
                "FROM affiliate_coupons WHERE partner_id = ? ORDER BY id",
                (account["id"],)).fetchall()]
            document["affiliate_clicks"] = [dict(r) for r in conn.execute(
                "SELECT click_id, link_id, created_at FROM affiliate_clicks "
                "WHERE partner_id = ? ORDER BY id", (account["id"],)).fetchall()]
            from api.affiliate import owned_link_join
            subscriptions = [dict(r) for r in conn.execute(
                f"""SELECT s.id, s.source, s.subscription_id, al.id AS link_id,
                           s.started_at, s.created_at, s.attribution, s.coupon_id
                      FROM affiliate_subscriptions s {owned_link_join("s")}
                     WHERE s.partner_id = ? ORDER BY s.id""",
                (account["id"],)).fetchall()]
            for row in subscriptions:
                row["subscription_id"] = _blank_email_like(row["subscription_id"])
            document["affiliate_subscriptions"] = subscriptions
            orders = [dict(r) for r in conn.execute(
                f"""SELECT c.id, c.order_id, c.status, c.amount, c.refunded_amount,
                           c.currency, c.occurred_at, c.lead_id, c.is_renewal,
                           c.attribution, c.coupon_id, c.coupon_ref,
                           al.id AS link_id, al.name AS link_name,
                           c.external_subscription_id
                      FROM affiliate_conversions c {owned_link_join("c")}
                     WHERE c.partner_id = ? ORDER BY c.id""",
                (account["id"],)).fetchall()]
            for row in orders:
                for key in ("order_id", "coupon_ref", "external_subscription_id"):
                    row[key] = _blank_email_like(row[key])
            document["affiliate_orders"] = orders
        # Entries written by the account, and entries that name the address
        # (refused sign-ins, deletions, earlier data requests), whoever wrote
        # them. strpos rather than LIKE: an address may contain "_". The
        # entries of the review signals describe an order, never the person,
        # and stay with staff. Affiliate entries describe an order, whoever it
        # belongs to, and a shop may put an address into the order id, so they
        # are never matched on their text: only the entries of the person's
        # own orders come in, joined on who owns the order. A shop order
        # becomes a lead named after its order id, so the lead entries of
        # another partner's shop order stay out on the same grounds.
        partner_id = account["id"] if account else None
        document["audit_entries"] = _without_reason_codes([dict(r) for r in conn.execute(
            """SELECT a.id, a.action, a.entity, a.entity_id, a.detail, a.created_at
                 FROM audit_log a
                WHERE a.action <> 'affiliate.flag'
                  AND (a.user_id = ?
                       OR (a.action NOT LIKE 'affiliate.%'
                           AND (lower(a.entity_id) = ? OR strpos(lower(a.detail), ?) > 0)
                           AND NOT (a.entity = 'lead'
                                    AND EXISTS (SELECT 1 FROM leads l
                                                 WHERE l.id = a.entity_id
                                                   AND l.source = 'affiliate'
                                                   AND l.partner_id IS DISTINCT FROM ?)))
                       OR (a.action IN ('affiliate.approve', 'affiliate.reverse')
                           AND a.entity = 'lead'
                           AND EXISTS (SELECT 1 FROM leads l
                                        WHERE l.id = a.entity_id AND l.partner_id = ?))
                       OR (a.action = 'affiliate.assign'
                           AND a.entity = 'affiliate_conversion'
                           AND EXISTS (SELECT 1 FROM affiliate_conversions c
                                        WHERE CAST(c.id AS TEXT) = a.entity_id
                                          AND c.partner_id = ?)))
                ORDER BY a.id""",
            (partner_id, email, email, partner_id, partner_id, partner_id)).fetchall()])
        for entry in document["audit_entries"]:
            if entry["action"].startswith("affiliate."):
                entry["detail"] = _mask_other_emails(entry["detail"], email)
        document["login_attempts"] = [dict(r) for r in conn.execute(
            "SELECT ip, succeeded, created_at FROM login_attempts WHERE email = ? ORDER BY id",
            (email,)).fetchall()]
    audit.log(actor, "data.person_exported", "person", email)
    return document


def erasure_preview(email: str):
    """What erasing this address would remove and what it would keep.

    The second half matters more: a producer has to be able to tell the person
    truthfully that some rows survive, and why.
    """
    email = parse_email(email, N_("E-mail")).lower()
    with get_conn() as conn:
        account, leads = _find(conn, email)
        settled = [row["id"] for row in leads if row["commission"] is not None]
        erasable = [row["id"] for row in leads if row["commission"] is None]
        with system_context("gdpr preview lead drafts"):
            drafts = conn.execute(f"SELECT COUNT(*) AS n FROM lead_drafts WHERE {_DRAFTS_OF_PERSON}",
                                  (account["id"] if account else None, email)).fetchone()["n"]
    return {
        "subject": email,
        "account_found": bool(account),
        "account_role": account["role"] if account else None,
        "leads_to_delete": erasable,
        "leads_to_anonymise": settled,
        "drafts_to_delete": drafts,
        "keeps": t(
            "The amounts and commissions of settled leads stay: without them nobody "
            "could explain what was paid to whom. The person's data in those rows is erased."
        ),
    }


def erased_email(user_id):
    """The placeholder address an erased account keeps; other code reads it
    to tell an erased account from one that was only deactivated."""
    return f"erased-{user_id}@invalid.local"


def erase_person(email: str, actor=None, confirm: bool = False):
    """Remove the person from every record that can afford to lose them."""
    if not confirm:
        raise ValueError(t("An explicit confirmation of the data erasure is required."))
    email = parse_email(email, N_("E-mail")).lower()
    removed = {"leads_deleted": 0, "leads_anonymised": 0, "comments_deleted": 0,
               "history_scrubbed": 0, "drafts_deleted": 0, "account_anonymised": False}

    from api.authz import can_manage_users
    from api.gateway import keys as gateway_keys
    from api.users import ensure_another_admin_remains

    with get_conn() as conn:
        conn.begin()
        account, leads = _find(conn, email)
        if account:
            # Erasing your own account, or the last administrator, would leave
            # nobody able to manage users or answer the next request.
            if actor and actor.get("id") == account["id"]:
                raise ValueError(t("You cannot erase the data of your own account."))
            if can_manage_users(account):
                ensure_another_admin_remains(conn, account["id"])
        settled = [row["id"] for row in leads if row["commission"] is not None]
        erasable = [row["id"] for row in leads if row["commission"] is None]
        with system_context("gdpr erasure lead drafts"):
            removed["drafts_deleted"] = conn.execute(
                f"DELETE FROM lead_drafts WHERE {_DRAFTS_OF_PERSON}",
                (account["id"] if account else None, email)).rowcount

        if erasable:
            placeholders = ",".join("?" for _ in erasable)
            removed["comments_deleted"] = conn.execute(
                f"DELETE FROM lead_comments WHERE lead_id IN ({placeholders})",
                erasable).rowcount
            conn.execute(
                f"DELETE FROM lead_workflow_events WHERE lead_id IN ({placeholders})",
                erasable)
            conn.execute(
                f"DELETE FROM lead_field_values WHERE lead_id IN ({placeholders})",
                erasable)
            conn.execute(
                f"DELETE FROM lead_workflow_operations WHERE lead_id IN ({placeholders})",
                erasable)
            removed["leads_deleted"] = conn.execute(
                f"DELETE FROM leads WHERE id IN ({placeholders})", erasable).rowcount

        if settled:
            # The history carries snapshots of the same fields in its payload
            # and the comments carry free text about the client, so clearing
            # only the lead row would leave the data one table away.
            anonymised = anonymise_settled_leads(conn, settled)
            removed["leads_anonymised"] = anonymised["leads_anonymised"]
            removed["history_scrubbed"] = anonymised["history_scrubbed"]
            removed["comments_deleted"] += anonymised["comments_deleted"]

        if account:
            # The account row itself is kept only where it has to be: deleting
            # a partner with settled commissions would orphan those payouts.
            conn.execute(
                """UPDATE users SET name = ?, email = ?, phone = '', bio = '',
                       company = '', active = 0, account_status = 'rejected'
                   WHERE id = ?""",
                (t(_ANONYMISED), erased_email(account["id"]), account["id"]),
            )
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (account["id"],))
            with system_context("gdpr erasure agent conversations"):
                conn.execute("DELETE FROM agent_conversations WHERE user_id = ?", (account["id"],))
            conn.execute("DELETE FROM notifications WHERE user_id = ?", (account["id"],))
            conn.execute("DELETE FROM registration_field_values WHERE user_id = ?",
                         (account["id"],))
            conn.execute("DELETE FROM user_mfa WHERE user_id = ?", (account["id"],))
            conn.execute("DELETE FROM user_mfa_backup_codes WHERE user_id = ?", (account["id"],))
            conn.execute("DELETE FROM login_attempts WHERE email = ?", (email,))
            # API keys and OAuth connections check only that the account is
            # active; revoking them as well means a later reactivation by
            # mistake cannot bring them back.
            gateway_keys.revoke_all_for_user(conn, account["id"], "gdpr_erasure")
            conn.execute("DELETE FROM password_resets WHERE user_id = ?", (account["id"],))
            # An open invitation would let its holder set a password on the
            # anonymised account and sign in again.
            conn.execute("DELETE FROM partner_invitations WHERE user_id = ?", (account["id"],))
            # His referral links and discount codes stop (the rows stay, so a
            # code's text stays reserved); link names and landing paths are text
            # the partner typed, so they go with his account. Setting revoked_at
            # and clearing name in one UPDATE avoids hitting the live-default
            # unique index. His clicks go and his subscriptions are detached;
            # the orders stay, like settled leads, because they are the record
            # of commission.
            conn.execute(
                "UPDATE affiliate_links "
                "SET revoked_at = COALESCE(revoked_at, now()), name = NULL, landing_path = NULL "
                "WHERE partner_id = ?", (account["id"],))
            conn.execute("UPDATE affiliate_coupons SET revoked_at = now() "
                         "WHERE partner_id = ? AND revoked_at IS NULL", (account["id"],))
            conn.execute("DELETE FROM affiliate_clicks WHERE partner_id = ?", (account["id"],))
            conn.execute(
                "UPDATE affiliate_subscriptions "
                "SET partner_id = NULL, link_id = NULL, click_id = NULL, coupon_id = NULL "
                "WHERE partner_id = ?", (account["id"],))
            removed["account_anonymised"] = True
        conn.commit()

    # The audit entry names the address on purpose: proving a request was
    # carried out is itself an obligation, and it cannot be proved anonymously.
    audit.log(actor, "data.person_erased", "person", email,
              ", ".join(f"{key}: {value}" for key, value in removed.items()))
    return removed


# ─── HTTP HANDLERS ────────────────────────────────────────────────────────────

def _refuse_unless_owner(user):
    from api.authz import can_handle_data_requests
    return None if can_handle_data_requests(user) else (403, {"error": t("Access denied.")})


def handle_export(handler, user, body):
    refusal = _refuse_unless_owner(user)
    if refusal:
        return refusal
    if not isinstance(body, dict):
        return 400, {"error": t("Invalid request.")}
    try:
        return 200, export_person(body.get("email"), user)
    except ValueError as exc:
        return 400, {"error": str(exc)}


def handle_erasure_preview(handler, user, body):
    refusal = _refuse_unless_owner(user)
    if refusal:
        return refusal
    if not isinstance(body, dict):
        return 400, {"error": t("Invalid request.")}
    try:
        return 200, erasure_preview(body.get("email"))
    except ValueError as exc:
        return 400, {"error": str(exc)}


def handle_erase(handler, user, body):
    refusal = _refuse_unless_owner(user)
    if refusal:
        return refusal
    if not isinstance(body, dict):
        return 400, {"error": t("Invalid request.")}
    try:
        return 200, erase_person(body.get("email"), user, confirm=bool(body.get("confirm")))
    except ValueError as exc:
        return 400, {"error": str(exc)}
