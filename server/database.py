import sqlite3
import os

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'cobreros.db')

CURRENT_VERSION = 13

SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS colours (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS shifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    started_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    ended_at TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS shift_operators (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shift_id INTEGER NOT NULL,
    operator TEXT NOT NULL,
    clock_in TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    clock_out TEXT,
    hours_override REAL,
    slabs_override INTEGER,
    FOREIGN KEY (shift_id) REFERENCES shifts(id)
);

CREATE TABLE IF NOT EXISTS repairs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repair_date TEXT NOT NULL,
    line INTEGER,
    lot_number TEXT,
    slab_number TEXT,
    colour TEXT,
    thickness_mm REAL,
    date_sent_to_repair TEXT,
    num_defects INTEGER NOT NULL DEFAULT 1,
    num_missed_defects INTEGER NOT NULL DEFAULT 0,
    defect_type_1 TEXT,
    defect_type_2 TEXT,
    defect_locations TEXT,
    remarks TEXT,
    operator TEXT,
    is_double_repair INTEGER NOT NULL DEFAULT 0,
    previous_repair_id INTEGER,
    shift_id INTEGER,
    barcode_raw TEXT,
    offline_id TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (shift_id) REFERENCES shifts(id),
    FOREIGN KEY (previous_repair_id) REFERENCES repairs(id)
);

CREATE TABLE IF NOT EXISTS unrepairable_slabs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    line INTEGER,
    lot_number TEXT,
    slab_number TEXT,
    colour TEXT,
    reason TEXT NOT NULL,
    reason_other TEXT,
    assessed_by TEXT,
    shift_id INTEGER,
    barcode_raw TEXT,
    offline_id TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (shift_id) REFERENCES shifts(id)
);

CREATE TABLE IF NOT EXISTS edit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    record_id INTEGER NOT NULL,
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    edited_by TEXT,
    edited_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_repairs_lot_slab ON repairs(lot_number, slab_number);
CREATE INDEX IF NOT EXISTS idx_repairs_shift ON repairs(shift_id);
CREATE INDEX IF NOT EXISTS idx_repairs_date ON repairs(repair_date);
CREATE INDEX IF NOT EXISTS idx_repairs_offline ON repairs(offline_id);
CREATE INDEX IF NOT EXISTS idx_unrepairable_offline ON unrepairable_slabs(offline_id);
CREATE INDEX IF NOT EXISTS idx_edit_log_record ON edit_log(table_name, record_id);
CREATE INDEX IF NOT EXISTS idx_shift_operators_shift ON shift_operators(shift_id);
"""

MIGRATION_V2 = """
ALTER TABLE repairs ADD COLUMN grade TEXT;
ALTER TABLE repairs ADD COLUMN ofd_type TEXT;
ALTER TABLE repairs ADD COLUMN repair_count TEXT;
ALTER TABLE repairs ADD COLUMN excel_row_number INTEGER;

CREATE TABLE IF NOT EXISTS excel_sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    synced_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    direction TEXT NOT NULL,
    rows_pushed INTEGER DEFAULT 0,
    rows_pulled INTEGER DEFAULT 0,
    errors TEXT,
    duration_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_repairs_excel_row ON repairs(excel_row_number);
"""

SEED_OPERATORS = [
    {'name': 'Sam', 'short_code': 'SD'},
    {'name': 'Alex', 'short_code': 'AX'},
    {'name': 'Ben', 'short_code': 'BN'},
    {'name': 'Chris', 'short_code': 'CH'},
]

SEED_COLOURS = [
    'Alpine', 'Artisan Grey', 'Aurora', 'Cascade', 'Coast',
    'Meridian', 'Monsoon', 'Oceana', 'Ridge', 'Slate',
    'Storm', 'Summit', 'Tundra', 'Whistler', 'Whistler Gold',
]


def get_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    conn = get_connection()
    try:
        version = conn.execute("PRAGMA user_version").fetchone()[0]

        if version < 1:
            conn.executescript(SCHEMA_V1)
            # Seed colours
            for colour in SEED_COLOURS:
                conn.execute(
                    "INSERT OR IGNORE INTO colours (name) VALUES (?)",
                    (colour,)
                )
            conn.execute("PRAGMA user_version = 1")
            conn.commit()
            version = 1

        if version < 2:
            # Run each ALTER TABLE separately since executescript can't handle
            # ALTER TABLE failures gracefully if column already exists
            for stmt in MIGRATION_V2.strip().split(';'):
                stmt = stmt.strip()
                if not stmt:
                    continue
                try:
                    conn.execute(stmt)
                except Exception as e:
                    # Skip "duplicate column" errors for idempotent migration
                    if 'duplicate column' in str(e).lower():
                        continue
                    raise
            conn.execute("PRAGMA user_version = 2")
            conn.commit()
            version = 2

        if version < 3:
            # Replace old seed colours with new set.
            # Only delete colours that aren't referenced by any repair/unrepairable.
            conn.execute("""
                DELETE FROM colours
                WHERE name NOT IN (
                    SELECT DISTINCT colour FROM repairs WHERE colour IS NOT NULL
                    UNION
                    SELECT DISTINCT colour FROM unrepairable_slabs WHERE colour IS NOT NULL
                )
            """)
            for colour in SEED_COLOURS:
                conn.execute(
                    "INSERT OR IGNORE INTO colours (name) VALUES (?)",
                    (colour,)
                )
            conn.execute("PRAGMA user_version = 3")
            conn.commit()
            version = 3

        if version < 4:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS operators (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    short_code TEXT NOT NULL,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
                )
            """)
            for op in SEED_OPERATORS:
                conn.execute(
                    "INSERT OR IGNORE INTO operators (name, short_code) VALUES (?, ?)",
                    (op['name'], op['short_code'])
                )
            conn.execute("PRAGMA user_version = 4")
            conn.commit()
            version = 4

        if version < 5:
            try:
                conn.execute("ALTER TABLE repairs ADD COLUMN defect_type_3 TEXT")
            except Exception as e:
                if 'duplicate column' not in str(e).lower():
                    raise
            conn.execute("PRAGMA user_version = 5")
            conn.commit()
            version = 5

        if version < 6:
            try:
                conn.execute("ALTER TABLE repairs ADD COLUMN slab_flipped INTEGER NOT NULL DEFAULT 0")
            except Exception as e:
                if 'duplicate column' not in str(e).lower():
                    raise
            conn.execute("PRAGMA user_version = 6")
            conn.commit()
            version = 6

        if version < 7:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS task_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    shift_id INTEGER,
                    operator TEXT NOT NULL,
                    date TEXT NOT NULL,
                    task_type TEXT NOT NULL,
                    answers TEXT NOT NULL DEFAULT '{}',
                    comments TEXT DEFAULT '',
                    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
                )
            """)
            conn.execute("PRAGMA user_version = 7")
            conn.commit()
            version = 7

        if version < 8:
            try:
                conn.execute("ALTER TABLE task_records ADD COLUMN updated_at TEXT DEFAULT ''")
            except Exception as e:
                if 'duplicate column' not in str(e).lower():
                    raise
            conn.execute("PRAGMA user_version = 8")
            conn.commit()
            version = 8

        if version < 9:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS shift_remarks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    shift_id INTEGER,
                    operator TEXT NOT NULL,
                    date TEXT NOT NULL,
                    remark TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                    FOREIGN KEY (shift_id) REFERENCES shifts(id)
                )
            """)
            conn.execute("PRAGMA user_version = 9")
            conn.commit()
            version = 9

        if version < 10:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS comm_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    message TEXT NOT NULL,
                    posted_by TEXT NOT NULL,
                    posted_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                    shift_id INTEGER,
                    FOREIGN KEY (shift_id) REFERENCES shifts(id)
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS comm_log_reads (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    operator TEXT NOT NULL UNIQUE,
                    last_read_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
                )
            """)
            conn.execute("PRAGMA user_version = 10")
            conn.commit()
            version = 10

        if version < 11:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS shift_downtime (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    shift_id INTEGER NOT NULL,
                    reason TEXT NOT NULL,
                    duration_minutes INTEGER NOT NULL,
                    notes TEXT,
                    logged_by TEXT NOT NULL,
                    logged_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                    FOREIGN KEY (shift_id) REFERENCES shifts(id)
                )
            """)
            conn.execute("PRAGMA user_version = 11")
            conn.commit()

        if version < 12:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS maintenance_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    issue_type TEXT NOT NULL,
                    issue_date TEXT NOT NULL,
                    panel TEXT,
                    zone TEXT,
                    heater TEXT,
                    asset TEXT,
                    issue TEXT NOT NULL,
                    work_order TEXT,
                    date_submitted TEXT,
                    date_completed TEXT,
                    resolved_notes TEXT,
                    logged_by TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
                )
            """)
            conn.execute("PRAGMA user_version = 12")
            conn.commit()

        if version < 13:
            try:
                conn.execute("ALTER TABLE maintenance_log ADD COLUMN completed_by TEXT")
            except Exception as e:
                if 'duplicate column' not in str(e).lower():
                    raise
            conn.execute(f"PRAGMA user_version = {CURRENT_VERSION}")
            conn.commit()

    finally:
        conn.close()
