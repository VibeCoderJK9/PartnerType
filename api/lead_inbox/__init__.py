"""Lead inbox: a partner's e-mail becomes a draft lead that the partner confirms.

`mail` reads one raw message, `reader` turns its text into lead fields, `imap`
fetches messages from the operator's mailbox and `service` ties them together:
who may write, the drafts, the worker and the HTTP actions. See docs/LEAD_INBOX.md.
"""
