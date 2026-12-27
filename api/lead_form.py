"""Where the optional fields of the lead form stand.

Company, tax number, contact person, e-mail, product and value open every
submission. For the other five the producer decides: required, shown at the
start, kept under the form's details, or hidden and not collected at all.
"""
from api.i18n import N_, t

PLACES = ("required", "start", "details", "hidden")
FIELDS = {
    "client_phone": N_("Client phone"),
    "website": N_("Website"),
    "quantity": N_("Quantity"),
    "sector": N_("Sector"),
    "notes": N_("Notes"),
}
_ALWAYS_REQUIRED = {"nip": N_("NIP"), "product_id": N_("Product")}
SETTINGS = {f"lead_form_{field}": "details" for field in FIELDS}


def places(conn):
    """The place of every optional field, read on the caller's connection."""
    stored = {row["key"]: row["value"] for row in conn.execute(
        "SELECT key, value FROM settings WHERE key LIKE 'lead_form_%'").fetchall()}
    return {field: stored.get(f"lead_form_{field}", "details") for field in FIELDS}


def version(conn):
    """One letter per field, so that a form drawn before a change is recognised."""
    return "".join(place[0] for place in places(conn).values())


def optional(conn):
    """The fields a lead may be submitted without."""
    return {field for field, place in places(conn).items() if place != "required"}


def _empty(field, value):
    if field in ("product_id", "quantity"):
        return value is None or value == ""
    return not isinstance(value, str) or not value.strip()


def checked(values, conn):
    """The submitted values as this producer's form collects them, or a ValueError."""
    stands = places(conn)
    for field, label in {**_ALWAYS_REQUIRED, **FIELDS}.items():
        if stands.get(field, "required") == "required" and _empty(field, values.get(field)):
            raise ValueError(t("Field '{field}' is required.", field=t(label)))
    kept = {field: value for field, value in values.items() if stands.get(field) != "hidden"}
    if _empty("quantity", kept.get("quantity")):
        kept["quantity"] = 1
    elif str(kept["quantity"]).strip() in ("0", "0.0"):
        raise ValueError(t("Field 'Quantity' must be at least 1."))
    return kept
