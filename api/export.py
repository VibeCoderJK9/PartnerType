"""
PartnerType — Export Module
CSV export for leads and commissions.
"""

import csv
import io
from datetime import date
from api.db import get_conn
from api.leads import filters_from_query, lead_conditions
from api.settings_api import currency
from api.i18n import N_, current_language, t, use_language

# What the "Status" column says for a lead with no sales stage yet: the
# producer's decision, in the words the app shows. The stage itself is written
# by its producer-given name, never its key ("won", "contact"; F11).
_REGISTRATION_WORDS = {"pending": N_("Pending"), "needs_info": N_("Needs information"),
                       "rejected": N_("Rejected")}


def _in_language(row, name):
    """The producer's own word, in English when the file is and he wrote one."""
    english = row[f"{name}_en"] if current_language() == "en" else ""
    return english or row[name]


def _status_word(row):
    if row["stage_name"]:
        return _in_language(row, "stage_name")
    word = _REGISTRATION_WORDS.get(row["registration_status"] or "")
    return t(word) if word else (row["status"] or "")


# A cell a spreadsheet would read as a formula. Partners type client names,
# companies and notes, and the producer opens this file in Excel: a partner
# could plant `=HYPERLINK("http://evil…")` or a DDE payload and have it run on
# the producer's machine. OWASP "CSV
# injection": such a text cell is prefixed with an apostrophe, which Excel and
# Sheets show as plain text. Numbers are written as numbers and never touched.
_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")


def _safe_cell(value):
    if isinstance(value, str) and value.startswith(_FORMULA_TRIGGERS):
        return "'" + value
    return value


class _SafeWriter:
    """csv.writer that neutralises formula-like text cells."""

    def __init__(self, buf):
        self._writer = csv.writer(buf)

    def writerow(self, row):
        self._writer.writerow([_safe_cell(value) for value in row])


def _leads_csv(user: dict, filters: dict = None) -> str:
    """The leads the list shows under the same filters, all pages of it."""
    where, params = lead_conditions(user, filters)
    conn = get_conn()
    try:
        rows = conn.execute(f"""
            SELECT l.id, l.client_name, l.client_email, l.client_phone,
                   l.company, l.nip, l.website, l.quantity,
                   l.product, COALESCE(p.name_en, '') AS product_en,
                   l.value, l.commission, l.status, l.registration_status,
                   s.name AS stage_name, s.name_en AS stage_name_en,
                   l.sector, l.notes, l.created_at,
                   u.name as partner_name, u.company as partner_company
            FROM leads l
            JOIN users u ON u.id = l.partner_id
            LEFT JOIN lead_stages s ON s.key = l.status
            LEFT JOIN products p ON p.id = l.product_id
            {where} ORDER BY l.created_at DESC, l.id DESC""", params).fetchall()
    finally:
        conn.close()

    buf = io.StringIO()
    w = _SafeWriter(buf)
    money = currency()
    w.writerow([t(h, currency=money) for h in (
        N_("ID"), N_("Client"), N_("Client e-mail"), N_("Phone"), N_("Client company"),
        N_("NIP"), N_("Website"), N_("Product"), N_("Quantity"),
        N_("Value ({currency})"), N_("Commission ({currency})"), N_("Status"), N_("Sector"),
        N_("Notes"), N_("Partner"), N_("Partner company"), N_("Submission date"))])
    for r in rows:
        w.writerow([
            r["id"], r["client_name"], r["client_email"], r["client_phone"] or "",
            r["company"], r["nip"] or "", r["website"] or "",
            _in_language(r, "product") or "", r["quantity"] or "", r["value"], r["commission"] or "",
            _status_word(r), r["sector"] or "", r["notes"] or "",
            r["partner_name"], r["partner_company"], r["created_at"][:10]
        ])
    return buf.getvalue()


def _commissions_csv(user: dict) -> str:
    conn = get_conn()
    try:
        sql = """
            SELECT l.id, l.client_name, l.company, l.value, l.commission,
                   ROUND((l.commission * 100.0 / NULLIF(l.value, 0))::numeric, 2)::double precision as rate_pct,
                   l.status, l.registration_status, s.name AS stage_name,
                   s.name_en AS stage_name_en, l.created_at,
                   u.name as partner_name, u.company as partner_company,
                   t.name as tier_name, t.name_en AS tier_name_en
            FROM leads l
            JOIN users u ON u.id = l.partner_id
            LEFT JOIN lead_stages s ON s.key = l.status
            LEFT JOIN commission_tiers t ON t.id = u.tier_id
            WHERE l.commission IS NOT NULL
        """
        params = []
        if user["role"] == "partner":
            sql += " AND l.partner_id = ?"
            params.append(user["id"])
        sql += " ORDER BY l.created_at DESC"
        rows = conn.execute(sql, params).fetchall()
    finally:
        conn.close()

    buf = io.StringIO()
    w = _SafeWriter(buf)
    money = currency()
    w.writerow([t(h, currency=money) for h in (
        N_("Lead ID"), N_("Client"), N_("Company"), N_("Value ({currency})"), N_("Commission ({currency})"),
        N_("Rate %"), N_("Status"), N_("Partner"), N_("Partner company"),
        N_("Partner tier"), N_("Date"))])
    for r in rows:
        w.writerow([
            r["id"], r["client_name"], r["company"],
            r["value"], r["commission"], r["rate_pct"] or "",
            _status_word(r), r["partner_name"], r["partner_company"],
            # The commission tier the producer configured, not the legacy
            # users.level word (bronze/silver/gold/platinum).
            _in_language(r, "tier_name") or t("No tier"), r["created_at"][:10]
        ])
    return buf.getvalue()


# ─── HTTP HANDLERS ─────────────────────────────────────────────────────────────

def _send(handler, name, csv_data):
    handler.send_response(200)
    handler.send_header("Content-Type", "text/csv; charset=utf-8")
    handler.send_header("Content-Disposition", f'attachment; filename="{name}_{date.today()}.csv"')
    handler.end_headers()
    handler.wfile.write(("\ufeff" + csv_data).encode("utf-8"))   # BOM for Excel
    return None, None   # already sent


def _file_language(qs):
    """The panel names its language in the link; a plain download carries the browser's."""
    return use_language(qs.get("lang", [current_language()])[0])


def handle_export_leads(handler, user: dict, qs: dict):
    with _file_language(qs):
        try:
            csv_data = _leads_csv(user, filters_from_query(qs))
        except ValueError as e:
            return 400, {"error": str(e)}
        return _send(handler, t("leads"), csv_data)


def handle_export_commissions(handler, user: dict, qs: dict):
    with _file_language(qs):
        return _send(handler, t("commissions"), _commissions_csv(user))
