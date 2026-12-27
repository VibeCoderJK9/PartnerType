"""Lead inbox: drafts read from partners' e-mails, the mailbox cursor and its log.

Policies follow migration 0016. A draft belongs to one partner and nobody else
reads it: the producer learns about a client when the partner submits the lead.
Only the instance itself writes drafts. The log holds a hash and an outcome per
message, without an address or a word of the mail; it keeps a message from being
taken twice and lets the administrator see that mail arrives.
"""
from alembic import op


revision = '0031_lead_inbox'
down_revision = '0030_default_stage_names_en'
branch_labels = None
depends_on = None

SYSTEM = "app_role() = 'system'"
OWN = f"{SYSTEM} OR (app_role() = 'partner' AND partner_id = app_user_id())"
ADMIN = "app_role() IN ('system', 'admin')"

POLICIES = {
    'lead_drafts': (('SELECT', OWN, None), ('INSERT', None, SYSTEM),
                    ('UPDATE', OWN, OWN), ('DELETE', SYSTEM, None)),
    'lead_inbox_log': (('SELECT', ADMIN, None), ('INSERT', None, SYSTEM), ('DELETE', SYSTEM, None)),
    'lead_inbox_state': (('SELECT', ADMIN, None), ('INSERT', None, SYSTEM), ('UPDATE', ADMIN, ADMIN)),
}


def upgrade():
    connection = op.get_bind()
    connection.exec_driver_sql("""
        CREATE TABLE lead_drafts (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            partner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'discarded')),
            subject TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT '',
            fields_json TEXT NOT NULL DEFAULT '{}',
            source TEXT NOT NULL DEFAULT 'rules' CHECK (source IN ('ai', 'rules')),
            attachments INTEGER NOT NULL DEFAULT 0 CHECK (attachments >= 0),
            received_at TIMESTAMPTZ NOT NULL,
            closed_at TIMESTAMPTZ,
            -- The mail lives in the draft only while somebody still needs it.
            CHECK (status = 'open' OR (subject = '' AND body = '' AND fields_json = '{}'))
        )
    """)
    connection.exec_driver_sql(
        'CREATE INDEX lead_drafts_partner_idx ON lead_drafts (partner_id, received_at DESC)')
    connection.exec_driver_sql("""
        CREATE TABLE lead_inbox_log (
            message_key TEXT PRIMARY KEY,
            outcome TEXT NOT NULL CHECK (outcome IN
                ('draft', 'unknown_sender', 'unverified', 'automatic', 'empty', 'limit', 'unreadable')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
    """)
    connection.exec_driver_sql('CREATE INDEX lead_inbox_log_created_idx ON lead_inbox_log (created_at)')
    connection.exec_driver_sql("""
        CREATE TABLE lead_inbox_state (
            id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
            enabled BOOLEAN NOT NULL DEFAULT false,
            uid_validity BIGINT,
            last_uid BIGINT NOT NULL DEFAULT 0,
            checked_at TIMESTAMPTZ,
            ok_at TIMESTAMPTZ,
            error TEXT NOT NULL DEFAULT ''
        )
    """)
    connection.exec_driver_sql('INSERT INTO lead_inbox_state DEFAULT VALUES')
    for table, policies in POLICIES.items():
        connection.exec_driver_sql(f'ALTER TABLE {table} ENABLE ROW LEVEL SECURITY')
        connection.exec_driver_sql(f'ALTER TABLE {table} FORCE ROW LEVEL SECURITY')
        for command, using, check in policies:
            sql = f'CREATE POLICY {table}_{command.lower()} ON {table} FOR {command}'
            if using:
                sql += f' USING ({using})'
            if check:
                sql += f' WITH CHECK ({check})'
            connection.exec_driver_sql(sql)


def downgrade():
    connection = op.get_bind()
    for table in POLICIES:
        connection.exec_driver_sql(f'DROP TABLE IF EXISTS {table}')
