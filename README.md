# COBREROS

A phone-based repair log I built for the four-person repair crew at the manufacturing plant where I work. The crew covered three shifts. It replaced writing each repair on paper and typing it again into Excel. It was shelved in September 2026.

I built it by directing an AI coding assistant and checking its work. I'm not a trained programmer.

> This is a portfolio copy of version 1.2.2, from April 1, 2026. Production data, credentials, coworkers' names and the employer's name have been removed.

## What came after this version

Version 1.2.3 (April 2026) added logins with four access levels (technician, lead, supervisor, admin), an admin panel for user accounts, an access log, and the five security changes IT asked for before a wider rollout. Later changes added bulk grading, automatic retry for entries stuck on a phone, and automated tests. That code isn't public. I can walk through it.

## What this copy does

- Four-step repair entry on a phone: scan the label, enter the defect, mark it on a slab diagram, submit
- Entries made while the server is unreachable are queued on the phone and sent when the connection returns. Each entry carries its own ID, so sending it twice doesn't create a second record
- Excel sync: repairs out, grade and type in
- Shift data, unrepairable slabs, downtime, a maintenance log, shift-to-shift messages and task checklists
- Weekly report generation

## Limits of this copy

- No login. Anyone on the same network could read and change records. Logins came in 1.2.3.
- The workbook is backed up before the repair, weekly-report and maintenance syncs, and the sync stops if the backup fails. The communication-log sync and the standalone weekly-report script write without a backup.
- The reset tool deletes the app's repair records and re-imports them from Excel without backing up the database first.
- Label scanning needs extra packages that the setup script doesn't install. The entry can be typed by hand without them.
- No automated tests in this copy.

## Stack

- Python: Flask and Waitress
- SQLite (WAL mode)
- Plain JavaScript single-page app, no build step

## Structure

```
server/    Flask app, database, Excel sync, reports, label scanning
static/    Phone app (HTML, CSS, JS) and images
docs/      Design reference
run.py     Entry point
setup.bat  One-time setup for IT (run as administrator)
```
