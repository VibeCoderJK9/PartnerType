"""Assistant conversations stored in PostgreSQL under row-level security.

Moving conversation history out of process-local memory lets the ASGI server
run several worker processes without losing an active chat turn or session.

Policies follow migration 0016: every administrator and partner reads and
writes only their own (user_id, role) conversation row; managers, observers
and callers without a database context see nothing. The instance itself
(`system`) keeps access for maintenance pruning and data-erasure requests.
"""
from alembic import op


revision = '0028_agent_conversations'
down_revision = '0027_webhook_order_events'
branch_labels = None
depends_on = None

TABLE = 'agent_conversations'
OWN = (
    "app_role() = 'system' OR "
    "(app_role() IN ('admin','partner') AND role = app_role() AND user_id = app_user_id())"
)


def _policies():
    return [
        (f'{TABLE}_select', 'SELECT', OWN, None),
        (f'{TABLE}_insert', 'INSERT', None, OWN),
        (f'{TABLE}_update', 'UPDATE', OWN, OWN),
        (f'{TABLE}_delete', 'DELETE', OWN, None),
    ]


def upgrade():
    connection = op.get_bind()
    connection.exec_driver_sql(f"""
        CREATE TABLE {TABLE} (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('admin', 'partner')),
            lang TEXT NOT NULL DEFAULT 'en' CHECK (length(lang) BETWEEN 2 AND 16),
            messages_json TEXT NOT NULL DEFAULT '[]',
            last_active TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (user_id, role)
        )
    """)
    connection.exec_driver_sql(
        f'CREATE INDEX {TABLE}_last_active_idx ON {TABLE} (last_active)'
    )
    connection.exec_driver_sql(f'ALTER TABLE {TABLE} ENABLE ROW LEVEL SECURITY')
    connection.exec_driver_sql(f'ALTER TABLE {TABLE} FORCE ROW LEVEL SECURITY')
    for name, command, using, check in _policies():
        sql = f'CREATE POLICY {name} ON {TABLE} FOR {command}'
        if using:
            sql += f' USING ({using})'
        if check:
            sql += f' WITH CHECK ({check})'
        connection.exec_driver_sql(sql)


def downgrade():
    op.get_bind().exec_driver_sql(f'DROP TABLE IF EXISTS {TABLE}')
