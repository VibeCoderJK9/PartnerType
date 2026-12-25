"""Three affiliate order events can be stored and subscribed.

Webhook addresses may now listen to an order that was rejected, an order whose
refunded total grew, and an order that waits for review. The two checks on the
event outbox and on the address subscriptions accept those three names next to
the nine that exist already.

Addresses keep exactly the events they listen to: nobody is subscribed to the
new events automatically, an administrator ticks them.

The down step removes the three events and their delivery history first, takes
the three names off every address, and switches off an address that listened
only to them. Such an address keeps its URL, its secret and its description, and
lists `lead.created` as its event so the shorter check still holds; an
administrator ticks its events again and switches it on after the next upgrade.
"""
from alembic import op


revision = '0027_webhook_order_events'
down_revision = '0026_affiliate_fraud_flags'
branch_labels = None
depends_on = None

OLD_EVENTS = (
    'lead.created',
    'lead.stage_changed',
    'lead.won',
    'lead.lost',
    'affiliate.conversion_created',
    'affiliate.conversion_approved',
    'affiliate.conversion_reversed',
    'payout.paid',
    'partner.activated',
)

NEW_EVENTS = (
    'affiliate.conversion_rejected',
    'affiliate.conversion_refunded',
    'affiliate.conversion_flagged',
)

ALL_EVENTS = OLD_EVENTS + NEW_EVENTS


def _literals(names):
    return ', '.join(f"'{name}'" for name in names)


def _replace_checks(connection, names):
    """Put both checks back over `names`. The names are module constants."""
    literals = _literals(names)
    connection.exec_driver_sql(
        "ALTER TABLE webhook_events DROP CONSTRAINT webhook_events_type_check"
    )
    connection.exec_driver_sql(f"""
        ALTER TABLE webhook_events
            ADD CONSTRAINT webhook_events_type_check
            CHECK (type IN ({literals}, 'webhook.test'))
    """)
    connection.exec_driver_sql(
        "ALTER TABLE webhook_endpoints DROP CONSTRAINT webhook_endpoints_events_check"
    )
    connection.exec_driver_sql(f"""
        ALTER TABLE webhook_endpoints
            ADD CONSTRAINT webhook_endpoints_events_check
            CHECK (cardinality(events) BETWEEN 1 AND {len(names)}
                   AND events <@ ARRAY[{literals}]::text[])
    """)


def upgrade():
    _replace_checks(op.get_bind(), ALL_EVENTS)


def downgrade():
    connection = op.get_bind()
    new = _literals(NEW_EVENTS)

    # Deliveries of these events go with them (ON DELETE CASCADE).
    connection.exec_driver_sql(f"DELETE FROM webhook_events WHERE type IN ({new})")

    # An address that listened only to the new events is switched off the way an
    # administrator would switch it off, and keeps one valid event.
    connection.exec_driver_sql(f"""
        UPDATE webhook_deliveries
           SET status = 'failed',
               last_error = 'endpoint_disabled',
               locked_until = NULL
         WHERE status = 'pending'
           AND NOT is_test
           AND endpoint_id IN (
               SELECT id FROM webhook_endpoints WHERE events <@ ARRAY[{new}]::text[]
           )
    """)
    connection.exec_driver_sql(f"""
        UPDATE webhook_endpoints
           SET enabled = FALSE,
               events = ARRAY['lead.created']::text[]
         WHERE events <@ ARRAY[{new}]::text[]
    """)

    # Every other address loses the three names and keeps the order of the rest.
    connection.exec_driver_sql(f"""
        UPDATE webhook_endpoints
           SET events = ARRAY(
               SELECT item.name
                 FROM unnest(events) WITH ORDINALITY AS item(name, position)
                WHERE item.name <> ALL (ARRAY[{new}]::text[])
                ORDER BY item.position
           )
         WHERE events && ARRAY[{new}]::text[]
    """)

    _replace_checks(connection, OLD_EVENTS)
