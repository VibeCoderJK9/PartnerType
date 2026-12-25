"""Affiliate orders may carry review reasons that make them wait for a person.

An order that looks suspicious when it arrives keeps one or more reason codes
next to it. The order itself stays a plain pending order: no status is added,
so a partner sees nothing new. A person decides every order that carries a
reason; automatic approval leaves it alone.

Only codes are stored, never anything about the buyer. Orders that exist
before this revision start without reasons and are not scanned afterwards.

Row-level security already covers the table, and partner reads use explicit
column lists, so the new column needs no policy.
"""
from alembic import op


revision = '0026_affiliate_fraud_flags'
down_revision = '0025_affiliate_campaigns'
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    connection.exec_driver_sql("""
        ALTER TABLE affiliate_conversions
            ADD COLUMN flags TEXT[] NOT NULL DEFAULT '{}'
                CONSTRAINT affiliate_conversions_flags_check
                CHECK (flags <@ ARRAY['self_referral','click_orders','refund_share','fast_purchase']::text[])
    """)
    connection.exec_driver_sql("""
        CREATE INDEX affiliate_conversions_review_idx
            ON affiliate_conversions (id) WHERE status = 'pending' AND cardinality(flags) > 0
    """)
    connection.exec_driver_sql("""
        CREATE INDEX affiliate_conversions_click_idx
            ON affiliate_conversions (click_id) WHERE click_id IS NOT NULL
    """)


def downgrade():
    connection = op.get_bind()
    connection.exec_driver_sql('DROP INDEX IF EXISTS affiliate_conversions_click_idx')
    connection.exec_driver_sql('DROP INDEX IF EXISTS affiliate_conversions_review_idx')
    connection.exec_driver_sql('ALTER TABLE affiliate_conversions DROP COLUMN IF EXISTS flags')
