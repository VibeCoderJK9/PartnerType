"""
PartnerType -- audit entries that can be read in either language.

An audit entry is written when something happens and read much later. The
producer may have switched the app to English in between, so a detail that is
a SENTENCE is stored as a dictionary key plus its values rather than as
finished Polish. A detail made of names, ids and figures is stored as-is:
it reads the same either way, and inventing a key for it would only add a
place for the two to disagree.
"""
import pytest

from api import audit, commission_tiers, lead_stages, partner_bonuses, products
from api.db import get_conn
from api.tests.lead_steps import decide

# Captured at import time, before the autouse mute_side_effects fixture
# replaces api.audit.log: an audit write is a side effect nothing else in the
# suite wants, but these tests are ABOUT that write.
_REAL_AUDIT_LOG = audit.log


@pytest.fixture(autouse=True)
def real_audit_log(mocker):
    """Undo the global mute, for this module only."""
    mocker.patch("api.audit.log", new=_REAL_AUDIT_LOG)


def _last_entry():
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT * FROM audit_log ORDER BY id DESC LIMIT 1"
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


class TestTranslatableDetails:
    def test_a_sentence_detail_stores_its_key_and_values(self, admin_user):
        audit.log(admin_user, "product.delete", "product", "7",
                  "active: 1 → 0; powiązane leady: 3",
                  detail_key="audit_detail_product_archived",
                  detail_params={"leads": 3})

        entry = _last_entry()

        assert entry["detail_key"] == "audit_detail_product_archived"
        assert entry["detail_params"] == '{"leads":3}'
        # The Polish text stays: it is what an entry written before this
        # carried, and the only thing to fall back on.
        assert "powiązane leady: 3" in entry["detail"]

    def test_a_plain_data_detail_carries_no_key(self, admin_user):
        audit.log(admin_user, "lead.create", "lead", "LD-001",
                  "Anna Nowak / Acme / 2,000 PLN")

        entry = _last_entry()

        assert entry["detail_key"] == ""
        assert entry["detail_params"] == ""
        assert entry["detail"] == "Anna Nowak / Acme / 2,000 PLN"

    @pytest.mark.parametrize("params", [
        {"leads": {"nested": "object"}},
        {"leads": ["list"]},
        {"leads": True},
    ])
    def test_a_value_that_is_not_simple_text_is_dropped_not_stored(
        self, admin_user, params
    ):
        """audit.log must never raise -- it would take the real operation down
        with it. A value it cannot store is left out; the Polish detail is
        still there to read."""
        audit.log(admin_user, "product.delete", "product", "7", "szczegół",
                  detail_key="audit_detail_product_archived", detail_params=params)

        entry = _last_entry()

        assert entry["detail_params"] == "{}"
        assert entry["detail"] == "szczegół"

    def test_reading_decodes_the_values_into_an_object(self, admin_user):
        audit.log(admin_user, "bonus.bulk_assign", "partner", "",
                  "3 partnerów, bonus_def_id=13",
                  detail_key="audit_detail_bulk_bonus",
                  detail_params={"count": 3, "bonus_id": 13})

        _, entries = audit.get_logs(limit=1)

        assert entries[0]["detail_params"] == {"count": 3, "bonus_id": 13}

    def test_an_entry_written_before_this_reads_back_with_empty_values(
        self, admin_user
    ):
        audit.log(admin_user, "user.login", "user", "1", "")

        _, entries = audit.get_logs(limit=1)

        assert entries[0]["detail_key"] == ""
        assert entries[0]["detail_params"] == {}


class TestDetailsReadAsText:
    """The journal shows names and values, never the way the program stores them."""

    def _latest(self, action):
        return next(row for row in audit.get_logs()[1] if row["action"] == action)

    def test_products_and_settings_of_stages_and_tiers(self, admin_user):
        product = products.create_product(
            {"name": "Szkolenie", "category": "Usługa", "base_price": 6000}, admin_user)
        products.update_product(product["id"], {"base_price": 6500}, admin_user)
        stage = lead_stages.create_stage({"name": "Audyt"}, admin_user)
        lead_stages.update_stage(stage["id"], {"name": "Analiza", "color": "#112233"}, admin_user)
        tier = commission_tiers.get_all()[0]
        commission_tiers.update_tier(tier["id"], {"name": "Starter"}, admin_user)

        assert self._latest("product.create")["detail"] == "Szkolenie"
        assert self._latest("product.update")["detail"] == "base_price: 6000.0 → base_price: 6500.0"
        assert self._latest("stage.update")["detail"] == "name: Analiza, color: #112233"
        assert self._latest("tier.update")["detail"] == f"name: {tier['name']} → Starter"

    def test_a_change_of_a_rate_says_what_it_was_before(self, admin_user):
        tier = commission_tiers.get_all()[0]
        commission_tiers.update_tier(
            tier["id"], {"name": tier["name"], "base_rate": tier["base_rate"] + 3}, admin_user)

        # The untouched name is left out: only what changed is written down.
        assert self._latest("tier.update")["detail"] == (
            f"base_rate: {tier['base_rate']} → {tier['base_rate'] + 3}")

    def test_the_decision_is_named_in_the_readers_language(self, admin_user, sample_lead):
        decide(sample_lead["id"], admin_user, "accept")

        entry = self._latest("lead.accept")
        assert entry["detail_key"] == "audit_detail_registration"
        assert entry["detail_params"] == {"client": "Test Client", "status_key": "reg_status_accepted"}

    def test_a_new_partner_tier_names_the_old_one_too(self, admin_user, partner_user):
        gold, other = self._gold_and_another(partner_user)
        partner_bonuses.update_tier(partner_user["id"], other["id"], admin_user)
        entry = self._latest("partner.tier")
        assert entry["detail_key"] == "audit_detail_partner_tier_change"
        assert entry["detail_params"] == {
            "before": gold["name"], "before_rate": f"{gold['base_rate']:g}",
            "tier": other["name"], "rate": f"{other['base_rate']:g}"}

    def test_a_tier_given_to_many_partners_is_noted_for_each_of_them(self, admin_user, partner_user):
        gold, other = self._gold_and_another(partner_user)
        partner_bonuses.bulk_set_tier([partner_user["id"]], other["id"], admin_user)
        entry = self._latest("partner.tier")
        assert entry["entity_id"] == str(partner_user["id"])
        assert (entry["detail_params"]["before"], entry["detail_params"]["tier"]) == (gold["name"], other["name"])

    @staticmethod
    def _gold_and_another(partner_user):
        tiers = commission_tiers.get_all()
        gold = next(tier for tier in tiers if tier["id"] == partner_user["tier_id"])
        return gold, next(tier for tier in tiers if tier["id"] != gold["id"])
