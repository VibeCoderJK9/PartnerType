"""The built-in sales stages carry an English name next to the Polish one."""
import os

from psycopg import connect

from api import lead_stages
from api.db import SCHEMA_VERSION

ENGLISH = {
    "contact": "First contact",
    "presentation": "Presentation",
    "offer": "Offer",
    "negotiation": "Negotiation",
    "won": "Won",
    "lost": "Lost",
}


def _names():
    return {stage["key"]: stage["name_en"] for stage in lead_stages.get_all()}


def test_a_new_database_names_its_stages_in_both_languages(test_db_path):
    assert _names() == ENGLISH


def test_the_upgrade_leaves_names_the_producer_chose(test_db_path):
    from alembic import command
    from alembic.config import Config as AlembicConfig

    config = AlembicConfig("alembic.ini")
    command.downgrade(config, "0029_knowledge_object_storage")
    with connect(os.environ["MIGRATION_DATABASE_URL"]) as conn:
        conn.execute("UPDATE lead_stages SET name_en = ''")
        conn.execute("UPDATE lead_stages SET name = 'Rozmowa' WHERE key = 'contact'")
        conn.execute("UPDATE lead_stages SET name_en = 'Quote' WHERE key = 'offer'")
        conn.commit()
    command.upgrade(config, SCHEMA_VERSION)
    assert _names() == {**ENGLISH, "contact": "", "offer": "Quote"}
