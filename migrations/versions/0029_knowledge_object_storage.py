"""Support S3-compatible object storage for knowledge-base documents.

Adds `storage_backend` ('db' | 's3') and `object_key` to `knowledge_documents`
and allows `content` (BYTEA) to be NULL when bytes live in external object
storage. Existing rows default to `storage_backend = 'db'` with their existing
`content` untouched, enabling zero-downtime migration via
`tools/migrate_knowledge_to_s3.py`.

All existing forced row-level security policies on `knowledge_documents`
(migration 0019) remain unchanged.
"""
from alembic import op


revision = '0029_knowledge_object_storage'
down_revision = '0028_agent_conversations'
branch_labels = None
depends_on = None

TABLE = 'knowledge_documents'


def upgrade():
    connection = op.get_bind()
    connection.exec_driver_sql(f"""
        ALTER TABLE {TABLE}
            ALTER COLUMN content DROP NOT NULL,
            ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'db'
                CHECK (storage_backend IN ('db', 's3')),
            ADD COLUMN object_key TEXT
                CHECK (
                    object_key IS NULL OR (
                        length(object_key) BETWEEN 1 AND 512
                        AND object_key !~ '[\\x00-\\x1f\\x7f]'
                        AND position('..' in object_key) = 0
                    )
                ),
            ADD CONSTRAINT {TABLE}_storage_consistency CHECK (
                (storage_backend = 'db' AND content IS NOT NULL AND object_key IS NULL)
                OR
                (storage_backend = 's3' AND object_key IS NOT NULL AND content IS NULL)
            )
    """)
    connection.exec_driver_sql(
        f"CREATE UNIQUE INDEX {TABLE}_object_key_uidx ON {TABLE} (object_key) WHERE object_key IS NOT NULL"
    )


def downgrade():
    connection = op.get_bind()
    connection.exec_driver_sql(f"DROP INDEX IF EXISTS {TABLE}_object_key_uidx")
    connection.exec_driver_sql(f"""
        ALTER TABLE {TABLE}
            DROP CONSTRAINT IF EXISTS {TABLE}_storage_consistency,
            DROP COLUMN IF EXISTS object_key,
            DROP COLUMN IF EXISTS storage_backend,
            ALTER COLUMN content SET NOT NULL
    """)
