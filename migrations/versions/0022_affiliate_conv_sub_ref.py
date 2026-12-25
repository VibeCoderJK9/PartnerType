"""Store the shop's external subscription identifier on affiliate conversions so
assigning an unattributed first subscription payment can record the
subscription for subsequent renewals.
"""
from alembic import op


revision = '0022_affiliate_conv_sub_ref'
down_revision = '0021_affiliate_subscriptions'
branch_labels = None
depends_on = None


def upgrade():
    connection = op.get_bind()
    connection.exec_driver_sql("""
        ALTER TABLE affiliate_conversions
            ADD COLUMN external_subscription_id TEXT
                CHECK (external_subscription_id IS NULL
                       OR length(external_subscription_id) BETWEEN 1 AND 128)
    """)


def downgrade():
    connection = op.get_bind()
    connection.exec_driver_sql(
        'ALTER TABLE affiliate_conversions DROP COLUMN IF EXISTS external_subscription_id')
