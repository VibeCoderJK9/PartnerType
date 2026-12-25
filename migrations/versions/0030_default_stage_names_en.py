"""Name the built-in sales stages in English as well.

The stages a new database starts with had only their Polish names, so the
English screens showed those. A stage the producer renamed, or already named in
English, keeps what the producer wrote.
"""
from alembic import op


revision = '0030_default_stage_names_en'
down_revision = '0029_knowledge_object_storage'
branch_labels = None
depends_on = None

NAMES = (
    ('contact', 'Nawiązanie kontaktu', 'First contact'),
    ('presentation', 'Prezentacja', 'Presentation'),
    ('offer', 'Oferta', 'Offer'),
    ('negotiation', 'Negocjacje', 'Negotiation'),
    ('won', 'Wygrany', 'Won'),
    ('lost', 'Przegrany', 'Lost'),
)


def upgrade():
    connection = op.get_bind()
    for key, name, name_en in NAMES:
        connection.exec_driver_sql(
            "UPDATE lead_stages SET name_en = %s "
            "WHERE key = %s AND name = %s AND COALESCE(name_en, '') = ''",
            (name_en, key, name),
        )


def downgrade():
    # The earlier version reads the same column, and by now a name in it may be
    # the producer's own, so the names stay.
    pass
