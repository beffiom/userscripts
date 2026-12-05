# finances: spec

Status: proposal, not built. One page on purpose: what it does, what it keeps, what it won't do. Details are decided
while building, not here.

## What it is

A terminal app (`bin/finances`, Bun, on `lib/media.ts` like the media apps) with two screens: a **dashboard** and a
**transactions** list, over your bank accounts, credit cards and 401k. It replaces a self-hosted finance web app for
one person who only wants to see where they stand. No budgets, no categories, no charts.

Accounts: Wealthfront, Ally, Discover, Wells Fargo, Chase, American Express, Apple Card, and the Empower 401k. All are
on SimpleFIN Bridge; the Apple Card only updates there once a month.

## Getting the data in: automatic

**SimpleFIN Bridge** ($15 a year). You connect each institution once on its website and get one access URL;
`finances` keeps it in `~/.local/share/finances/simplefin` (readable only by you, never in git). Your data goes from
SimpleFIN to this machine and nowhere else.

- **When it syncs:** once a day, the first time you open `finances` that day. It shows "Syncing…" with a progress bar
  (the download, then each account as it's saved), then opens the dashboard. Later opens that day go straight to the
  dashboard ("synced today 08:14"). One request for all accounts, so a sync is a few seconds, and well inside
  SimpleFIN's 24 requests a day (its data only updates about daily anyway).
- **Errors** SimpleFIN reports for an institution (a password to re-enter on its site) are shown before the dashboard,
  and that account shows its last balance with its date.
- **What a sync brings:** each account's balance, and its transactions since the last sync (new ones added, the rest
  skipped by their id).
- **Investment accounts** (Wealthfront, the 401k): the balance only, which is what net worth needs. No holdings.
- **History:** SimpleFIN gives about the last 90 days. For older transactions, a **one-time import** of each
  account's CSV or OFX export (`finances import FILE…`) fills the list back; after that, SimpleFIN keeps it current.

Not planned: scripting bank websites to download files. It means storing bank passwords, getting past 2FA and
captchas, and fixing it whenever a site changes.

## Data

In `~/.local/share/finances/` (out of git: it's your full financial history). Plain files, written whole (`.part`,
then rename).

| File | Holds |
|---|---|
| `accounts.txt` | `name:::kind:::id` per account. kind: `asset` or `debt`; id: SimpleFIN's account id. Filled in by the first sync; you rename them |
| `transactions.tsv` | `date  account  amount  title  id`, newest first, all accounts (posted only, no pending) |
| `balances.txt` | `date:::account:::amount`, one line per account per sync |
| `transfers.txt` | title patterns of moves between your own accounts (card payments, savings transfers): left out of cash flow |
| `simplefin` | the access URL (mode 600) |

## Screens

**Dashboard** (a full page, like the media apps' home):

- Net worth = assets − debts, from each account's latest balance.
- Assets and debts: totals, then each account with its balance (and its date, if a sync for it failed).
- Monthly cash flow: money in, money out and the difference, this month and the five before (transfers left out,
  so card payments don't count spending twice).
- The 5 most recent transactions.
- One option: `T` transactions.

**Transactions:** the 5,000 most recent, all accounts, newest first, as 4-line cards: title; account; date; amount
(− in red, + in green). `a` filters by account (a list to pick from; All clears it); `/` searches titles; `o` opens
the transaction's bank or card website in your browser (`xdg-open`, the URL SimpleFIN gives for each institution;
banks have no links to single transactions, so it's their home or sign-in page). Read-only.

**Commands:** `finances` (sync, then the dashboard), `finances setup` (paste the SimpleFIN setup token once),
`finances import FILE…` (the one-time history from before SimpleFIN's 90 days).

## Won't do

Houses, cars or other hand-valued things, budgets, categories, spending charts, investment holdings or prices,
multiple currencies, bill reminders, a web UI, editing transactions in the app (fix the file).

## Size

About 450 lines: the SimpleFIN sync, the CSV/OFX import, the two screens, the settings. Past 650, something from the
won't-do list has crept in.

## Open questions

1. **The bank's website for `o`:** SimpleFIN's protocol gives each institution a web address, but whether every one
   of your seven comes with one is only known from your first sync. Any without fall back to a URL per account in
   the settings.
