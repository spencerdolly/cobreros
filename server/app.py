from flask import Flask, jsonify, request, send_from_directory, send_file
import os
import traceback
import threading

from .database import get_connection, init_db

STATIC_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'static')

# Load backup retention config
import json as _json
_config_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'sync_config.json')
try:
    with open(_config_path) as _f:
        _app_config = _json.load(_f)
except Exception:
    _app_config = {}
BACKUP_RETENTION_DAYS = _app_config.get('backup_retention_days', 30)


MAX_BACKUPS = 8

def _cleanup_old_backups(backup_dir):
    """Keep only the newest MAX_BACKUPS backup files."""
    try:
        files = sorted(
            [os.path.join(backup_dir, f) for f in os.listdir(backup_dir) if f.endswith('.db')],
            key=os.path.getmtime, reverse=True
        )
        for old in files[MAX_BACKUPS:]:
            os.remove(old)
    except Exception:
        pass


def create_app():
    app = Flask(__name__, static_folder=STATIC_DIR, static_url_path='/static')
    app.config['JSON_SORT_KEYS'] = False

    init_db()

    # Pre-load EasyOCR model in background so first scan is fast
    try:
        from .label_scan import preload_ocr
        preload_ocr()
    except Exception:
        pass

    # --- Static file serving ---

    @app.route('/')
    def index():
        return send_from_directory(STATIC_DIR, 'index.html')

    @app.route('/favicon.ico')
    def favicon():
        return send_from_directory(STATIC_DIR, 'favicon.ico', mimetype='image/x-icon')

    @app.route('/manifest.json')
    def manifest():
        return send_from_directory(STATIC_DIR, 'manifest.json', mimetype='application/manifest+json')

    # --- Health check ---

    @app.route('/api/health')
    def health():
        return jsonify({'status': 'ok'})

    # =====================================================
    # SHIFT ENDPOINTS
    # =====================================================

    @app.route('/api/shifts', methods=['POST'])
    def create_shift():
        data = request.get_json()
        conn = get_connection()
        try:
            # Check for existing active shift
            active = conn.execute("SELECT id FROM shifts WHERE is_active = 1").fetchone()
            if active:
                return jsonify({'error': 'A shift is already active. End it before starting a new one.'}), 400

            date = data.get('date')
            operators = data.get('operators', [])
            if not date:
                return jsonify({'error': 'Date is required'}), 400
            if not operators:
                return jsonify({'error': 'At least one operator is required'}), 400

            cursor = conn.execute(
                "INSERT INTO shifts (date) VALUES (?)",
                (date,)
            )
            shift_id = cursor.lastrowid

            for op in operators:
                conn.execute(
                    "INSERT INTO shift_operators (shift_id, operator) VALUES (?, ?)",
                    (shift_id, op)
                )

            conn.commit()
            return jsonify(_get_shift_detail(conn, shift_id)), 201
        finally:
            conn.close()

    @app.route('/api/shifts/active')
    def get_active_shift():
        conn = get_connection()
        try:
            shift = conn.execute("SELECT id, started_at FROM shifts WHERE is_active = 1 ORDER BY id DESC LIMIT 1").fetchone()
            if not shift:
                return jsonify(None)

            # Auto-close stale shifts: active > 24h with no clocked-in operators
            if shift['started_at']:
                age = conn.execute(
                    "SELECT (julianday(datetime('now', 'localtime')) - julianday(?)) * 24 as hours",
                    (shift['started_at'],)
                ).fetchone()
                if age and age['hours'] and age['hours'] > 24:
                    clocked_in = conn.execute(
                        "SELECT COUNT(*) as cnt FROM shift_operators WHERE shift_id = ? AND clock_out IS NULL",
                        (shift['id'],)
                    ).fetchone()['cnt']
                    if clocked_in == 0:
                        conn.execute(
                            "UPDATE shifts SET is_active = 0, ended_at = datetime('now', 'localtime') WHERE id = ?",
                            (shift['id'],)
                        )
                        conn.commit()
                        return jsonify(None)

            return jsonify(_get_shift_detail(conn, shift['id']))
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/operators', methods=['POST'])
    def add_shift_operator(shift_id):
        data = request.get_json()
        conn = get_connection()
        try:
            shift = conn.execute("SELECT id, is_active FROM shifts WHERE id = ?", (shift_id,)).fetchone()
            if not shift:
                return jsonify({'error': 'Shift not found'}), 404
            if not shift['is_active']:
                return jsonify({'error': 'Shift is not active'}), 400

            operator = data.get('operator')
            if not operator:
                return jsonify({'error': 'Operator name is required'}), 400

            conn.execute(
                "INSERT INTO shift_operators (shift_id, operator) VALUES (?, ?)",
                (shift_id, operator)
            )
            conn.commit()
            return jsonify(_get_shift_detail(conn, shift_id)), 201
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/operators/<int:op_id>/clockout', methods=['PUT'])
    def clockout_operator(shift_id, op_id):
        data = request.get_json(silent=True) or {}
        hours = data.get('hours_worked')
        conn = get_connection()
        try:
            updates = ["clock_out = datetime('now', 'localtime')"]
            params = []
            if hours is not None:
                updates.append("hours_override = ?")
                params.append(float(hours))
            params.extend([op_id, shift_id])
            conn.execute(
                f"UPDATE shift_operators SET {', '.join(updates)} WHERE id = ? AND shift_id = ?",
                params
            )
            conn.commit()
            return jsonify(_get_shift_detail(conn, shift_id))
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/operators/<int:op_id>', methods=['PUT'])
    def override_operator(shift_id, op_id):
        data = request.get_json()
        conn = get_connection()
        try:
            updates = []
            params = []
            if 'hours_override' in data:
                updates.append("hours_override = ?")
                params.append(data['hours_override'])
            if 'slabs_override' in data:
                updates.append("slabs_override = ?")
                params.append(data['slabs_override'])
            if updates:
                params.extend([op_id, shift_id])
                conn.execute(
                    f"UPDATE shift_operators SET {', '.join(updates)} WHERE id = ? AND shift_id = ?",
                    params
                )
                conn.commit()
            return jsonify(_get_shift_detail(conn, shift_id))
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/end', methods=['PUT'])
    def end_shift(shift_id):
        conn = get_connection()
        try:
            # Auto clock-out remaining operators
            conn.execute(
                "UPDATE shift_operators SET clock_out = datetime('now', 'localtime') WHERE shift_id = ? AND clock_out IS NULL",
                (shift_id,)
            )
            conn.execute(
                "UPDATE shifts SET is_active = 0, ended_at = datetime('now', 'localtime') WHERE id = ?",
                (shift_id,)
            )
            conn.commit()
            return jsonify(_get_shift_detail(conn, shift_id))
        finally:
            conn.close()

    def _get_shift_detail(conn, shift_id):
        shift = conn.execute("SELECT * FROM shifts WHERE id = ?", (shift_id,)).fetchone()
        if not shift:
            return None
        operators = conn.execute(
            "SELECT * FROM shift_operators WHERE shift_id = ?", (shift_id,)
        ).fetchall()

        # Count slabs for this shift
        slab_count = conn.execute(
            "SELECT COUNT(*) as cnt FROM repairs WHERE shift_id = ?", (shift_id,)
        ).fetchone()['cnt']

        op_list = []
        for op in operators:
            # Calculate hours
            hours = op['hours_override']
            if hours is None and op['clock_in'] and op['clock_out']:
                h = conn.execute(
                    "SELECT (julianday(?) - julianday(?)) * 24 as hours",
                    (op['clock_out'], op['clock_in'])
                ).fetchone()
                hours = round(h['hours'], 2) if h else None

            # Count slabs by this operator in this shift
            op_slabs = op['slabs_override']
            if op_slabs is None:
                op_slabs = conn.execute(
                    "SELECT COUNT(*) as cnt FROM repairs WHERE shift_id = ? AND operator = ?",
                    (shift_id, op['operator'])
                ).fetchone()['cnt']

            op_list.append({
                'id': op['id'],
                'operator': op['operator'],
                'clock_in': op['clock_in'],
                'clock_out': op['clock_out'],
                'hours': hours,
                'slabs': op_slabs,
                'hours_override': op['hours_override'],
                'slabs_override': op['slabs_override'],
            })

        return {
            'id': shift['id'],
            'date': shift['date'],
            'started_at': shift['started_at'],
            'ended_at': shift['ended_at'],
            'is_active': bool(shift['is_active']),
            'operators': op_list,
            'total_slabs': slab_count,
        }

    # =====================================================
    # SHIFT REMARKS
    # =====================================================

    @app.route('/api/shifts/<int:shift_id>/remarks', methods=['GET'])
    def list_shift_remarks(shift_id):
        conn = get_connection()
        try:
            rows = conn.execute(
                "SELECT * FROM shift_remarks WHERE shift_id = ? ORDER BY created_at",
                (shift_id,)
            ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/remarks', methods=['POST'])
    def add_shift_remark(shift_id):
        data = request.get_json()
        remark = (data.get('remark') or '').strip()
        operator = data.get('operator', '')
        date = data.get('date', '')
        if not remark:
            return jsonify({'error': 'Remark text is required'}), 400
        conn = get_connection()
        try:
            cursor = conn.execute(
                "INSERT INTO shift_remarks (shift_id, operator, date, remark) VALUES (?, ?, ?, ?)",
                (shift_id, operator, date, remark)
            )
            conn.commit()
            row = conn.execute("SELECT * FROM shift_remarks WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return jsonify(dict(row)), 201
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/remarks/<int:remark_id>', methods=['DELETE'])
    def delete_shift_remark(shift_id, remark_id):
        conn = get_connection()
        try:
            conn.execute("DELETE FROM shift_remarks WHERE id = ? AND shift_id = ?", (remark_id, shift_id))
            conn.commit()
            return '', 204
        finally:
            conn.close()

    # =====================================================
    # REPAIR ENDPOINTS
    # =====================================================

    @app.route('/api/repairs', methods=['POST'])
    def create_repair():
        data = request.get_json()
        conn = get_connection()
        try:
            # Auto-add colour to colours table
            colour = data.get('colour')
            if colour:
                conn.execute("INSERT OR IGNORE INTO colours (name) VALUES (?)", (colour,))

            fields = [
                'repair_date', 'line', 'lot_number', 'slab_number', 'colour',
                'thickness_mm', 'date_sent_to_repair', 'num_defects',
                'num_missed_defects', 'defect_type_1', 'defect_type_2',
                'defect_type_3', 'defect_locations', 'remarks', 'operator',
                'is_double_repair', 'previous_repair_id', 'shift_id',
                'barcode_raw', 'offline_id', 'grade', 'ofd_type', 'repair_count',
                'slab_flipped'
            ]
            values = {f: data.get(f) for f in fields if data.get(f) is not None}

            cols = ', '.join(values.keys())
            placeholders = ', '.join(['?'] * len(values))
            cursor = conn.execute(
                f"INSERT INTO repairs ({cols}) VALUES ({placeholders})",
                list(values.values())
            )
            conn.commit()
            repair_id = cursor.lastrowid
            repair = conn.execute("SELECT * FROM repairs WHERE id = ?", (repair_id,)).fetchone()

            # Auto-sync to Excel if enabled
            _try_auto_sync()

            return jsonify(dict(repair)), 201
        finally:
            conn.close()

    @app.route('/api/repairs/<int:repair_id>', methods=['GET', 'DELETE', 'PUT'])
    def repair_detail(repair_id):
        if request.method == 'GET':
            conn = get_connection()
            try:
                repair = conn.execute("SELECT * FROM repairs WHERE id = ?", (repair_id,)).fetchone()
                if not repair:
                    return jsonify({'error': 'Not found'}), 404
                return jsonify(dict(repair))
            finally:
                conn.close()

        if request.method == 'DELETE':
            conn = get_connection()
            try:
                repair = conn.execute("SELECT id FROM repairs WHERE id = ?", (repair_id,)).fetchone()
                if not repair:
                    return jsonify({'error': 'Not found'}), 404
                conn.execute("DELETE FROM repairs WHERE id = ?", (repair_id,))
                conn.commit()
                return '', 204
            finally:
                conn.close()

        # PUT — update
        return _update_repair(repair_id)

    def _update_repair(repair_id):
        data = request.get_json()
        conn = get_connection()
        try:
            old = conn.execute("SELECT * FROM repairs WHERE id = ?", (repair_id,)).fetchone()
            if not old:
                return jsonify({'error': 'Not found'}), 404

            edited_by = data.pop('edited_by', None)
            edit_reason = data.pop('edit_reason', None)
            old_dict = dict(old)

            updates = []
            params = []
            for key, new_val in data.items():
                if key in old_dict and str(old_dict[key]) != str(new_val):
                    # Log the edit
                    conn.execute(
                        "INSERT INTO edit_log (table_name, record_id, field_name, old_value, new_value, edited_by, reason) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        ('repairs', repair_id, key, str(old_dict[key]) if old_dict[key] is not None else None, str(new_val), edited_by, edit_reason)
                    )
                    updates.append(f"{key} = ?")
                    params.append(new_val)

            if updates:
                updates.append("updated_at = datetime('now', 'localtime')")
                params.append(repair_id)
                conn.execute(
                    f"UPDATE repairs SET {', '.join(updates)} WHERE id = ?",
                    params
                )
                conn.commit()

            # Auto-add colour
            colour = data.get('colour')
            if colour:
                conn.execute("INSERT OR IGNORE INTO colours (name) VALUES (?)", (colour,))
                conn.commit()

            repair = conn.execute("SELECT * FROM repairs WHERE id = ?", (repair_id,)).fetchone()

            # Auto-sync to Excel if enabled
            _try_auto_sync()

            return jsonify(dict(repair))
        finally:
            conn.close()

    @app.route('/api/repairs')
    def list_repairs():
        conn = get_connection()
        try:
            conditions = []
            params = []

            date_from = request.args.get('date_from')
            date_to = request.args.get('date_to')
            operator = request.args.get('operator')
            search = request.args.get('search')
            shift_id = request.args.get('shift_id')
            colour = request.args.get('colour')
            limit = request.args.get('limit')

            if date_from:
                conditions.append("repair_date >= ?")
                params.append(date_from)
            if date_to:
                conditions.append("repair_date <= ?")
                params.append(date_to)
            if operator:
                conditions.append("operator = ?")
                params.append(operator)
            if shift_id:
                conditions.append("shift_id = ?")
                params.append(shift_id)
            if colour:
                conditions.append("colour = ?")
                params.append(colour)
            if search:
                conditions.append("(lot_number LIKE ? OR slab_number LIKE ? OR colour LIKE ? OR operator LIKE ?)")
                s = f"%{search}%"
                params.extend([s, s, s, s])

            where = (" WHERE " + " AND ".join(conditions)) if conditions else ""
            limit_clause = f" LIMIT {int(limit)}" if limit else ""
            rows = conn.execute(
                f"SELECT * FROM repairs{where} ORDER BY created_at DESC{limit_clause}",
                params
            ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/repairs/operators')
    def repair_operators():
        date_from = request.args.get('date_from')
        date_to = request.args.get('date_to')
        conn = get_connection()
        try:
            conditions = ["operator IS NOT NULL AND operator != ''"]
            params = []
            if date_from:
                conditions.append("repair_date >= ?")
                params.append(date_from)
            if date_to:
                conditions.append("repair_date <= ?")
                params.append(date_to)
            where = " WHERE " + " AND ".join(conditions)
            rows = conn.execute(
                f"SELECT DISTINCT operator FROM repairs{where} ORDER BY operator",
                params
            ).fetchall()
            return jsonify([r['operator'] for r in rows])
        finally:
            conn.close()

    @app.route('/api/repairs/lots')
    def repair_lots():
        """Get distinct lot numbers for a given colour, recent (last 7 days) first."""
        colour = request.args.get('colour')
        conn = get_connection()
        try:
            if colour:
                rows = conn.execute(
                    "SELECT DISTINCT lot_number FROM repairs "
                    "WHERE colour = ? AND lot_number IS NOT NULL "
                    "AND created_at >= datetime('now', '-7 days') "
                    "ORDER BY id DESC",
                    (colour,)
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT DISTINCT lot_number FROM repairs "
                    "WHERE lot_number IS NOT NULL "
                    "AND created_at >= datetime('now', '-7 days') "
                    "ORDER BY id DESC LIMIT 20"
                ).fetchall()
            return jsonify([r['lot_number'] for r in rows])
        finally:
            conn.close()

    @app.route('/api/repairs/check-duplicate')
    def check_duplicate_repair():
        lot = request.args.get('lot_number')
        slab = request.args.get('slab_number')
        if not lot or not slab:
            return jsonify(None)
        conn = get_connection()
        try:
            row = conn.execute(
                "SELECT * FROM repairs WHERE lot_number = ? AND slab_number = ? ORDER BY created_at DESC LIMIT 1",
                (lot, slab)
            ).fetchone()
            if row:
                return jsonify(dict(row))
            return jsonify(None)
        finally:
            conn.close()

    # =====================================================
    # COLOUR AUTOCOMPLETE
    # =====================================================

    @app.route('/api/colours')
    def list_colours():
        q = request.args.get('q', '')
        conn = get_connection()
        try:
            if q:
                rows = conn.execute(
                    "SELECT name FROM colours WHERE name LIKE ? ORDER BY name LIMIT 20",
                    (f"%{q}%",)
                ).fetchall()
            else:
                rows = conn.execute("SELECT name FROM colours ORDER BY name").fetchall()
            return jsonify([r['name'] for r in rows])
        finally:
            conn.close()

    @app.route('/api/colours', methods=['POST'])
    def add_colour():
        data = request.get_json()
        name = (data.get('name') or '').strip()
        if not name:
            return jsonify({'error': 'Name required'}), 400
        conn = get_connection()
        try:
            conn.execute("INSERT OR IGNORE INTO colours (name) VALUES (?)", (name,))
            conn.commit()
            return jsonify({'name': name}), 201
        finally:
            conn.close()

    @app.route('/api/colours/<path:name>', methods=['DELETE'])
    def delete_colour(name):
        conn = get_connection()
        try:
            conn.execute("DELETE FROM colours WHERE name = ?", (name,))
            conn.commit()
            return '', 204
        finally:
            conn.close()

    # =====================================================
    # OPERATOR ROSTER
    # =====================================================

    @app.route('/api/operators')
    def list_operators():
        conn = get_connection()
        try:
            rows = conn.execute(
                "SELECT * FROM operators WHERE is_active = 1 ORDER BY name"
            ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/operators', methods=['POST'])
    def create_operator():
        data = request.get_json()
        name = data.get('name', '').strip()
        short_code = data.get('short_code', '').strip()
        if not name or not short_code:
            return jsonify({'error': 'Name and short code are required'}), 400
        conn = get_connection()
        try:
            cursor = conn.execute(
                "INSERT INTO operators (name, short_code) VALUES (?, ?)",
                (name, short_code)
            )
            conn.commit()
            row = conn.execute("SELECT * FROM operators WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return jsonify(dict(row)), 201
        finally:
            conn.close()

    @app.route('/api/operators/<int:op_id>', methods=['DELETE'])
    def delete_operator(op_id):
        conn = get_connection()
        try:
            conn.execute("UPDATE operators SET is_active = 0 WHERE id = ?", (op_id,))
            conn.commit()
            return jsonify({'ok': True})
        finally:
            conn.close()

    # =====================================================
    # UNREPAIRABLE SLABS
    # =====================================================

    @app.route('/api/unrepairable', methods=['POST'])
    def create_unrepairable():
        data = request.get_json()
        conn = get_connection()
        try:
            fields = [
                'date', 'line', 'lot_number', 'slab_number', 'colour',
                'reason', 'reason_other', 'assessed_by', 'shift_id',
                'barcode_raw', 'offline_id'
            ]
            values = {f: data.get(f) for f in fields if data.get(f) is not None}

            cols = ', '.join(values.keys())
            placeholders = ', '.join(['?'] * len(values))
            cursor = conn.execute(
                f"INSERT INTO unrepairable_slabs ({cols}) VALUES ({placeholders})",
                list(values.values())
            )
            conn.commit()
            row = conn.execute("SELECT * FROM unrepairable_slabs WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return jsonify(dict(row)), 201
        finally:
            conn.close()

    @app.route('/api/unrepairable')
    def list_unrepairable():
        conn = get_connection()
        try:
            conditions = []
            params = []
            date_from = request.args.get('date_from')
            date_to = request.args.get('date_to')
            shift_id = request.args.get('shift_id')
            if date_from:
                conditions.append("date >= ?")
                params.append(date_from)
            if date_to:
                conditions.append("date <= ?")
                params.append(date_to)
            if shift_id:
                conditions.append("shift_id = ?")
                params.append(shift_id)
            where = (" WHERE " + " AND ".join(conditions)) if conditions else ""
            rows = conn.execute(
                f"SELECT * FROM unrepairable_slabs{where} ORDER BY created_at DESC",
                params
            ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/unrepairable/<int:item_id>', methods=['DELETE'])
    def delete_unrepairable(item_id):
        conn = get_connection()
        try:
            row = conn.execute("SELECT id FROM unrepairable_slabs WHERE id = ?", (item_id,)).fetchone()
            if not row:
                return jsonify({'error': 'Not found'}), 404
            conn.execute("DELETE FROM unrepairable_slabs WHERE id = ?", (item_id,))
            conn.commit()
            return '', 204
        finally:
            conn.close()

    @app.route('/api/unrepairable/<int:item_id>', methods=['PUT'])
    def update_unrepairable(item_id):
        data = request.get_json()
        conn = get_connection()
        try:
            old = conn.execute("SELECT * FROM unrepairable_slabs WHERE id = ?", (item_id,)).fetchone()
            if not old:
                return jsonify({'error': 'Not found'}), 404

            edited_by = data.pop('edited_by', None)
            edit_reason = data.pop('edit_reason', None)
            old_dict = dict(old)

            updates = []
            params = []
            for key, new_val in data.items():
                if key in old_dict and str(old_dict[key]) != str(new_val):
                    conn.execute(
                        "INSERT INTO edit_log (table_name, record_id, field_name, old_value, new_value, edited_by, reason) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        ('unrepairable_slabs', item_id, key, str(old_dict[key]) if old_dict[key] is not None else None, str(new_val), edited_by, edit_reason)
                    )
                    updates.append(f"{key} = ?")
                    params.append(new_val)

            if updates:
                updates.append("updated_at = datetime('now', 'localtime')")
                params.append(item_id)
                conn.execute(
                    f"UPDATE unrepairable_slabs SET {', '.join(updates)} WHERE id = ?",
                    params
                )
                conn.commit()

            row = conn.execute("SELECT * FROM unrepairable_slabs WHERE id = ?", (item_id,)).fetchone()
            return jsonify(dict(row))
        finally:
            conn.close()

    # =====================================================
    # EDIT LOG
    # =====================================================

    @app.route('/api/edit-log')
    def get_edit_log():
        table = request.args.get('table')
        record_id = request.args.get('record_id')
        conn = get_connection()
        try:
            if table and record_id:
                rows = conn.execute(
                    "SELECT * FROM edit_log WHERE table_name = ? AND record_id = ? ORDER BY edited_at DESC",
                    (table, record_id)
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM edit_log ORDER BY edited_at DESC LIMIT 100").fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    # =====================================================
    # SYNC (offline batch)
    # =====================================================

    @app.route('/api/sync', methods=['POST'])
    def sync_offline():
        data = request.get_json()
        results = []
        conn = get_connection()
        try:
            for item in data.get('items', []):
                item_type = item.get('type')
                payload = item.get('data', {})
                offline_id = payload.get('offline_id')

                if item_type == 'repair':
                    # Check if already synced by offline_id
                    if offline_id:
                        existing = conn.execute(
                            "SELECT id FROM repairs WHERE offline_id = ?", (offline_id,)
                        ).fetchone()
                        if existing:
                            results.append({'offline_id': offline_id, 'id': existing['id'], 'status': 'duplicate'})
                            continue

                    colour = payload.get('colour')
                    if colour:
                        conn.execute("INSERT OR IGNORE INTO colours (name) VALUES (?)", (colour,))

                    fields = [
                        'repair_date', 'line', 'lot_number', 'slab_number', 'colour',
                        'thickness_mm', 'date_sent_to_repair', 'num_defects',
                        'num_missed_defects', 'defect_type_1', 'defect_type_2',
                        'defect_type_3', 'defect_locations', 'remarks', 'operator',
                        'is_double_repair', 'previous_repair_id', 'shift_id',
                        'barcode_raw', 'offline_id', 'grade', 'ofd_type', 'repair_count',
                        'slab_flipped'
                    ]
                    values = {f: payload.get(f) for f in fields if payload.get(f) is not None}
                    cols = ', '.join(values.keys())
                    placeholders = ', '.join(['?'] * len(values))
                    cursor = conn.execute(
                        f"INSERT INTO repairs ({cols}) VALUES ({placeholders})",
                        list(values.values())
                    )
                    results.append({'offline_id': offline_id, 'id': cursor.lastrowid, 'status': 'created'})

                elif item_type == 'unrepairable':
                    if offline_id:
                        existing = conn.execute(
                            "SELECT id FROM unrepairable_slabs WHERE offline_id = ?", (offline_id,)
                        ).fetchone()
                        if existing:
                            results.append({'offline_id': offline_id, 'id': existing['id'], 'status': 'duplicate'})
                            continue

                    fields = [
                        'date', 'line', 'lot_number', 'slab_number', 'colour',
                        'reason', 'reason_other', 'assessed_by', 'shift_id',
                        'barcode_raw', 'offline_id'
                    ]
                    values = {f: payload.get(f) for f in fields if payload.get(f) is not None}
                    cols = ', '.join(values.keys())
                    placeholders = ', '.join(['?'] * len(values))
                    cursor = conn.execute(
                        f"INSERT INTO unrepairable_slabs ({cols}) VALUES ({placeholders})",
                        list(values.values())
                    )
                    results.append({'offline_id': offline_id, 'id': cursor.lastrowid, 'status': 'created'})

            conn.commit()
            return jsonify({'results': results})
        finally:
            conn.close()

    # =====================================================
    # BACKUP
    # =====================================================

    @app.route('/api/backup', methods=['POST'])
    def backup_db():
        import shutil
        from datetime import datetime
        backup_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'backups')
        os.makedirs(backup_dir, exist_ok=True)
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        dest = os.path.join(backup_dir, f'cobreros_{timestamp}.db')
        from .database import DB_PATH
        shutil.copy2(DB_PATH, dest)
        _cleanup_old_backups(backup_dir)
        return jsonify({'path': dest, 'timestamp': timestamp})

    @app.route('/api/backup/status')
    def backup_status():
        backup_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'backups')
        try:
            files = sorted(
                [f for f in os.listdir(backup_dir) if f.endswith('.db')],
                reverse=True
            )
            count = len(files)
            last = files[0] if files else None
            last_time = None
            if last:
                # Parse timestamp from filename: cobreros_YYYYMMDD_HHMMSS.db
                parts = last.replace('cobreros_', '').replace('.db', '')
                try:
                    from datetime import datetime
                    dt = datetime.strptime(parts, '%Y%m%d_%H%M%S')
                    last_time = dt.strftime('%Y-%m-%d %I:%M %p')
                except Exception:
                    last_time = parts
            return jsonify({'count': count, 'last_backup': last_time})
        except Exception:
            return jsonify({'count': 0, 'last_backup': None})

    # =====================================================
    # FEEDBACK
    # =====================================================

    @app.route('/api/feedback', methods=['POST'])
    def submit_feedback():
        import json as _json
        from datetime import datetime
        data = request.get_json(force=True)
        feedback_file = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'feedback.json')
        entries = []
        if os.path.exists(feedback_file):
            try:
                with open(feedback_file, 'r') as f:
                    entries = _json.load(f)
            except Exception:
                entries = []
        entries.append({
            'type': data.get('type', 'general'),
            'message': data.get('message', ''),
            'user': data.get('user', ''),
            'timestamp': datetime.now().strftime('%Y-%m-%d %I:%M %p')
        })
        with open(feedback_file, 'w') as f:
            _json.dump(entries, f, indent=2)
        return jsonify({'ok': True})

    # =====================================================
    # REPORTS (import from reports module)
    # =====================================================

    @app.route('/api/reports')
    def generate_report():
        from .reports import generate_excel_report
        date_from = request.args.get('from')
        date_to = request.args.get('to')
        filepath, download_name = generate_excel_report(date_from, date_to)
        return send_file(filepath, as_attachment=True, download_name=download_name)

    # =====================================================
    # STATS (for dashboard)
    # =====================================================

    @app.route('/api/stats')
    def get_stats():
        conn = get_connection()
        try:
            today = request.args.get('date')
            if not today:
                today = conn.execute("SELECT date('now') as d").fetchone()['d']

            # Today's stats
            today_repairs = conn.execute(
                "SELECT COUNT(*) as cnt FROM repairs WHERE repair_date = ?", (today,)
            ).fetchone()['cnt']
            today_unrepairable = conn.execute(
                "SELECT COUNT(*) as cnt FROM unrepairable_slabs WHERE date = ?", (today,)
            ).fetchone()['cnt']

            # This week
            week_repairs = conn.execute(
                "SELECT COUNT(*) as cnt FROM repairs WHERE repair_date >= date(?, '-6 days')", (today,)
            ).fetchone()['cnt']

            # This month
            month_start = today[:7] + '-01'
            month_repairs = conn.execute(
                "SELECT COUNT(*) as cnt FROM repairs WHERE repair_date >= ?", (month_start,)
            ).fetchone()['cnt']

            # Unique operators today
            operators_today = conn.execute(
                "SELECT DISTINCT operator FROM repairs WHERE repair_date = ? AND operator IS NOT NULL", (today,)
            ).fetchall()

            # Inventory: repairs pending grading (no grade assigned yet)
            pending_grade = conn.execute(
                "SELECT COUNT(*) as cnt FROM repairs WHERE (grade IS NULL OR grade = '') AND repair_date >= date(?, '-6 days')",
                (today,)
            ).fetchone()['cnt']

            return jsonify({
                'date': today,
                'today_repairs': today_repairs,
                'today_unrepairable': today_unrepairable,
                'week_repairs': week_repairs,
                'month_repairs': month_repairs,
                'operators_today': [r['operator'] for r in operators_today],
                'pending_grade': pending_grade,
            })
        finally:
            conn.close()

    # =====================================================
    # TASK RECORDS (Duty Checklist / Crane Inspection)
    # =====================================================

    @app.route('/api/tasks', methods=['POST'])
    def create_task_record():
        data = request.get_json()
        required = ['operator', 'date', 'task_type', 'answers']
        for f in required:
            if not data.get(f):
                return jsonify({'error': f'Missing {f}'}), 400
        conn = get_connection()
        try:
            import json
            # answers may come as a string (already JSON) or dict
            answers_val = data['answers']
            if isinstance(answers_val, dict):
                answers_val = json.dumps(answers_val)
            shift_id = data.get('shift_id')
            task_type = data['task_type']

            # Upsert: one record per shift per task type
            existing = None
            if shift_id:
                existing = conn.execute(
                    "SELECT id FROM task_records WHERE shift_id = ? AND task_type = ?",
                    (shift_id, task_type)
                ).fetchone()

            if existing:
                conn.execute(
                    "UPDATE task_records SET operator = ?, answers = ?, comments = ?, "
                    "updated_at = datetime('now', 'localtime') WHERE id = ?",
                    (data['operator'], answers_val, data.get('comments', ''), existing['id'])
                )
                conn.commit()
                return jsonify({'id': existing['id'], 'updated': True})
            else:
                cur = conn.execute(
                    "INSERT INTO task_records (shift_id, operator, date, task_type, answers, comments, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))",
                    (shift_id, data['operator'], data['date'],
                     task_type, answers_val,
                     data.get('comments', ''))
                )
                conn.commit()
                return jsonify({'id': cur.lastrowid})
        finally:
            conn.close()

    @app.route('/api/tasks')
    def list_task_records():
        conn = get_connection()
        try:
            conditions = []
            params = []
            date_from = request.args.get('from')
            date_to = request.args.get('to')
            operator = request.args.get('operator')
            task_type = request.args.get('task_type')
            shift_id = request.args.get('shift_id')

            if date_from:
                conditions.append("date >= ?")
                params.append(date_from)
            if date_to:
                conditions.append("date <= ?")
                params.append(date_to)
            if operator:
                conditions.append("operator = ?")
                params.append(operator)
            if task_type:
                conditions.append("task_type = ?")
                params.append(task_type)
            if shift_id:
                conditions.append("shift_id = ?")
                params.append(shift_id)

            where = (" WHERE " + " AND ".join(conditions)) if conditions else ""
            rows = conn.execute(
                f"SELECT * FROM task_records{where} ORDER BY created_at DESC",
                params
            ).fetchall()
            import json
            return jsonify([{
                'id': r['id'],
                'shift_id': r['shift_id'],
                'operator': r['operator'],
                'date': r['date'],
                'task_type': r['task_type'],
                'answers': json.loads(r['answers']),
                'comments': r['comments'],
                'created_at': r['created_at'],
            } for r in rows])
        finally:
            conn.close()

    # =====================================================
    # LABEL SCANNING
    # =====================================================

    @app.route('/api/scan-label', methods=['POST'])
    def scan_label_endpoint():
        from .label_scan import scan_label
        if 'image' not in request.files:
            return jsonify({'error': 'No image provided'}), 400
        img_bytes = request.files['image'].read()
        if not img_bytes:
            return jsonify({'error': 'Empty image'}), 400
        try:
            result = scan_label(img_bytes)
            return jsonify(result)
        except Exception as e:
            traceback.print_exc()
            return jsonify({'error': str(e)}), 500

    # =====================================================
    # MAINTENANCE LOG
    # =====================================================

    @app.route('/api/maintenance', methods=['GET'])
    def list_maintenance():
        conn = get_connection()
        try:
            issue_type = request.args.get('issue_type')
            if issue_type:
                rows = conn.execute(
                    "SELECT * FROM maintenance_log WHERE issue_type = ? ORDER BY created_at DESC",
                    (issue_type,)
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM maintenance_log ORDER BY created_at DESC"
                ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/maintenance', methods=['POST'])
    def create_maintenance():
        data = request.get_json()
        if not data or not data.get('issue'):
            return jsonify({'error': 'Issue description required'}), 400
        conn = get_connection()
        try:
            cursor = conn.execute(
                """INSERT INTO maintenance_log
                   (issue_type, issue_date, panel, zone, heater, asset, issue,
                    work_order, date_submitted, date_completed, resolved_notes, logged_by)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (data.get('issue_type', 'other'),
                 data.get('issue_date', ''),
                 data.get('panel'),
                 data.get('zone'),
                 data.get('heater'),
                 data.get('asset'),
                 data['issue'],
                 data.get('work_order'),
                 data.get('date_submitted'),
                 data.get('date_completed'),
                 data.get('resolved_notes'),
                 data.get('logged_by', ''))
            )
            conn.commit()
            row = conn.execute("SELECT * FROM maintenance_log WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return jsonify(dict(row)), 201
        finally:
            conn.close()

    @app.route('/api/maintenance/<int:item_id>', methods=['PUT'])
    def update_maintenance(item_id):
        data = request.get_json()
        conn = get_connection()
        try:
            fields = ['issue_type', 'issue_date', 'panel', 'zone', 'heater', 'asset',
                       'issue', 'work_order', 'date_submitted', 'date_completed', 'resolved_notes', 'completed_by']
            sets = []
            vals = []
            for f in fields:
                if f in data:
                    sets.append(f"{f} = ?")
                    vals.append(data[f])
            if not sets:
                return jsonify({'error': 'No fields to update'}), 400
            vals.append(item_id)
            conn.execute(f"UPDATE maintenance_log SET {', '.join(sets)} WHERE id = ?", vals)
            conn.commit()
            row = conn.execute("SELECT * FROM maintenance_log WHERE id = ?", (item_id,)).fetchone()
            return jsonify(dict(row))
        finally:
            conn.close()

    @app.route('/api/maintenance/<int:item_id>', methods=['DELETE'])
    def delete_maintenance(item_id):
        conn = get_connection()
        try:
            conn.execute("DELETE FROM maintenance_log WHERE id = ?", (item_id,))
            conn.commit()
            return '', 204
        finally:
            conn.close()

    # =====================================================
    # EXCEL SYNC
    # =====================================================

    _sync_lock = threading.Lock()

    def _try_auto_sync():
        """Fire Excel sync in background thread if auto_sync is enabled."""
        import logging
        logger = logging.getLogger('cobreros.auto_sync')

        def _bg_sync():
            if not _sync_lock.acquire(blocking=False):
                logger.info('Auto-sync skipped — another sync already running')
                return
            try:
                from .excel_sync import load_config, run_sync
                config = load_config()
                if config.get('auto_sync'):
                    run_sync()
            except PermissionError as e:
                logger.warning('Auto-sync failed — file is open in Excel: %s', e)
            except Exception as e:
                logger.warning('Auto-sync failed: %s', e)
            finally:
                _sync_lock.release()

        threading.Thread(target=_bg_sync, daemon=True).start()

    @app.route('/api/excel-sync', methods=['POST'])
    def trigger_excel_sync():
        from .excel_sync import run_sync
        try:
            result = run_sync()
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/status')
    def excel_sync_status():
        from .excel_sync import get_last_sync
        last = get_last_sync()
        return jsonify(last)

    @app.route('/api/excel-sync/weekly-report', methods=['POST'])
    def trigger_weekly_report_sync():
        from .excel_sync import sync_weekly_report
        try:
            result = sync_weekly_report()
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/reset-weekly', methods=['POST'])
    def reset_weekly_report():
        from .excel_sync import reset_weekly_report
        try:
            result = reset_weekly_report()
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/fix-types', methods=['POST'])
    def fix_excel_types():
        from .excel_sync import fix_excel_numeric_types
        try:
            result = fix_excel_numeric_types()
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/comm-log', methods=['POST'])
    def sync_comm_log_route():
        from .excel_sync import sync_comm_log
        try:
            result = sync_comm_log()
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/maintenance', methods=['POST'])
    def sync_maintenance_route():
        from .excel_sync import sync_maintenance
        mode = request.get_json().get('mode', 'two_way') if request.is_json else 'two_way'
        try:
            result = sync_maintenance(mode=mode)
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/reset', methods=['POST'])
    def reset_sync_route():
        from .excel_sync import reset_and_import
        data = request.get_json() or {}
        sync_type = data.get('sync_type')
        if not sync_type:
            return jsonify({'error': 'sync_type required'}), 400
        try:
            result = reset_and_import(sync_type)
            return jsonify(result)
        except FileNotFoundError as e:
            return jsonify({'error': str(e)}), 404
        except PermissionError as e:
            return jsonify({'error': str(e)}), 409
        except Exception as e:
            return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500

    @app.route('/api/excel-sync/config', methods=['GET'])
    def get_excel_sync_config():
        from .excel_sync import load_config
        return jsonify(load_config())

    @app.route('/api/excel-sync/config', methods=['PUT'])
    def update_excel_sync_config():
        from .excel_sync import load_config, save_config
        config = load_config()
        data = request.get_json()
        if 'excel_path' in data:
            config['excel_path'] = data['excel_path'].strip().strip('"').strip("'")
        if 'sheet_name' in data:
            config['sheet_name'] = data['sheet_name']
        if 'auto_sync' in data:
            config['auto_sync'] = bool(data['auto_sync'])
        if 'column_map' in data:
            config['column_map'] = data['column_map']
        if 'header_row' in data:
            config['header_row'] = int(data['header_row'])
        if 'week_start_day' in data:
            config['week_start_day'] = data['week_start_day'].strip().lower()
        if 'comm_log_path' in data:
            config['comm_log_path'] = data['comm_log_path'].strip().strip('"').strip("'")
        if 'heater_path' in data:
            config['heater_path'] = data['heater_path'].strip().strip('"').strip("'")
        if 'breakdown_path' in data:
            config['breakdown_path'] = data['breakdown_path'].strip().strip('"').strip("'")
        save_config(config)
        return jsonify(config)

    # =====================================================
    # SHIFT DOWNTIME
    # =====================================================

    @app.route('/api/shifts/<int:shift_id>/downtime', methods=['GET'])
    def list_shift_downtime(shift_id):
        conn = get_connection()
        try:
            rows = conn.execute(
                "SELECT * FROM shift_downtime WHERE shift_id = ? ORDER BY logged_at",
                (shift_id,)
            ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/downtime', methods=['POST'])
    def add_shift_downtime(shift_id):
        data = request.get_json()
        reason = (data.get('reason') or '').strip()
        duration = data.get('duration_minutes')
        notes = (data.get('notes') or '').strip() or None
        logged_by = (data.get('logged_by') or '').strip()
        if not reason:
            return jsonify({'error': 'Reason is required'}), 400
        if not duration or int(duration) <= 0:
            return jsonify({'error': 'Duration must be > 0'}), 400
        if not logged_by:
            return jsonify({'error': 'logged_by is required'}), 400
        conn = get_connection()
        try:
            cursor = conn.execute(
                "INSERT INTO shift_downtime (shift_id, reason, duration_minutes, notes, logged_by) VALUES (?, ?, ?, ?, ?)",
                (shift_id, reason, int(duration), notes, logged_by)
            )
            conn.commit()
            row = conn.execute("SELECT * FROM shift_downtime WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return jsonify(dict(row)), 201
        finally:
            conn.close()

    @app.route('/api/shifts/<int:shift_id>/downtime/<int:dt_id>', methods=['DELETE'])
    def delete_shift_downtime(shift_id, dt_id):
        conn = get_connection()
        try:
            conn.execute("DELETE FROM shift_downtime WHERE id = ? AND shift_id = ?", (dt_id, shift_id))
            conn.commit()
            return '', 204
        finally:
            conn.close()

    # =====================================================
    # COMMUNICATION LOG
    # =====================================================

    @app.route('/api/comm-log', methods=['GET'])
    def list_comm_log():
        conn = get_connection()
        try:
            limit = request.args.get('limit', 50, type=int)
            rows = conn.execute(
                "SELECT * FROM comm_log ORDER BY posted_at DESC LIMIT ?",
                (limit,)
            ).fetchall()
            return jsonify([dict(r) for r in rows])
        finally:
            conn.close()

    @app.route('/api/comm-log', methods=['POST'])
    def create_comm_log():
        data = request.get_json()
        message = (data.get('message') or '').strip()
        posted_by = (data.get('posted_by') or '').strip()
        shift_id = data.get('shift_id')
        if not message:
            return jsonify({'error': 'Message is required'}), 400
        if not posted_by:
            return jsonify({'error': 'posted_by is required'}), 400
        conn = get_connection()
        try:
            cursor = conn.execute(
                "INSERT INTO comm_log (message, posted_by, shift_id) VALUES (?, ?, ?)",
                (message, posted_by, shift_id)
            )
            conn.commit()
            row = conn.execute("SELECT * FROM comm_log WHERE id = ?", (cursor.lastrowid,)).fetchone()
            return jsonify(dict(row)), 201
        finally:
            conn.close()

    @app.route('/api/comm-log/<int:msg_id>', methods=['DELETE'])
    def delete_comm_log(msg_id):
        conn = get_connection()
        try:
            conn.execute("DELETE FROM comm_log WHERE id = ?", (msg_id,))
            conn.commit()
            return '', 204
        finally:
            conn.close()

    @app.route('/api/comm-log/unread-count', methods=['GET'])
    def comm_log_unread_count():
        operator = request.args.get('operator', '')
        conn = get_connection()
        try:
            last_read = None
            if operator:
                row = conn.execute(
                    "SELECT last_read_at FROM comm_log_reads WHERE operator = ?",
                    (operator,)
                ).fetchone()
                if row:
                    last_read = row['last_read_at']

            # If no read marker exists, don't count everything as unread — return 0
            if last_read:
                count = conn.execute(
                    "SELECT COUNT(*) as cnt FROM comm_log WHERE posted_at > ?",
                    (last_read,)
                ).fetchone()['cnt']
            else:
                count = 0
            return jsonify({'unread': count})
        finally:
            conn.close()

    @app.route('/api/comm-log/mark-read', methods=['POST'])
    def comm_log_mark_read():
        data = request.get_json()
        operator = (data.get('operator') or '').strip()
        if not operator:
            return jsonify({'error': 'operator is required'}), 400
        conn = get_connection()
        try:
            conn.execute(
                "INSERT INTO comm_log_reads (operator, last_read_at) VALUES (?, datetime('now', 'localtime')) "
                "ON CONFLICT(operator) DO UPDATE SET last_read_at = datetime('now', 'localtime')",
                (operator,)
            )
            conn.commit()
            return jsonify({'ok': True})
        finally:
            conn.close()

    return app
