# Lead inbox

A partner writes an ordinary e-mail about a client. PartnerType reads it, fills in the lead form and
keeps the result as a draft in the partner's panel. The partner checks the draft and submits it. The
lead then goes to the producer for acceptance like every other lead.

The inbox is off until the operator connects a mailbox and an administrator switches it on.

## What happens to an e-mail

1. PartnerType looks into the mailbox every minute over IMAP.
2. The sender's address is matched to an active partner account.
3. The details of the client are read: contact, company, e-mail, phone, tax number, website, product,
   quantity, value and a short description.
4. A draft appears in the partner's panel under **My leads › Drafts from e-mails**. The partner gets a
   notification and an automatic reply that lists what is still missing.
5. The partner opens the draft, sees the e-mail next to the form, corrects the fields and presses
   **Submit lead**. Duplicate checks, required fields and acceptance work as for a lead typed by hand.

Only the partner sees a draft. Administrators and managers see how many e-mails came in and what
happened to them; they learn about the client when the partner submits the lead.

## Connecting a mailbox

Use a mailbox made for this purpose, such as `leads@example.com`, with an application password.

### Instances made with `tools/instance.py`

Every instance has its own mailbox. Put two files into the instance's directory and apply them:

```bash
cat > instances/production/vendor-a/inbox.json <<'JSON'
{"host": "imap.example.com", "user": "leads@example.com", "authserv_id": "mx.example.com"}
JSON
printf '%s' 'APPLICATION_PASSWORD' > instances/production/vendor-a/inbox_password
chmod 600 instances/production/vendor-a/inbox.json instances/production/vendor-a/inbox_password
python3 -m tools.instance --env production --id vendor-a inbox
```

Run the last command again after every change. Removing `inbox.json` and running it disconnects the
mailbox. `destroy-data` disconnects it too and deletes both files.

### Your own Compose file

| Variable | Default | Meaning |
|---|---|---|
| `PARTNERTYPE_INBOX_HOST` | empty | IMAP server. Empty means there is no lead inbox. |
| `PARTNERTYPE_INBOX_PORT` | `993` | Port of the IMAP server. |
| `PARTNERTYPE_INBOX_USER` | empty | User name. |
| `PARTNERTYPE_INBOX_PASSWORD` or `PARTNERTYPE_INBOX_PASSWORD_FILE` | empty | Password, or the file that holds it. |
| `PARTNERTYPE_INBOX_ADDRESS` | the user name | Address shown to partners. |
| `PARTNERTYPE_INBOX_FOLDER` | `INBOX` | Folder to read, in ASCII characters. |
| `PARTNERTYPE_INBOX_AUTHSERV_ID` | empty | Turns on sender verification, see below. |
| `PARTNERTYPE_INBOX_POLL_SECONDS` | `60` | Time between two looks, 15 to 3600. |
| `PARTNERTYPE_INBOX_TLS` | `on` | `off` is accepted in development, test and staging only. |

The connection uses TLS with a checked certificate.

### Switching it on

An administrator opens **Settings › Integrations › Leads from e-mails**, presses **Test the
connection** and then **Switch on**. Reading starts with the e-mails that arrive after the first
successful look; everything already in the mailbox stays unread by PartnerType. The same applies
after switching the inbox off and on again.

## Sender verification

The address in an e-mail's `From` line can be forged. A forged e-mail can create a draft in the
partner's panel and an automatic reply to the partner; a lead still needs the partner's own
confirmation.

Set `authserv_id` to turn verification on. Receiving mail servers check SPF, DKIM and DMARC and write
the verdict into the `Authentication-Results` header, which starts with the name of the server:

```
Authentication-Results: mx.example.com; dmarc=pass header.from=partner.example
```

Open the source of any received message, copy the name before the first semicolon and use it as
`authserv_id`. PartnerType then accepts an e-mail only when the topmost header of that kind comes
from this server and reports `dmarc=pass` for the sender's domain. Partners whose domain has no DMARC
record submit leads through the form.

## How the text is read

Built-in rules find the tax number, addresses, phone numbers, amounts, quantities, products and the
company name. They run on your server in every installation.

When the instance has the AI assistant, the configured model reads the e-mail as well:

- The model gets the text of the e-mail and the list of product names. It has no tools.
- A name, company, address, number or product suggested by the model is used only when the e-mail
  itself contains it. The short description is the model's own wording.
- With the providers `ollama` and `vllm` the text stays on the operator's servers. With `claude` it
  is sent to Anthropic. The settings panel names the provider in use.
- When the model is busy or unavailable, the draft is made from the built-in rules.

The draft says whether an AI model filled it in.

## Outcomes

The panel counts the e-mails of the last 30 days:

| Outcome | Meaning |
|---|---|
| Drafts | A draft was made. |
| Unknown sender | The address belongs to no active partner. |
| Unverified sender | The receiving server did not confirm the sender. |
| Automatic replies | Out-of-office replies, mailing lists and bounces. |
| Empty | The e-mail has no text. |
| Over the daily limit | More than 30 drafts from one partner within 24 hours. |
| Unreadable | The message is damaged or built from too many parts. |

Only drafts are answered. Every other e-mail stays in the mailbox, where a person can read it.

## Privacy and retention

- The mailbox is opened read-only. PartnerType never marks, moves or deletes an e-mail there; how long
  messages stay in the mailbox is your mail provider's setting.
- Attachments are counted and never stored.
- Submitting or deleting a draft clears its text at once. An untouched draft is deleted after 14 days,
  the empty record of a finished one after 30 days.
- The log keeps a hash and an outcome per message for 60 days. It holds no address and no text.
- **Personal data requests** cover drafts: an export includes the drafts of the partner and the
  drafts that mention the person, and an erasure deletes them.
- Server logs carry error codes only.

## Troubleshooting

| Message in the panel | What to check |
|---|---|
| The mail server does not answer | Host, port and the server's outbound firewall. |
| A certificate that cannot be trusted | The host name must match the certificate. |
| Refused the user name or the password | Many providers need an application password for IMAP. |
| No folder with the configured name | The exact folder name, for example `INBOX/Leads`. |
| Settings are incomplete or wrong | The files or variables above; the server log names the start error. |

Large messages are read up to 2 MB. One look takes up to 25 messages, so a full mailbox is worked
through over several minutes.
