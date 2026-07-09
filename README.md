# COBREROS

A phone-first **repair-logging system** for a manufacturing repair team — replacing paper tracking and manual Excel entry with a fast, offline-capable web app that runs on the shop floor.

## About

COBREROS is a production tool I designed and built independently to replace a paper-and-Excel repair-tracking process on a manufacturing floor. Technicians log defects through a fast four-step flow — **barcode scan → defect entry → slab diagram → submit** — on Android phones over local WiFi, and the system syncs records out to Excel for reporting. It has been in daily use by a repair crew.

> This is a **genericized portfolio snapshot**: all real production data, credentials, and employer-specific content have been removed.

## Features

- Four-step repair-capture wizard (barcode scan, defect entry, slab diagram, submit)
- Offline-capable phone client (vanilla-JS single-page app) served over local WiFi
- Excel sync — repairs out, grade/type in — with backup-before-write safety
- Shift data, unrepairable-slab logging, downtime events, maintenance log, shift-to-shift communication, and task checklists
- Weekly report generation

## Stack

- **Python** — Flask + Waitress
- **SQLite** (WAL mode)
- **Vanilla JS** single-page app (no build step, no framework)
- Runs on portable WinPython — no admin install required

## Structure

```
server/    Flask app, database, Excel sync, reports, label scanning
static/    Phone SPA (HTML / CSS / JS) and assets
tools/     Utilities
run.py     Entry point
```

## Engineering notes

The design holds to a few hard rules learned on real hardware:

- **No hardcoded paths** — runs on machines with different usernames and drives.
- **Backup before any sync** — if the backup fails, the sync aborts.
- **A manual fallback for every automated field** — a repair log is never blocked by a failed scan or lookup.
- **Idempotent sync writes** — re-running a sync never duplicates or corrupts records.
