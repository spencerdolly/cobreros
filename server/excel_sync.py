"""
Excel ↔ Cobreros two-way sync engine.

Ownership model:
  - Cobreros owns: date, colour, lot, slab, defects, thickness, operator, remarks, repair_count
  - Excel owns: GRADE, OFD TYPE
"""

import json
import os
import shutil
import time
from collections import defaultdict
from datetime import datetime, timedelta

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

from .database import get_connection

CONFIG_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'sync_config.json')

DEFAULT_CONFIG = {
    "excel_path": "",
    "sheet_name": "Repair Log",
    "header_row": 1,
    "auto_sync": False,
    "week_start_day": "thursday",
    "column_map": [
        {"excel_col": "A", "db_field": "_row_number", "label": "#"},
        {"excel_col": "B", "db_field": "repair_date", "label": "Date Repaired"},
        {"excel_col": "C", "db_field": "colour", "label": "Colour"},
        {"excel_col": "D", "db_field": "lot_number", "label": "Lot#"},
        {"excel_col": "E", "db_field": "slab_number", "label": "Slab #"},
        {"excel_col": "F", "db_field": "num_defects", "label": "#DEFECTS"},
        {"excel_col": "G", "db_field": "num_missed_defects", "label": "#MISSED DEFECTS"},
        {"excel_col": "H", "db_field": "_reason", "label": "REASON"},
        {"excel_col": "I", "db_field": "thickness_mm", "label": "mm"},
        {"excel_col": "J", "db_field": "operator", "label": "Repair Made By"},
        {"excel_col": "K", "db_field": "grade", "label": "GRADE"},
        {"excel_col": "L", "db_field": "ofd_type", "label": "OFD TYPE"},
        {"excel_col": "M", "db_field": "remarks", "label": "Notes"},
        {"excel_col": "N", "db_field": "repair_count", "label": "Repair Count"},
    ]
}

# Fields Cobreros owns (pushes to Excel)
COBREROS_OWNED = {
    'repair_date', 'colour', 'lot_number', 'slab_number',
    'num_defects', 'num_missed_defects', '_reason',
    'thickness_mm', 'operator', 'remarks', 'repair_count',
    '_row_number',
}

# Fields Excel owns (pulls from Excel)
EXCEL_OWNED = {'grade', 'ofd_type'}


def load_config():
    if os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH, 'r') as f:
            return json.load(f)
    # Create default config on first access
    save_config(DEFAULT_CONFIG)
    return DEFAULT_CONFIG.copy()


def save_config(config):
    with open(CONFIG_PATH, 'w') as f:
        json.dump(config, f, indent=2)


def _col_letter_to_index(letter):
    """Convert column letter (A, B, ..., Z, AA, ...) to 1-based index."""
    result = 0
    for ch in letter.upper():
        result = result * 26 + (ord(ch) - ord('A') + 1)
    return result


def _build_col_map(config):
    """Build {db_field: col_index} from config column_map."""
    mapping = {}
    for entry in config.get('column_map', DEFAULT_CONFIG['column_map']):
        col_idx = _col_letter_to_index(entry['excel_col'])
        mapping[entry['db_field']] = col_idx
    return mapping


def _excel_date_to_str(val):
    """Convert Excel date value to YYYY-MM-DD string."""
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.strftime('%Y-%m-%d')
    if isinstance(val, str):
        val = val.strip()
        if not val:
            return None
        # Try common formats
        for fmt in ('%Y-%m-%d', '%m/%d/%Y', '%d/%m/%Y', '%m-%d-%Y'):
            try:
                return datetime.strptime(val, fmt).strftime('%Y-%m-%d')
            except ValueError:
                continue
        return val  # Return as-is if unparseable
    return str(val)


def _str_to_excel_date(val):
    """Return date as YYYY-MM-DD string for Excel."""
    if not val:
        return None
    s = str(val).strip()
    # If it's already YYYY-MM-DD, return as-is
    try:
        datetime.strptime(s[:10], '%Y-%m-%d')
        return s[:10]
    except ValueError:
        return s


def _safe_str(val):
    """Convert value to string, None stays None."""
    if val is None:
        return None
    return str(val).strip() if str(val).strip() else None


def _safe_int(val, zero_as_none=False):
    """Convert value to int, None stays None."""
    if val is None:
        return None
    try:
        result = int(float(val))
        if zero_as_none and result == 0:
            return None
        return result
    except (ValueError, TypeError):
        return None


def _safe_float(val):
    """Convert value to float, None stays None."""
    if val is None:
        return None
    try:
        return float(val)
    except (ValueError, TypeError):
        return None


def _parse_messy_date(raw):
    """Best-effort parse of hand-typed date strings from Excel into YYYY-MM-DD."""
    import re
    from datetime import datetime as _dt

    s = raw.strip()
    if not s:
        return None

    # Fix common typos: '20206' -> '2026', '20205' -> '2025'
    s = re.sub(r'^(202)\d(6|5|4)', r'\g<1>\2', s)

    # Try standard formats first
    for fmt in ('%Y-%m-%d', '%Y/%m/%d', '%m/%d/%Y', '%d/%m/%Y', '%d/%m/%y',
                '%m/%d/%y', '%b %d/%Y', '%b %d/%y', '%b %d, %Y', '%B %d/%Y',
                '%B %d, %Y'):
        try:
            return _dt.strptime(s, fmt).strftime('%Y-%m-%d')
        except ValueError:
            continue

    # Handle merged digits like '10/102024' -> '10/10/2024' or '123/2025' -> '1/23/2025'
    m = re.match(r'^(\d{1,2})/(\d{1,2})(\d{4})$', s)
    if m:
        month, day, year = m.group(1), m.group(2), m.group(3)
        try:
            return _dt(int(year), int(month), int(day)).strftime('%Y-%m-%d')
        except ValueError:
            pass
    m = re.match(r'^(\d)(\d{2})/(\d{4})$', s)
    if m:
        month, day, year = m.group(1), m.group(2), m.group(3)
        try:
            return _dt(int(year), int(month), int(day)).strftime('%Y-%m-%d')
        except ValueError:
            pass

    # Try swapping month/day if one is >12 (e.g. '2026/13/02' -> Feb 13)
    m = re.match(r'^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$', s)
    if m:
        y, a, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if a > 12 and 1 <= b <= 12:
            try:
                return _dt(y, b, a).strftime('%Y-%m-%d')
            except ValueError:
                pass

    # Last resort: return as-is
    return s


def _row_is_blank(ws, row_num, col_map):
    """Check if a row is blank (everything except column A is empty)."""
    row_num_col = col_map.get('_row_number')
    for db_field, col_idx in col_map.items():
        if db_field == '_row_number':
            continue
        val = ws.cell(row=row_num, column=col_idx).value
        if val is not None and str(val).strip() != '':
            return False
    return True


def _backup_excel(excel_path):
    """Back up .xlsm file before writing, then clean up old backups."""
    backup_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'backups')
    os.makedirs(backup_dir, exist_ok=True)
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    ext = os.path.splitext(excel_path)[1]
    dest = os.path.join(backup_dir, f'excel_backup_{timestamp}{ext}')
    shutil.copy2(excel_path, dest)
    # Clean up old backups
    import json as _json, time
    config_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'sync_config.json')
    try:
        with open(config_path) as f:
            retention = _json.load(f).get('backup_retention_days', 30)
    except Exception:
        retention = 30
    cutoff = time.time() - (retention * 86400)
    try:
        for fname in os.listdir(backup_dir):
            fpath = os.path.join(backup_dir, fname)
            if os.path.isfile(fpath) and os.path.getmtime(fpath) < cutoff:
                os.remove(fpath)
    except Exception:
        pass
    return dest


def _combine_reason(defect_type_1, defect_type_2, defect_type_3=None):
    """Combine defect types into REASON string for Excel (separated by /)."""
    parts = []
    if defect_type_1:
        parts.append(str(defect_type_1))
    if defect_type_2:
        parts.append(str(defect_type_2))
    if defect_type_3:
        parts.append(str(defect_type_3))
    return '/'.join(parts) if parts else None


def _split_reason(reason_str):
    """Split REASON string from Excel into defect_type_1, defect_type_2, defect_type_3."""
    if not reason_str:
        return None, None, None
    parts = [p.strip() for p in str(reason_str).split('/', 2)]
    dt1 = parts[0] if parts else None
    dt2 = parts[1] if len(parts) > 1 else None
    dt3 = parts[2] if len(parts) > 2 else None
    return dt1, dt2, dt3


def _build_notes(repair):
    """Build Notes string for Excel column M from defect types + remarks.

    Format: "D1 remark. D2 remark" — defect type prefixed to remarks.
    If remarks exist without defects, just the remarks.
    If defects exist without remarks, empty (defects already in REASON column).
    Periods between multiple notes.
    """
    remarks = (repair.get('remarks') or '').strip()
    if not remarks:
        return None

    defects = [d for d in [
        repair.get('defect_type_1'),
        repair.get('defect_type_2'),
        repair.get('defect_type_3'),
    ] if d]

    if not defects:
        # Plain slab remarks, no defect context
        return remarks

    # Single defect — prefix remarks with defect type
    if len(defects) == 1:
        return f"{defects[0]} {remarks}"

    # Multiple defects — prefix with combined types
    return f"{'/'.join(defects)} {remarks}"


def _parse_notes(notes_str, defect_type_1=None, defect_type_2=None, defect_type_3=None):
    """Strip defect type prefix from Notes when reading back from Excel.

    If Notes is "FM bigger" and defect_type_1 is "FM", return "bigger".
    Prevents double-prefixing on round-trip sync.
    """
    if not notes_str:
        return None
    notes = str(notes_str).strip()
    # Build the prefix that _build_notes would have added
    defects = [d for d in [defect_type_1, defect_type_2, defect_type_3] if d]
    if defects:
        prefix = '/'.join(defects) + ' '
        if notes.startswith(prefix):
            notes = notes[len(prefix):].strip()
    return notes or None


def _operator_to_initials(operator_name):
    """Look up operator short_code (initials) from name. Falls back to name if not found."""
    if not operator_name:
        return None
    import re
    name = str(operator_name).strip()

    # Handle "Name (CODE)" format — extract just the code
    m = re.match(r'^.+\((\w+)\)$', name)
    if m:
        return m.group(1)

    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT short_code FROM operators WHERE name = ? AND is_active = 1",
            (name,)
        ).fetchone()
        if row:
            return row['short_code']
        # Also try case-insensitive match
        row = conn.execute(
            "SELECT short_code FROM operators WHERE LOWER(name) = LOWER(?) AND is_active = 1",
            (name,)
        ).fetchone()
        return row['short_code'] if row else name
    finally:
        conn.close()


def run_sync():
    """
    Execute the two-way sync between Cobreros DB and Excel workbook.

    Returns dict with {rows_pushed, rows_pulled, errors, duration_ms}.
    """
    start = time.time()
    config = load_config()
    excel_path = config.get('excel_path', '').strip().strip('"').strip("'")
    sheet_name = config['sheet_name']
    header_row = config.get('header_row', 1)
    col_map = _build_col_map(config)

    errors = []
    rows_pushed = 0
    rows_pulled = 0

    # Validate file exists
    if not os.path.exists(excel_path):
        raise FileNotFoundError(
            f"Excel file not found: {excel_path}. "
            f"Check the path in Excel Sync settings."
        )

    # Back up BEFORE modifying — abort sync if backup fails
    try:
        _backup_excel(excel_path)
    except Exception as e:
        raise RuntimeError(
            f"Excel backup failed — sync aborted to protect your data. "
            f"Reason: {e}"
        )

    # Open workbook (keep_vba=True preserves .xlsm macros)
    try:
        wb = load_workbook(excel_path, keep_vba=True, data_only=False)
    except PermissionError:
        raise PermissionError(
            "Cannot open Excel file — it may be open in Excel. "
            "Close the file and try again."
        )

    if sheet_name not in wb.sheetnames:
        wb.close()
        raise ValueError(f"Sheet '{sheet_name}' not found in workbook. Available: {wb.sheetnames}")

    ws = wb[sheet_name]
    data_start_row = header_row + 1

    conn = get_connection()
    try:
        # Build lookup of existing DB repairs with excel_row_number
        db_rows = conn.execute(
            "SELECT id, excel_row_number, repair_date, colour, lot_number, slab_number, "
            "num_defects, num_missed_defects, defect_type_1, defect_type_2, defect_type_3, "
            "thickness_mm, operator, remarks, grade, ofd_type, repair_count "
            "FROM repairs WHERE excel_row_number IS NOT NULL"
        ).fetchall()

        row_to_repair = {}
        for r in db_rows:
            row_to_repair[r['excel_row_number']] = dict(r)

        # Check if this is an initial import (no repairs have excel_row_number)
        any_linked = conn.execute(
            "SELECT COUNT(*) as cnt FROM repairs WHERE excel_row_number IS NOT NULL"
        ).fetchone()['cnt']

        # Also check if DB has any repairs at all without excel_row_number
        unlinked_repairs = conn.execute(
            "SELECT id, repair_date, colour, lot_number, slab_number, "
            "num_defects, num_missed_defects, defect_type_1, defect_type_2, defect_type_3, "
            "thickness_mm, operator, remarks, grade, ofd_type, repair_count "
            "FROM repairs WHERE excel_row_number IS NULL"
        ).fetchall()

        # Find first empty row by checking column B (Date Repaired)
        # Column A has auto-numbered IDs so we ignore it
        # Stop scanning after 50 consecutive empty rows to avoid stray data
        date_col = col_map.get('repair_date', 2)  # column B
        max_excel_row = data_start_row - 1
        empty_streak = 0
        for row_num in range(data_start_row, ws.max_row + 1):
            val = ws.cell(row=row_num, column=date_col).value
            if val is not None and str(val).strip() != '':
                max_excel_row = row_num
                empty_streak = 0
            else:
                empty_streak += 1
                if empty_streak >= 50:
                    break

        # === INITIAL IMPORT ===
        if any_linked == 0 and max_excel_row >= data_start_row:
            # Import all existing Excel rows into DB
            for row_num in range(data_start_row, max_excel_row + 1):
                if _row_is_blank(ws, row_num, col_map):
                    continue

                repair_data = _read_excel_row(ws, row_num, col_map)
                if not repair_data.get('repair_date') and not repair_data.get('lot_number'):
                    continue

                # Insert into DB
                fields = {
                    'repair_date': repair_data.get('repair_date'),
                    'colour': repair_data.get('colour'),
                    'lot_number': repair_data.get('lot_number'),
                    'slab_number': repair_data.get('slab_number'),
                    'num_defects': repair_data.get('num_defects'),
                    'num_missed_defects': repair_data.get('num_missed_defects'),
                    'defect_type_1': repair_data.get('defect_type_1'),
                    'defect_type_2': repair_data.get('defect_type_2'),
                    'defect_type_3': repair_data.get('defect_type_3'),
                    'thickness_mm': repair_data.get('thickness_mm'),
                    'operator': repair_data.get('operator'),
                    'remarks': repair_data.get('remarks'),
                    'grade': repair_data.get('grade'),
                    'ofd_type': repair_data.get('ofd_type'),
                    'repair_count': repair_data.get('repair_count'),
                    'excel_row_number': row_num,
                }
                # Remove None values
                fields = {k: v for k, v in fields.items() if v is not None}

                if fields:
                    cols = ', '.join(fields.keys())
                    placeholders = ', '.join(['?'] * len(fields))
                    conn.execute(
                        f"INSERT INTO repairs ({cols}) VALUES ({placeholders})",
                        list(fields.values())
                    )
                    rows_pulled += 1

            conn.commit()

            # Re-query for the push phase
            unlinked_repairs = conn.execute(
                "SELECT id, repair_date, colour, lot_number, slab_number, "
                "num_defects, num_missed_defects, defect_type_1, defect_type_2, defect_type_3, "
                "thickness_mm, operator, remarks, grade, ofd_type, repair_count "
                "FROM repairs WHERE excel_row_number IS NULL"
            ).fetchall()

            # Re-build row_to_repair
            db_rows = conn.execute(
                "SELECT id, excel_row_number, repair_date, colour, lot_number, slab_number, "
                "num_defects, num_missed_defects, defect_type_1, defect_type_2, defect_type_3, "
                "thickness_mm, operator, remarks, grade, ofd_type, repair_count "
                "FROM repairs WHERE excel_row_number IS NOT NULL"
            ).fetchall()
            row_to_repair = {r['excel_row_number']: dict(r) for r in db_rows}

            # Recalculate max_excel_row by checking column B
            max_excel_row = data_start_row - 1
            empty_streak = 0
            for row_num in range(data_start_row, ws.max_row + 1):
                val = ws.cell(row=row_num, column=date_col).value
                if val is not None and str(val).strip() != '':
                    max_excel_row = row_num
                    empty_streak = 0
                else:
                    empty_streak += 1
                    if empty_streak >= 50:
                        break

        # === PULL: Excel → Cobreros (Excel-owned fields only) ===
        if any_linked > 0:
            for row_num, repair in row_to_repair.items():
                try:
                    if row_num > ws.max_row:
                        continue

                    grade_col = col_map.get('grade')
                    ofd_col = col_map.get('ofd_type')

                    updates = {}
                    if grade_col:
                        excel_grade = _safe_str(ws.cell(row=row_num, column=grade_col).value)
                        if excel_grade != _safe_str(repair.get('grade')):
                            updates['grade'] = excel_grade

                    if ofd_col:
                        excel_ofd = _safe_str(ws.cell(row=row_num, column=ofd_col).value)
                        if excel_ofd != _safe_str(repair.get('ofd_type')):
                            updates['ofd_type'] = excel_ofd

                    if updates:
                        set_clause = ', '.join(f"{k} = ?" for k in updates)
                        params = list(updates.values()) + [repair['id']]
                        conn.execute(
                            f"UPDATE repairs SET {set_clause}, updated_at = datetime('now') WHERE id = ?",
                            params
                        )
                        rows_pulled += 1
                except Exception as e:
                    errors.append(f"Pull row {row_num}: {e}")

            conn.commit()

        # === PUSH: Cobreros → Excel (new rows) ===
        # Find the next row counter value
        row_counter_col = col_map.get('_row_number')
        next_counter = 1
        if row_counter_col and max_excel_row >= data_start_row:
            for row_num in range(max_excel_row, data_start_row - 1, -1):
                val = ws.cell(row=row_num, column=row_counter_col).value
                if val is not None:
                    try:
                        next_counter = int(val) + 1
                    except (ValueError, TypeError):
                        pass
                    break

        next_excel_row = max_excel_row + 1

        # Build lookup of existing Excel rows for duplicate detection
        # Key: (lot_number, slab_number, repair_date) → row_number
        lot_col = col_map.get('lot_number')
        slab_col = col_map.get('slab_number')
        _existing_excel = {}
        if lot_col and slab_col:
            for rn in range(data_start_row, max_excel_row + 1):
                lot_val = _safe_str(ws.cell(row=rn, column=lot_col).value)
                slab_val = _safe_str(ws.cell(row=rn, column=slab_col).value)
                date_val = _excel_date_to_str(ws.cell(row=rn, column=date_col).value)
                if lot_val and slab_val:
                    _existing_excel[(lot_val, slab_val, date_val)] = rn

        for repair_row in unlinked_repairs:
            repair = dict(repair_row)
            try:
                # Check for duplicate: same lot + slab + date already in Excel
                dup_key = (
                    _safe_str(repair.get('lot_number')),
                    _safe_str(repair.get('slab_number')),
                    _safe_str(repair.get('repair_date')),
                )
                existing_row = _existing_excel.get(dup_key)
                if existing_row:
                    # Update existing row instead of appending
                    _write_cobreros_fields(ws, existing_row, col_map, repair)
                    conn.execute(
                        "UPDATE repairs SET excel_row_number = ? WHERE id = ?",
                        (existing_row, repair['id'])
                    )
                    rows_pushed += 1
                    errors.append(f"Row {existing_row}: updated existing (lot {dup_key[0]}, slab {dup_key[1]})")
                else:
                    _write_excel_row(ws, next_excel_row, col_map, repair, next_counter)
                    conn.execute(
                        "UPDATE repairs SET excel_row_number = ? WHERE id = ?",
                        (next_excel_row, repair['id'])
                    )
                    # Add to lookup so subsequent duplicates in same batch are caught
                    _existing_excel[dup_key] = next_excel_row
                    rows_pushed += 1
                    next_excel_row += 1
                    next_counter += 1
            except Exception as e:
                errors.append(f"Push repair {repair['id']}: {e}")

        # === PUSH: Cobreros → Excel (update existing rows) ===
        if any_linked > 0:
            # Re-read current DB state for linked repairs
            db_rows = conn.execute(
                "SELECT id, excel_row_number, repair_date, colour, lot_number, slab_number, "
                "num_defects, num_missed_defects, defect_type_1, defect_type_2, defect_type_3, "
                "thickness_mm, operator, remarks, repair_count "
                "FROM repairs WHERE excel_row_number IS NOT NULL"
            ).fetchall()

            for repair_row in db_rows:
                repair = dict(repair_row)
                row_num = repair['excel_row_number']
                try:
                    _write_cobreros_fields(ws, row_num, col_map, repair)
                except Exception as e:
                    errors.append(f"Update row {row_num}: {e}")

        # === PUSH: Unrepairable slabs → Excel ===
        unrep_rows = conn.execute(
            "SELECT * FROM unrepairable_slabs WHERE id NOT IN "
            "(SELECT id FROM unrepairable_slabs WHERE 0)"  # get all
        ).fetchall()

        # Build lookup of existing unrepairable entries in Excel by lot+slab+date
        for unrep_row in unrep_rows:
            unrep = dict(unrep_row)
            lot_val = _safe_str(unrep.get('lot_number'))
            slab_val = _safe_str(unrep.get('slab_number'))
            date_val = _safe_str(unrep.get('date'))
            dup_key = (lot_val, slab_val, date_val)

            if _existing_excel.get(dup_key):
                continue  # Already in Excel

            # Map unrepairable fields to repair column structure
            reason = unrep.get('reason', '')
            if unrep.get('reason_other'):
                reason = f"{reason}: {unrep['reason_other']}"
            mapped = {
                'repair_date': unrep.get('date'),
                'colour': unrep.get('colour'),
                'lot_number': unrep.get('lot_number'),
                'slab_number': unrep.get('slab_number'),
                'num_defects': None,
                'num_missed_defects': None,
                'defect_type_1': '',
                'defect_type_2': '',
                'defect_type_3': '',
                'thickness_mm': None,
                'operator': unrep.get('assessed_by'),
                'remarks': reason,
                'repair_count': None,
                'grade': 'Unrepairable',
            }
            try:
                _write_excel_row(ws, next_excel_row, col_map, mapped, next_counter)
                # Also write grade column directly
                if 'grade' in col_map:
                    ws.cell(row=next_excel_row, column=col_map['grade'], value='Unrepairable')
                _existing_excel[dup_key] = next_excel_row
                rows_pushed += 1
                next_excel_row += 1
                next_counter += 1
            except Exception as e:
                errors.append(f"Push unrepairable {unrep['id']}: {e}")

        conn.commit()

        # Save workbook
        try:
            wb.save(excel_path)
        except PermissionError:
            errors.append(
                "Could not save Excel file — it may be open in Excel. "
                "Close the file and sync again. DB changes were saved."
            )

    finally:
        wb.close()
        # Log sync result
        duration_ms = int((time.time() - start) * 1000)
        error_str = '; '.join(errors) if errors else None
        try:
            conn.execute(
                "INSERT INTO excel_sync_log (direction, rows_pushed, rows_pulled, errors, duration_ms) "
                "VALUES (?, ?, ?, ?, ?)",
                ('both', rows_pushed, rows_pulled, error_str, duration_ms)
            )
            conn.commit()
        except Exception:
            pass
        conn.close()

    duration_ms = int((time.time() - start) * 1000)
    return {
        'rows_pushed': rows_pushed,
        'rows_pulled': rows_pulled,
        'errors': errors,
        'duration_ms': duration_ms,
    }


def _read_excel_row(ws, row_num, col_map):
    """Read a single Excel row and return a dict of DB fields."""
    data = {}

    for db_field, col_idx in col_map.items():
        val = ws.cell(row=row_num, column=col_idx).value

        if db_field == '_row_number':
            continue
        elif db_field == '_reason':
            dt1, dt2, dt3 = _split_reason(val)
            data['defect_type_1'] = dt1
            data['defect_type_2'] = dt2
            data['defect_type_3'] = dt3
        elif db_field == 'repair_date':
            data[db_field] = _excel_date_to_str(val)
        elif db_field in ('num_defects', 'num_missed_defects'):
            data[db_field] = _safe_int(val)
        elif db_field == 'thickness_mm':
            data[db_field] = _safe_float(val)
        else:
            data[db_field] = _safe_str(val)

    # Strip defect prefix from remarks to prevent double-prefixing on round-trip
    if data.get('remarks'):
        data['remarks'] = _parse_notes(
            data['remarks'],
            data.get('defect_type_1'), data.get('defect_type_2'), data.get('defect_type_3'))

    return data


def _write_excel_row(ws, row_num, col_map, repair, counter):
    """Write a full repair to an Excel row (new row append)."""
    for db_field, col_idx in col_map.items():
        if db_field == '_row_number':
            ws.cell(row=row_num, column=col_idx, value=counter)
        elif db_field == '_reason':
            ws.cell(row=row_num, column=col_idx,
                    value=_combine_reason(repair.get('defect_type_1'), repair.get('defect_type_2'), repair.get('defect_type_3')))
        elif db_field == 'remarks':
            ws.cell(row=row_num, column=col_idx, value=_build_notes(repair))
        elif db_field == 'repair_date':
            ws.cell(row=row_num, column=col_idx, value=_str_to_excel_date(repair.get('repair_date')))
        elif db_field == 'num_missed_defects':
            ws.cell(row=row_num, column=col_idx, value=_safe_int(repair.get(db_field), zero_as_none=True))
        elif db_field == 'num_defects':
            ws.cell(row=row_num, column=col_idx, value=_safe_int(repair.get(db_field)))
        elif db_field == 'thickness_mm':
            ws.cell(row=row_num, column=col_idx, value=_safe_float(repair.get(db_field)))
        elif db_field == 'operator':
            ws.cell(row=row_num, column=col_idx, value=_operator_to_initials(repair.get(db_field)))
        elif db_field in ('lot_number', 'slab_number'):
            ws.cell(row=row_num, column=col_idx, value=_safe_int(repair.get(db_field)))
        elif db_field == 'colour':
            val = repair.get(db_field)
            ws.cell(row=row_num, column=col_idx, value=str(val).title() if val else None)
        else:
            ws.cell(row=row_num, column=col_idx, value=repair.get(db_field))


def _write_cobreros_fields(ws, row_num, col_map, repair):
    """Update only Cobreros-owned fields on an existing Excel row."""
    for db_field, col_idx in col_map.items():
        if db_field not in COBREROS_OWNED:
            continue

        if db_field == '_row_number':
            # Don't overwrite row counter
            continue
        elif db_field == '_reason':
            ws.cell(row=row_num, column=col_idx,
                    value=_combine_reason(repair.get('defect_type_1'), repair.get('defect_type_2'), repair.get('defect_type_3')))
        elif db_field == 'remarks':
            ws.cell(row=row_num, column=col_idx, value=_build_notes(repair))
        elif db_field == 'repair_date':
            ws.cell(row=row_num, column=col_idx, value=_str_to_excel_date(repair.get('repair_date')))
        elif db_field == 'num_missed_defects':
            ws.cell(row=row_num, column=col_idx, value=_safe_int(repair.get(db_field), zero_as_none=True))
        elif db_field == 'num_defects':
            ws.cell(row=row_num, column=col_idx, value=_safe_int(repair.get(db_field)))
        elif db_field == 'thickness_mm':
            ws.cell(row=row_num, column=col_idx, value=_safe_float(repair.get(db_field)))
        elif db_field == 'operator':
            ws.cell(row=row_num, column=col_idx, value=_operator_to_initials(repair.get(db_field)))
        elif db_field in ('lot_number', 'slab_number'):
            ws.cell(row=row_num, column=col_idx, value=_safe_int(repair.get(db_field)))
        elif db_field == 'colour':
            val = repair.get(db_field)
            ws.cell(row=row_num, column=col_idx, value=str(val).title() if val else None)
        else:
            ws.cell(row=row_num, column=col_idx, value=repair.get(db_field))


def _resolve_work_date(shift_date, clock_in_str):
    """Determine the logical work date for a shift/operator.

    Night shifts starting between 9 PM and 1 AM count as the NEXT day.
    E.g. Sunday 11 PM start → Monday's work date.
    """
    if not clock_in_str:
        return shift_date

    try:
        clock_in = datetime.strptime(clock_in_str.replace('T', ' '), '%Y-%m-%d %H:%M:%S')
    except (ValueError, TypeError):
        try:
            clock_in = datetime.strptime(clock_in_str.replace('T', ' '), '%Y-%m-%d %H:%M')
        except (ValueError, TypeError):
            return shift_date

    hour = clock_in.hour

    if 21 <= hour <= 23:
        # 9 PM - 11:59 PM → next day
        next_day = clock_in.date() + timedelta(days=1)
        return next_day.strftime('%Y-%m-%d')
    elif 0 <= hour < 1:
        # 12 AM - 12:59 AM → already the "next day" on the calendar, keep as-is
        return clock_in.strftime('%Y-%m-%d')

    return shift_date


def _get_week_range(config, reference_date=None):
    """Calculate the week start/end dates based on config week_start_day.

    Default: Thursday to Wednesday.
    Returns (week_start, week_end) as date objects.
    """
    DAY_MAP = {
        'monday': 0, 'tuesday': 1, 'wednesday': 2, 'thursday': 3,
        'friday': 4, 'saturday': 5, 'sunday': 6,
    }
    start_day_name = config.get('week_start_day', 'thursday').lower()
    start_dow = DAY_MAP.get(start_day_name, 3)  # default Thursday

    ref = reference_date or datetime.now().date()
    if isinstance(ref, datetime):
        ref = ref.date()

    # Walk back to the most recent start_dow on or before ref
    days_since_start = (ref.weekday() - start_dow) % 7
    week_start = ref - timedelta(days=days_since_start)
    week_end = week_start + timedelta(days=6)
    return week_start, week_end


def _win32_write_breakdown(excel_path, sheet_name, cell_updates, clear_range=None,
                           data_rows=None, totals_row=None):
    """Write cells to an Excel sheet via win32com (preserves macros, images, links).

    cell_updates: list of (row, col, value) tuples
    clear_range: optional "A3:G50" style range to clear before writing
    data_rows: set of row numbers that are data rows (for formatting)
    totals_row: row number of the WEEKLY TOTALS row (for formatting)
    """
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    xl = None
    try:
        xl = win32com.client.Dispatch('Excel.Application')
        xl.Visible = False
        xl.DisplayAlerts = False

        abs_path = os.path.abspath(excel_path)
        try:
            wb = xl.Workbooks.Open(abs_path)
        except Exception:
            wb = xl.Workbooks.Open(abs_path, CorruptLoad=1)

        ws = wb.Sheets(sheet_name)

        if clear_range:
            rng = ws.Range(clear_range)
            rng.ClearContents()
            rng.ClearFormats()

        # Write values
        for row, col, value in cell_updates:
            ws.Cells(row, col).Value = value

        # === FORMATTING ===
        # Constants
        LIGHT_TEAL = 0xF3F6E7   # #E7F6F3 as BGR for win32com
        # Actually win32com uses BGR integer: R + G*256 + B*65536
        LIGHT_TEAL_RGB = 0xE7 + 0xF6 * 256 + 0xF3 * 65536  # E7F6F3
        WHITE_RGB = 0xFFFFFF
        DARK_TEAL_RGB = 0x0A + 0x32 * 256 + 0x31 * 65536  # 0A3231

        xlCenter = -4108
        xlLeft = -4131
        xlMedium = -4138
        xlThin = 1
        xlNone = -4142
        xlEdgeTop = 8
        xlEdgeBottom = 9

        all_rows = set()
        if data_rows:
            all_rows.update(data_rows)

        # Format data rows
        for r in sorted(all_rows):
            row_range = ws.Range(f"A{r}:G{r}")
            row_range.Font.Size = 11
            row_range.Font.Color = DARK_TEAL_RGB
            row_range.HorizontalAlignment = xlCenter
            row_range.VerticalAlignment = xlCenter

            # A, C, D = bold + light teal bg
            for c in [1, 3, 4]:  # A, C, D
                cell = ws.Cells(r, c)
                cell.Font.Bold = True
                cell.Interior.Color = LIGHT_TEAL_RGB

            # B (Tech) = bold, white bg
            ws.Cells(r, 2).Font.Bold = True
            ws.Cells(r, 2).Interior.Color = WHITE_RGB

            # E, F = white bg
            for c in [5, 6]:
                ws.Cells(r, c).Interior.Color = WHITE_RGB

            # G (Remarks) = left-aligned, white bg
            ws.Cells(r, 7).HorizontalAlignment = xlLeft
            ws.Cells(r, 7).Interior.Color = WHITE_RGB

            # Thin borders on all cells
            for c in range(1, 8):
                cell = ws.Cells(r, c)
                for edge in [7, 8, 9, 10]:  # left, top, bottom, right
                    cell.Borders(edge).LineStyle = xlThin
                    cell.Borders(edge).Color = 0xD0D0D0

        # Format totals row
        if totals_row:
            totals_range = ws.Range(f"A{totals_row}:G{totals_row}")
            totals_range.Interior.Color = LIGHT_TEAL_RGB
            totals_range.Font.Bold = True
            totals_range.Font.Size = 11
            totals_range.Font.Color = DARK_TEAL_RGB
            totals_range.HorizontalAlignment = xlCenter
            totals_range.VerticalAlignment = xlCenter

            # Thick border top and bottom
            totals_range.Borders(xlEdgeTop).LineStyle = 1
            totals_range.Borders(xlEdgeTop).Weight = xlMedium
            totals_range.Borders(xlEdgeTop).Color = DARK_TEAL_RGB
            totals_range.Borders(xlEdgeBottom).LineStyle = 1
            totals_range.Borders(xlEdgeBottom).Weight = xlMedium
            totals_range.Borders(xlEdgeBottom).Color = DARK_TEAL_RGB

        wb.Save()
        wb.Close(False)
    finally:
        if xl:
            xl.Quit()
        pythoncom.CoUninitialize()


def sync_weekly_report():
    """Sync hours and slab counts to the 'Daily Breakdown' sheet via win32com.

    Layout:
      Row 1: Title  |  Row 2: Headers  |  Rows 3+: Data  |  Last: WEEKLY TOTALS
      A=Day  B=Tech  C=Slabs  D=Hours  E=Pass-off  F=Crane  G=SHIFT REMARKS

    Uses win32com to write to the .xlsm file without corrupting macros/images/links.
    """
    start = time.time()
    config = load_config()
    excel_path = config.get('excel_path', '').strip().strip('"').strip("'")

    errors = []
    rows_updated = 0

    if not os.path.exists(excel_path):
        raise FileNotFoundError(
            f"Excel file not found: {excel_path}. "
            f"Check the path in Excel Sync settings."
        )

    # Back up BEFORE modifying
    try:
        _backup_excel(excel_path)
    except Exception as e:
        raise RuntimeError(
            f"Excel backup failed — sync aborted to protect your data. "
            f"Reason: {e}"
        )

    conn = get_connection()
    try:
        DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

        # Determine the current week range from config
        week_start, week_end = _get_week_range(config)
        week_start_str = week_start.strftime('%Y-%m-%d')
        week_end_str = week_end.strftime('%Y-%m-%d')

        # Pull shifts within the week range (plus buffer for night shifts)
        buffer_start = (week_start - timedelta(days=1)).strftime('%Y-%m-%d')
        buffer_end = (week_end + timedelta(days=1)).strftime('%Y-%m-%d')
        shift_rows = conn.execute("""
            SELECT s.date, s.started_at, so.operator, so.hours_override,
                   so.shift_id, so.clock_in
            FROM shift_operators so
            JOIN shifts s ON so.shift_id = s.id
            WHERE s.date >= ? AND s.date <= ?
              AND so.clock_out IS NOT NULL
        """, (buffer_start, buffer_end)).fetchall()

        # Aggregate by work_date + operator initials
        daily = defaultdict(lambda: defaultdict(lambda: {'hours': 0, 'slabs': 0, 'full_name': ''}))
        raw_shift_dates = set()

        for row in shift_rows:
            op_full = row['operator'] or ''
            if not op_full:
                continue

            raw_shift_dates.add(row['date'])
            work_date = _resolve_work_date(row['date'], row['clock_in'])

            if work_date < week_start_str or work_date > week_end_str:
                continue

            initials = _operator_to_initials(op_full)
            hours = float(row['hours_override']) if row['hours_override'] else 0

            slab_count = conn.execute(
                "SELECT COUNT(*) as cnt FROM repairs WHERE shift_id = ? AND operator = ?",
                (row['shift_id'], op_full)
            ).fetchone()['cnt']

            daily[work_date][initials]['hours'] += hours
            daily[work_date][initials]['slabs'] += slab_count
            daily[work_date][initials]['full_name'] = op_full

        # Get checklist status by date
        checklist_by_date = {}
        task_rows = conn.execute("""
            SELECT date, task_type FROM task_records
            WHERE date >= ? AND date <= ?
        """, (week_start_str, week_end_str)).fetchall()
        for tr in task_rows:
            d = tr['date']
            if d not in checklist_by_date:
                checklist_by_date[d] = {'duty': False, 'crane': False}
            if tr['task_type'] == 'dutyChecklist':
                checklist_by_date[d]['duty'] = True
            elif tr['task_type'] == 'craneInspection':
                checklist_by_date[d]['crane'] = True

        # Get shift remarks keyed by work_date
        remarks_by_date = defaultdict(list)
        if raw_shift_dates:
            date_list = sorted(raw_shift_dates)
            placeholders = ','.join(['?'] * len(date_list))
            remarks_rows = conn.execute(f"""
                SELECT s.date, so.clock_in, sr.operator, sr.remark
                FROM shift_remarks sr
                JOIN shifts s ON sr.shift_id = s.id
                LEFT JOIN shift_operators so ON so.shift_id = s.id AND so.operator = sr.operator
                WHERE s.date IN ({placeholders})
                ORDER BY sr.created_at
            """, date_list).fetchall()

            for rr in remarks_rows:
                remark_work_date = _resolve_work_date(rr['date'], rr['clock_in'])
                if remark_work_date < week_start_str or remark_work_date > week_end_str:
                    continue
                op_name = rr['operator'] or ''
                initials = _operator_to_initials(op_name) if op_name else ''
                remarks_by_date[remark_work_date].append(
                    f"{initials} - {rr['remark']}" if initials else rr['remark']
                )

        # === BUILD CELL UPDATES ===
        COL_DAY = 1      # A
        COL_TECH = 2     # B
        COL_SLABS = 3    # C
        COL_HOURS = 4    # D
        COL_PASSOFF = 5  # E
        COL_CRANE = 6    # F
        COL_REMARKS = 7  # G

        all_week_dates = [(week_start + timedelta(days=i)).strftime('%Y-%m-%d') for i in range(7)]
        active_dates = [d for d in all_week_dates if d in daily]

        cell_updates = []
        current_row = 3
        slab_data_rows = []
        hour_data_rows = []
        all_data_rows = set()

        for date_str in active_dates:
            dt = datetime.strptime(date_str, '%Y-%m-%d')
            day_label = f"{DAY_NAMES[dt.weekday()]} {str(dt.month).zfill(2)}/{str(dt.day).zfill(2)}"

            ops = sorted(daily[date_str].keys())
            day_start_row = current_row
            remarks_list = remarks_by_date.get(date_str, [])
            num_rows = max(len(ops), len(remarks_list), 1)

            for i in range(num_rows):
                if i < len(ops):
                    op_initials = ops[i]
                    data = daily[date_str][op_initials]
                    cell_updates.append((current_row, COL_TECH, op_initials))
                    if data['slabs'] > 0:
                        cell_updates.append((current_row, COL_SLABS, data['slabs']))
                    if data['hours'] > 0:
                        cell_updates.append((current_row, COL_HOURS, data['hours']))
                    slab_data_rows.append(current_row)
                    hour_data_rows.append(current_row)
                    rows_updated += 1

                if i == 0:
                    cl = checklist_by_date.get(date_str, {})
                    cell_updates.append((current_row, COL_PASSOFF, 'Yes' if cl.get('duty') else 'No'))
                    cell_updates.append((current_row, COL_CRANE, 'Yes' if cl.get('crane') else 'No'))

                if i < len(remarks_list):
                    cell_updates.append((current_row, COL_REMARKS, remarks_list[i]))

                all_data_rows.add(current_row)
                current_row += 1

            cell_updates.append((day_start_row, COL_DAY, day_label))

        # WEEKLY TOTALS row
        totals_row = current_row
        cell_updates.append((totals_row, COL_DAY, "WEEKLY TOTALS"))

        slab_col = get_column_letter(COL_SLABS)
        hour_col = get_column_letter(COL_HOURS)
        if slab_data_rows:
            refs = '+'.join(f"{slab_col}{r}" for r in slab_data_rows)
            cell_updates.append((totals_row, COL_SLABS, f"={refs}"))
        if hour_data_rows:
            refs = '+'.join(f"{hour_col}{r}" for r in hour_data_rows)
            cell_updates.append((totals_row, COL_HOURS, f"={refs}"))

        # Write via win32com — preserves macros, images, external links
        _win32_write_breakdown(
            excel_path, 'Daily Breakdown', cell_updates,
            clear_range='A3:G50',
            data_rows=all_data_rows,
            totals_row=totals_row
        )

    except Exception as e:
        errors.append(str(e))
    finally:
        duration_ms = int((time.time() - start) * 1000)
        error_str = '; '.join(errors) if errors else None
        try:
            conn.execute(
                "INSERT INTO excel_sync_log (direction, rows_pushed, rows_pulled, errors, duration_ms) "
                "VALUES (?, ?, ?, ?, ?)",
                ('weekly_report', rows_updated, 0, error_str, duration_ms)
            )
            conn.commit()
        except Exception:
            pass
        conn.close()

    duration_ms = int((time.time() - start) * 1000)
    return {
        'rows_updated': rows_updated,
        'errors': errors,
        'duration_ms': duration_ms,
    }


def reset_weekly_report():
    """Clear data rows in the 'Daily Breakdown' sheet (row 3+), preserving headers."""
    config = load_config()
    excel_path = config.get('excel_path', '').strip().strip('"').strip("'")

    if not os.path.exists(excel_path):
        raise FileNotFoundError(f"Excel file not found: {excel_path}.")

    try:
        _backup_excel(excel_path)
    except Exception as e:
        raise RuntimeError(f"Excel backup failed — reset aborted. Reason: {e}")

    # Clear via win32com
    _win32_write_breakdown(excel_path, 'Daily Breakdown', [], clear_range='A3:G50')
    return {'cleared': True}


# =====================================================
# COMMUNICATION LOG SYNC
# =====================================================

# Operator short code → full name mapping (best-effort)
_OP_CODE_MAP = {
    'SD': 'Sam', 'AX': 'Alex', 'BN': 'Ben', 'CH': 'Chris',
}

def _normalize_op_code(raw):
    """Convert Excel initials to a recognisable name."""
    if not raw:
        return 'Unknown'
    code = raw.strip().upper()
    return _OP_CODE_MAP.get(code, code)


def sync_comm_log():
    """Two-way sync between comm_log DB table and the Communication Log Excel file."""
    config = load_config()
    excel_path = config.get('comm_log_path', '')
    if not excel_path or not os.path.exists(excel_path):
        raise FileNotFoundError(
            f"Communication Log Excel not found. Set 'comm_log_path' in sync_config.json. Current: {excel_path!r}"
        )

    conn = get_connection()
    try:
        # --- Phase 1: Excel → DB (import new entries) ---
        wb = load_workbook(excel_path, data_only=True)
        ws = wb.active  # Sheet1

        # Build set of existing DB entries for dedup (date + operator + first 80 chars of message)
        existing_rows = conn.execute("SELECT posted_at, posted_by, message FROM comm_log").fetchall()
        existing_keys = set()
        for r in existing_rows:
            date_part = (r['posted_at'] or '')[:10]
            existing_keys.add((date_part, (r['posted_by'] or '').upper(), (r['message'] or '')[:80].strip().upper()))

        imported = 0
        current_date = None
        current_name = None

        for row_num in range(5, ws.max_row + 1):
            date_val = ws.cell(row=row_num, column=1).value
            name_val = ws.cell(row=row_num, column=2).value
            comment_val = ws.cell(row=row_num, column=3).value

            if not comment_val:
                continue
            comment = str(comment_val).strip()
            if not comment:
                continue

            # Handle continuation rows (no date/name = belongs to previous entry)
            if date_val is not None:
                if hasattr(date_val, 'strftime'):
                    current_date = date_val.strftime('%Y-%m-%d')
                else:
                    current_date = _parse_messy_date(str(date_val).strip())

            if name_val is not None:
                current_name = str(name_val).strip()

            if not current_date or not current_name:
                continue

            posted_by = _normalize_op_code(current_name)
            dedup_key = (current_date, posted_by.upper(), comment[:80].strip().upper())
            if dedup_key in existing_keys:
                continue

            # Insert
            conn.execute(
                "INSERT INTO comm_log (message, posted_by, posted_at) VALUES (?, ?, ? || ' 00:00')",
                (comment, posted_by, current_date)
            )
            existing_keys.add(dedup_key)
            imported += 1

        conn.commit()
        wb.close()

        # --- Phase 2: DB → Excel (push new app entries) ---
        # Reopen workbook for writing
        wb = load_workbook(excel_path)
        ws = wb.active

        # Find last used row in Excel
        last_row = ws.max_row
        while last_row > 4 and ws.cell(row=last_row, column=3).value is None:
            last_row -= 1

        # Get all DB entries that aren't already in Excel
        # Build set of Excel entries for dedup
        excel_keys = set()
        for row_num in range(5, last_row + 1):
            c = ws.cell(row=row_num, column=3).value
            if c:
                excel_keys.add(str(c).strip().upper()[:80])

        # Find app entries to push (those with shift_id, meaning they came from the app)
        db_entries = conn.execute(
            "SELECT * FROM comm_log WHERE shift_id IS NOT NULL ORDER BY posted_at"
        ).fetchall()

        pushed = 0
        for entry in db_entries:
            msg_key = (entry['message'] or '')[:80].strip().upper()
            if msg_key in excel_keys:
                continue

            last_row += 1
            # Parse date from posted_at
            date_str = (entry['posted_at'] or '')[:10]
            try:
                from datetime import datetime as _dt
                date_obj = _dt.strptime(date_str, '%Y-%m-%d')
                ws.cell(row=last_row, column=1, value=date_obj)
                ws.cell(row=last_row, column=1).number_format = 'YYYY-MM-DD'
            except Exception:
                ws.cell(row=last_row, column=1, value=date_str)

            # Get operator short code
            name = entry['posted_by'] or ''
            if '(' in name:
                short = name.split('(')[1].split(')')[0]
            else:
                short = name[:2].upper() if name else '??'
            ws.cell(row=last_row, column=2, value=short)
            ws.cell(row=last_row, column=3, value=entry['message'])
            excel_keys.add(msg_key)
            pushed += 1

        if pushed > 0:
            try:
                wb.save(excel_path)
            except PermissionError:
                wb.close()
                raise PermissionError(
                    "Could not save Excel file — it may be open. Close and try again."
                )

        wb.close()

        return {
            'imported_from_excel': imported,
            'pushed_to_excel': pushed,
        }
    finally:
        conn.close()


def get_last_sync():
    """Get most recent sync log entry."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM excel_sync_log ORDER BY synced_at DESC LIMIT 1"
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def fix_excel_numeric_types():
    """One-time fix: convert string-typed numeric cells to proper integers in the Repair Log."""
    config = load_config()
    excel_path = config.get('excel_path', '')
    if not excel_path or not os.path.exists(excel_path):
        raise FileNotFoundError(f"Excel file not found: {excel_path!r}")

    col_map = _build_col_map(config)
    header_row = config.get('header_row', 1)
    sheet_name = config.get('sheet_name', 'Repair Log')

    # Backup first
    _backup_excel(excel_path)

    wb = load_workbook(excel_path)
    ws = wb[sheet_name] if sheet_name in wb.sheetnames else wb.active

    numeric_fields = ('lot_number', 'slab_number', 'num_defects', 'num_missed_defects', 'thickness_mm')
    int_fields = ('lot_number', 'slab_number', 'num_defects', 'num_missed_defects')

    fixed = 0
    for row_num in range(header_row + 1, ws.max_row + 1):
        for db_field in numeric_fields:
            if db_field not in col_map:
                continue
            col_idx = col_map[db_field]
            cell = ws.cell(row=row_num, column=col_idx)
            val = cell.value
            if val is None:
                continue
            if isinstance(val, str):
                stripped = val.strip()
                if not stripped:
                    continue
                if db_field in int_fields:
                    try:
                        cell.value = int(float(stripped))
                        fixed += 1
                    except (ValueError, TypeError):
                        pass
                else:
                    try:
                        cell.value = float(stripped)
                        fixed += 1
                    except (ValueError, TypeError):
                        pass

    if fixed > 0:
        try:
            wb.save(excel_path)
        except PermissionError:
            wb.close()
            raise PermissionError("Could not save — Excel file may be open. Close it and try again.")

    wb.close()
    return {'fixed_cells': fixed}


def sync_maintenance(mode='two_way'):
    """Sync maintenance log between HEATER.xlsx and DB.

    mode: 'import' (Excel → DB only), 'two_way' (import + push new DB entries back)
    HEATER.xlsx has two sheets:
      - 'HEATERS & PANELS': cols A-J (Issue Date, Panel, Zone, Heater, Issue, WO#, Date Submitted, Date Completed, Resolved Notes, Init)
      - 'OTHER ISSUES': cols A-H (Issue Date, Asset, Issue, WO#, Date Submitted, Date Completed, Resolved Notes, Init)
    """
    start = time.time()
    config = load_config()
    heater_path = config.get('heater_path', '').strip().strip('"').strip("'")

    if not heater_path or not os.path.exists(heater_path):
        raise FileNotFoundError(
            f"Heater Excel file not found: {heater_path}. "
            f"Set the path in Settings > Excel Sync."
        )

    try:
        _backup_excel(heater_path)
    except Exception as e:
        raise RuntimeError(f"Backup failed — sync aborted. Reason: {e}")

    try:
        wb = load_workbook(heater_path, data_only=False)
    except PermissionError:
        raise PermissionError("Cannot open file — it may be open in Excel. Close it and try again.")

    conn = get_connection()
    imported = 0
    pushed = 0
    errors = []

    try:
        # === IMPORT from Excel → DB ===
        # Get existing issue fingerprints to avoid duplicates
        existing = conn.execute("SELECT issue_date, issue, issue_type FROM maintenance_log").fetchall()
        existing_keys = set()
        for row in existing:
            existing_keys.add((row['issue_date'] or '', (row['issue'] or '').strip().lower(), row['issue_type']))

        def _safe_date(val):
            if val is None:
                return None
            if isinstance(val, datetime):
                return val.strftime('%Y-%m-%d')
            s = str(val).strip()
            if s.lower() in ('n/a', 'na', '-', ''):
                return None
            try:
                return datetime.strptime(s, '%Y-%m-%d').strftime('%Y-%m-%d')
            except ValueError:
                pass
            for fmt in ('%m/%d/%Y', '%d/%m/%Y', '%Y/%m/%d'):
                try:
                    return datetime.strptime(s, fmt).strftime('%Y-%m-%d')
                except ValueError:
                    pass
            return s

        # Sheet 1: HEATERS & PANELS
        if 'HEATERS & PANELS' in wb.sheetnames:
            ws = wb['HEATERS & PANELS']
            for r in range(3, ws.max_row + 1):
                issue_date = _safe_date(ws.cell(row=r, column=1).value)
                issue = _safe_str(ws.cell(row=r, column=5).value)
                if not issue:
                    continue
                key = (issue_date or '', issue.strip().lower(), 'heater')
                if key in existing_keys:
                    continue

                # Parse panel/zone — some rows use "2/Z6" format in panel col
                panel_raw = _safe_str(ws.cell(row=r, column=2).value)
                zone_raw = _safe_str(ws.cell(row=r, column=3).value)
                panel = panel_raw
                zone = zone_raw
                if panel_raw and '/' in panel_raw:
                    parts = panel_raw.split('/')
                    panel = parts[0].strip()
                    z_part = parts[1].strip().upper().replace('Z', '')
                    if z_part:
                        zone = z_part

                heater = _safe_str(ws.cell(row=r, column=4).value)
                if heater and heater.lower() in ('good', 'none', ''):
                    heater = None

                wo = _safe_str(ws.cell(row=r, column=6).value)
                if wo and wo.lower() in ('na', 'n/a'):
                    wo = None
                submitted = _safe_date(ws.cell(row=r, column=7).value)
                completed = _safe_date(ws.cell(row=r, column=8).value)
                notes = _safe_str(ws.cell(row=r, column=9).value)
                init = _safe_str(ws.cell(row=r, column=10).value)

                conn.execute(
                    """INSERT INTO maintenance_log
                       (issue_type, issue_date, panel, zone, heater, asset, issue,
                        work_order, date_submitted, date_completed, resolved_notes, logged_by, completed_by)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    ('heater', issue_date or '', panel, zone, heater, None, issue,
                     wo, submitted, completed, notes, init or '', init if completed else None)
                )
                imported += 1
                existing_keys.add(key)

        # Sheet 2: OTHER ISSUES
        if 'OTHER ISSUES' in wb.sheetnames:
            ws = wb['OTHER ISSUES']
            for r in range(3, ws.max_row + 1):
                issue_date = _safe_date(ws.cell(row=r, column=1).value)
                asset = _safe_str(ws.cell(row=r, column=2).value)
                issue = _safe_str(ws.cell(row=r, column=3).value)
                if not issue and not asset:
                    continue
                if not issue:
                    issue = asset or 'Unspecified'
                key = (issue_date or '', issue.strip().lower(), 'other')
                if key in existing_keys:
                    continue

                wo = _safe_str(ws.cell(row=r, column=4).value)
                submitted = _safe_date(ws.cell(row=r, column=5).value)
                completed = _safe_date(ws.cell(row=r, column=6).value)
                notes = _safe_str(ws.cell(row=r, column=7).value)
                init = _safe_str(ws.cell(row=r, column=8).value)

                conn.execute(
                    """INSERT INTO maintenance_log
                       (issue_type, issue_date, panel, zone, heater, asset, issue,
                        work_order, date_submitted, date_completed, resolved_notes, logged_by, completed_by)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    ('other', issue_date or '', None, None, None, asset, issue,
                     wo, submitted, completed, notes, init or '', init if completed else None)
                )
                imported += 1
                existing_keys.add(key)

        conn.commit()

        # === PUSH from DB → Excel (two_way mode only) ===
        if mode == 'two_way':
            # Push DB entries not in Excel back to the sheets via win32com
            try:
                _push_maintenance_to_excel(heater_path, conn)
            except Exception as e:
                errors.append(f"Push to Excel: {e}")

        wb.close()
        wb = None

    except Exception as e:
        errors.append(str(e))
    finally:
        if wb:
            wb.close()
        duration_ms = int((time.time() - start) * 1000)
        try:
            conn.execute(
                "INSERT INTO excel_sync_log (direction, rows_pushed, rows_pulled, errors, duration_ms) "
                "VALUES (?, ?, ?, ?, ?)",
                ('maintenance', pushed, imported, '; '.join(errors) if errors else None, duration_ms)
            )
            conn.commit()
        except Exception:
            pass
        conn.close()

    return {
        'imported': imported,
        'pushed': pushed,
        'errors': errors,
        'duration_ms': int((time.time() - start) * 1000),
    }


def _push_maintenance_to_excel(heater_path, conn):
    """Push new DB maintenance entries to HEATER.xlsx via win32com."""
    import pythoncom
    import win32com.client

    # Read existing Excel fingerprints via openpyxl (read-only, no save)
    wb_read = load_workbook(heater_path, data_only=True, read_only=True)
    excel_keys = set()

    def _date_str(val):
        if val is None:
            return ''
        if isinstance(val, datetime):
            return val.strftime('%Y-%m-%d')
        return str(val).strip()

    if 'HEATERS & PANELS' in wb_read.sheetnames:
        ws = wb_read['HEATERS & PANELS']
        for r in ws.iter_rows(min_row=3, values_only=True):
            if r[4]:  # issue col E
                excel_keys.add((_date_str(r[0]), str(r[4]).strip().lower(), 'heater'))

    if 'OTHER ISSUES' in wb_read.sheetnames:
        ws = wb_read['OTHER ISSUES']
        for r in ws.iter_rows(min_row=3, values_only=True):
            if r[2]:  # issue col C
                excel_keys.add((_date_str(r[0]), str(r[2]).strip().lower(), 'other'))

    wb_read.close()

    # Find DB entries not in Excel
    all_db = conn.execute("SELECT * FROM maintenance_log ORDER BY issue_date").fetchall()
    heater_new = []
    other_new = []
    for row in all_db:
        key = (row['issue_date'] or '', (row['issue'] or '').strip().lower(), row['issue_type'])
        if key in excel_keys:
            continue
        if row['issue_type'] == 'heater':
            heater_new.append(row)
        else:
            other_new.append(row)

    if not heater_new and not other_new:
        return

    # Write via win32com
    pythoncom.CoInitialize()
    xl = None
    try:
        xl = win32com.client.Dispatch('Excel.Application')
        xl.Visible = False
        xl.DisplayAlerts = False
        wb = xl.Workbooks.Open(os.path.abspath(heater_path))

        if heater_new and 'HEATERS & PANELS' in [wb.Sheets(i+1).Name for i in range(wb.Sheets.Count)]:
            ws = wb.Sheets('HEATERS & PANELS')
            last_row = ws.Cells(ws.Rows.Count, 1).End(-4162).Row  # xlUp
            if last_row < 2:
                last_row = 2
            for i, row in enumerate(heater_new):
                r = last_row + 1 + i
                ws.Cells(r, 1).Value = row['issue_date'] or ''
                ws.Cells(r, 2).Value = row['panel'] or ''
                ws.Cells(r, 3).Value = row['zone'] or ''
                ws.Cells(r, 4).Value = row['heater'] or ''
                ws.Cells(r, 5).Value = row['issue'] or ''
                ws.Cells(r, 6).Value = row['work_order'] or ''
                ws.Cells(r, 7).Value = row['date_submitted'] or ''
                ws.Cells(r, 8).Value = row['date_completed'] or ''
                ws.Cells(r, 9).Value = row['resolved_notes'] or ''
                ws.Cells(r, 10).Value = row['logged_by'] or ''

        if other_new and 'OTHER ISSUES' in [wb.Sheets(i+1).Name for i in range(wb.Sheets.Count)]:
            ws = wb.Sheets('OTHER ISSUES')
            last_row = ws.Cells(ws.Rows.Count, 1).End(-4162).Row
            if last_row < 2:
                last_row = 2
            for i, row in enumerate(other_new):
                r = last_row + 1 + i
                ws.Cells(r, 1).Value = row['issue_date'] or ''
                ws.Cells(r, 2).Value = row['asset'] or ''
                ws.Cells(r, 3).Value = row['issue'] or ''
                ws.Cells(r, 4).Value = row['work_order'] or ''
                ws.Cells(r, 5).Value = row['date_submitted'] or ''
                ws.Cells(r, 6).Value = row['date_completed'] or ''
                ws.Cells(r, 7).Value = row['resolved_notes'] or ''
                ws.Cells(r, 8).Value = row['logged_by'] or ''

        wb.Save()
        wb.Close(False)
    finally:
        if xl:
            xl.Quit()
        pythoncom.CoUninitialize()


def reset_and_import(sync_type):
    """Wipe DB records for a sync type and reimport from Excel.

    sync_type: 'repairs', 'comm_log', 'maintenance', 'weekly_report'
    """
    conn = get_connection()
    try:
        if sync_type == 'repairs':
            conn.execute("DELETE FROM repairs")
            conn.execute("DELETE FROM excel_sync_log WHERE direction IN ('push', 'pull', 'initial_import')")
            conn.commit()
            conn.close()
            return run_sync()

        elif sync_type == 'comm_log':
            conn.execute("DELETE FROM comm_log")
            conn.commit()
            conn.close()
            from .excel_sync import sync_comm_log
            return sync_comm_log()

        elif sync_type == 'maintenance':
            conn.execute("DELETE FROM maintenance_log")
            conn.commit()
            conn.close()
            return sync_maintenance(mode='import')

        elif sync_type == 'weekly_report':
            # Reset just clears and rewrites
            conn.close()
            reset_weekly_report()
            return sync_weekly_report()

        else:
            conn.close()
            raise ValueError(f"Unknown sync type: {sync_type}")
    except Exception:
        conn.close()
        raise
