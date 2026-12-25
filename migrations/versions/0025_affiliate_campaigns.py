"""Named referral links: several links per partner, each to its own page in the shop.

A partner keeps a default link (without a name) and may hold several named links,
each with an optional landing path on the configured shop origin. Every existing
link stays live with name = NULL, so old clicks, orders and subscriptions stay
attached to the default link with no data rewrite.

A partner may switch off his own live named link, and never revoke his default
link, revive a switched-off link, or change its code, name or landing path: the
UPDATE policy allows only live-to-revoked transitions on his own named rows, and
a BEFORE UPDATE trigger guards every other column for non-admin callers. Managers
keep read-only SELECT access while only the administrator and the instance write
or delete referral links.

Nothing about visitors is stored here.
"""
from alembic import op


revision = '0025_affiliate_campaigns'
down_revision = '0024_webhooks'
branch_labels = None
depends_on = None

ADMIN_WRITES = "app_role() IN ('system','admin')"
WRITES_ALL = "app_role() IN ('system','admin','manager')"
PARTNER = "app_role() = 'partner'"
ADMIN_OR_OWN = f"{ADMIN_WRITES} OR ({PARTNER} AND partner_id = app_user_id())"
OWN_LEGACY = f"{WRITES_ALL} OR ({PARTNER} AND partner_id = app_user_id())"


def upgrade():
    connection = op.get_bind()
    connection.exec_driver_sql("""
        ALTER TABLE affiliate_links
            ADD COLUMN name TEXT
                CHECK (name IS NULL OR (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name))),
            ADD COLUMN landing_path TEXT
                CHECK (landing_path IS NULL OR (
                    char_length(landing_path) BETWEEN 1 AND 300
                    AND landing_path ~ '^/[!-~]*$'
                    AND left(landing_path, 2) <> '//'
                    AND strpos(landing_path, chr(92)) = 0
                )),
            ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
    """)
    connection.exec_driver_sql('DROP INDEX affiliate_links_live_idx')
    connection.exec_driver_sql("""
        CREATE UNIQUE INDEX affiliate_links_default_live_idx
            ON affiliate_links (partner_id) WHERE revoked_at IS NULL AND name IS NULL
    """)
    connection.exec_driver_sql("""
        CREATE UNIQUE INDEX affiliate_links_name_live_idx
            ON affiliate_links (partner_id, lower(name)) WHERE revoked_at IS NULL AND name IS NOT NULL
    """)
    connection.exec_driver_sql(
        'CREATE INDEX affiliate_clicks_link_idx ON affiliate_clicks (link_id)')
    connection.exec_driver_sql("""
        CREATE INDEX affiliate_conversions_link_idx
            ON affiliate_conversions (link_id) WHERE link_id IS NOT NULL
    """)
    connection.exec_driver_sql('DROP POLICY affiliate_links_insert ON affiliate_links')
    connection.exec_driver_sql(
        f'CREATE POLICY affiliate_links_insert ON affiliate_links FOR INSERT '
        f'WITH CHECK ({ADMIN_OR_OWN})'
    )
    connection.exec_driver_sql('DROP POLICY affiliate_links_update ON affiliate_links')
    connection.exec_driver_sql(
        f'CREATE POLICY affiliate_links_update ON affiliate_links FOR UPDATE '
        f'USING ({ADMIN_WRITES} OR ({PARTNER} AND partner_id = app_user_id() '
        f'AND revoked_at IS NULL AND name IS NOT NULL)) '
        f'WITH CHECK ({ADMIN_WRITES} OR ({PARTNER} AND partner_id = app_user_id() '
        f'AND revoked_at IS NOT NULL AND name IS NOT NULL))'
    )
    connection.exec_driver_sql('DROP POLICY affiliate_links_delete ON affiliate_links')
    connection.exec_driver_sql(
        f'CREATE POLICY affiliate_links_delete ON affiliate_links FOR DELETE '
        f'USING ({ADMIN_WRITES})'
    )
    connection.exec_driver_sql("""
        CREATE FUNCTION affiliate_links_guard_columns() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            -- Only the instance, the administrator and the migration/operator superuser are exempt.
            IF app_role() NOT IN ('system','admin')
               AND NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles
                        WHERE rolname = current_user) AND (
                   NEW.id IS DISTINCT FROM OLD.id
                OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
                OR NEW.code IS DISTINCT FROM OLD.code
                OR NEW.created_at IS DISTINCT FROM OLD.created_at
                OR NEW.name IS DISTINCT FROM OLD.name
                OR NEW.landing_path IS DISTINCT FROM OLD.landing_path
                OR NEW.created_by IS DISTINCT FROM OLD.created_by) THEN
                RAISE EXCEPTION 'only revoked_at of a referral link may change'
                    USING ERRCODE = '42501';
            END IF;
            RETURN NEW;
        END $$
    """)
    connection.exec_driver_sql("""
        CREATE TRIGGER affiliate_links_guard_columns BEFORE UPDATE ON affiliate_links
        FOR EACH ROW EXECUTE FUNCTION affiliate_links_guard_columns()
    """)


def downgrade():
    connection = op.get_bind()
    connection.exec_driver_sql("""
        UPDATE affiliate_links SET revoked_at = now()
         WHERE revoked_at IS NULL
           AND id NOT IN (
               SELECT DISTINCT ON (partner_id) id
                 FROM affiliate_links
                WHERE revoked_at IS NULL
                ORDER BY partner_id, (name IS NULL) DESC, id
           )
    """)
    connection.exec_driver_sql(
        'DROP TRIGGER IF EXISTS affiliate_links_guard_columns ON affiliate_links')
    connection.exec_driver_sql('DROP FUNCTION IF EXISTS affiliate_links_guard_columns()')
    connection.exec_driver_sql('DROP POLICY IF EXISTS affiliate_links_insert ON affiliate_links')
    connection.exec_driver_sql(
        f'CREATE POLICY affiliate_links_insert ON affiliate_links FOR INSERT '
        f'WITH CHECK ({OWN_LEGACY})'
    )
    connection.exec_driver_sql('DROP POLICY IF EXISTS affiliate_links_update ON affiliate_links')
    connection.exec_driver_sql(
        f'CREATE POLICY affiliate_links_update ON affiliate_links FOR UPDATE '
        f'USING ({WRITES_ALL}) WITH CHECK ({WRITES_ALL})'
    )
    connection.exec_driver_sql('DROP POLICY IF EXISTS affiliate_links_delete ON affiliate_links')
    connection.exec_driver_sql(
        f'CREATE POLICY affiliate_links_delete ON affiliate_links FOR DELETE '
        f'USING ({WRITES_ALL})'
    )
    connection.exec_driver_sql('DROP INDEX IF EXISTS affiliate_conversions_link_idx')
    connection.exec_driver_sql('DROP INDEX IF EXISTS affiliate_clicks_link_idx')
    connection.exec_driver_sql('DROP INDEX IF EXISTS affiliate_links_name_live_idx')
    connection.exec_driver_sql('DROP INDEX IF EXISTS affiliate_links_default_live_idx')
    connection.exec_driver_sql(
        'ALTER TABLE affiliate_links '
        'DROP COLUMN IF EXISTS created_by, '
        'DROP COLUMN IF EXISTS landing_path, '
        'DROP COLUMN IF EXISTS name')
    connection.exec_driver_sql("""
        CREATE UNIQUE INDEX affiliate_links_live_idx
            ON affiliate_links (partner_id) WHERE revoked_at IS NULL
    """)
