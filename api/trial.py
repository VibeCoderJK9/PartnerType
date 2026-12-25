"""The trial of a hosted instance, as its operator set it.

The operator decides when a trial ends and where the plan is bought
(`tools.instance … trial`). The app only shows it to the administrator; it
switches nothing off by itself.
"""
from datetime import date
import os
from urllib.parse import urlsplit


def _day(value):
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        return None


def _page(value):
    try:
        parts = urlsplit(value)
    except ValueError:
        return None
    return value if parts.scheme == 'https' and parts.hostname and not parts.username else None


def current():
    """{"ends_on", "billing_url"}, or None when this instance has no trial."""
    ends_on = _day(os.environ.get('PARTNERTYPE_TRIAL_ENDS', ''))
    if not ends_on:
        return None
    return {'ends_on': ends_on, 'billing_url': _page(os.environ.get('PARTNERTYPE_BILLING_URL', ''))}


def handle_get(handler, user):
    return 200, {'trial': current()}
