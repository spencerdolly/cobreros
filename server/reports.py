import os
from datetime import datetime
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, PatternFill, Border, Side
from .database import get_connection

EXPORTS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'exports')


def _style_header(ws, headers, row=1):
    header_font = Font(bold=True, size=11)
    header_fill = PatternFill(start_color='00917B', end_color='00917B', fill_type='solid')
    header_font_white = Font(bold=True, size=11, color='FFFFFF')
    thin_border = Border(
        left=Side(style='thin'),
        right=Side(style='thin'),
        top=Side(style='thin'),
        bottom=Side(style='thin')
    )
    for col, header in enumerate(headers, 1):
        cell = ws.cell(row=row, column=col, value=header)
        cell.font = header_font_white
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal='center', wrap_text=True)
        cell.border = thin_border


def generate_excel_report(date_from=None, date_to=None):
    os.makedirs(EXPORTS_DIR, exist_ok=True)
    conn = get_connection()
    wb = Workbook()

    try:
        # ---- Sheet 1: Repair Log ----
        ws1 = wb.active
        ws1.title = "Repair Log"
        headers1 = [
            '#', 'Date Repaired', 'Colour', 'Lot#', 'Slab#',
            '#DEFECTS', '#MISSED DEFECTS', 'REASON', 'mm',
            'Repair Made By', 'Notes', 'GRADE', 'OFD TYPE'
        ]
        _style_header(ws1, headers1)

        conditions = []
        params = []
        if date_from:
            conditions.append("repair_date >= ?")
            params.append(date_from)
        if date_to:
            conditions.append("repair_date <= ?")
            params.append(date_to)
        where = (" WHERE " + " AND ".join(conditions)) if conditions else ""

        repairs = conn.execute(
            f"SELECT * FROM repairs{where} ORDER BY repair_date, id", params
        ).fetchall()

        for i, r in enumerate(repairs, 1):
            reason_parts = [r['defect_type_1'] or '']
            if r['defect_type_2']:
                reason_parts.append(r['defect_type_2'])
            if 'defect_type_3' in r.keys() and r['defect_type_3']:
                reason_parts.append(r['defect_type_3'])
            reason = '/'.join(p for p in reason_parts if p)
            ws1.append([
                i, r['repair_date'], r['colour'], r['lot_number'], r['slab_number'],
                r['num_defects'], r['num_missed_defects'], reason,
                r['thickness_mm'], r['operator'], r['remarks'], '', ''
            ])

        # Auto-width
        for col in ws1.columns:
            max_len = max((len(str(cell.value or '')) for cell in col), default=10)
            ws1.column_dimensions[col[0].column_letter].width = min(max_len + 3, 30)

        # ---- Sheet 2: Weekly Summary ----
        ws2 = wb.create_sheet("Weekly Summary")
        headers2 = ['Week', 'Slabs Repaired', 'Total Repairs', 'Unrepairable', 'Hours Worked', 'Slabs/Hour']
        _style_header(ws2, headers2)

        weekly = conn.execute(f"""
            SELECT strftime('%Y-W%W', repair_date) as week,
                   COUNT(DISTINCT lot_number || '-' || slab_number) as slabs,
                   COUNT(*) as repairs
            FROM repairs{where}
            GROUP BY week ORDER BY week
        """, params).fetchall()

        for w in weekly:
            week_label = w['week']
            # Get unrepairable count for same week
            unrep = conn.execute("""
                SELECT COUNT(*) as cnt FROM unrepairable_slabs
                WHERE strftime('%Y-W%W', date) = ?
            """, (week_label,)).fetchone()['cnt']

            # Get shift hours for the week
            hours_row = conn.execute("""
                SELECT COALESCE(SUM(
                    CASE WHEN so.hours_override IS NOT NULL THEN so.hours_override
                    ELSE (julianday(COALESCE(so.clock_out, s.ended_at)) - julianday(so.clock_in)) * 24
                    END
                ), 0) as total_hours
                FROM shift_operators so
                JOIN shifts s ON so.shift_id = s.id
                WHERE strftime('%Y-W%W', s.date) = ?
            """, (week_label,)).fetchone()
            hours = round(hours_row['total_hours'], 1) if hours_row else 0
            slabs_per_hour = round(w['slabs'] / hours, 1) if hours > 0 else 0

            ws2.append([week_label, w['slabs'], w['repairs'], unrep, hours, slabs_per_hour])

        for col in ws2.columns:
            ws2.column_dimensions[col[0].column_letter].width = 18

        # ---- Sheet 3: Monthly Summary ----
        ws3 = wb.create_sheet("Monthly Summary")
        headers3 = ['Month', 'Slabs Repaired', 'Total Repairs', 'Unrepairable', 'Hours Worked', 'Slabs/Hour']
        _style_header(ws3, headers3)

        monthly = conn.execute(f"""
            SELECT strftime('%Y-%m', repair_date) as month,
                   COUNT(DISTINCT lot_number || '-' || slab_number) as slabs,
                   COUNT(*) as repairs
            FROM repairs{where}
            GROUP BY month ORDER BY month
        """, params).fetchall()

        for m in monthly:
            month_label = m['month']
            unrep = conn.execute("""
                SELECT COUNT(*) as cnt FROM unrepairable_slabs
                WHERE strftime('%Y-%m', date) = ?
            """, (month_label,)).fetchone()['cnt']

            hours_row = conn.execute("""
                SELECT COALESCE(SUM(
                    CASE WHEN so.hours_override IS NOT NULL THEN so.hours_override
                    ELSE (julianday(COALESCE(so.clock_out, s.ended_at)) - julianday(so.clock_in)) * 24
                    END
                ), 0) as total_hours
                FROM shift_operators so
                JOIN shifts s ON so.shift_id = s.id
                WHERE strftime('%Y-%m', s.date) = ?
            """, (month_label,)).fetchone()
            hours = round(hours_row['total_hours'], 1) if hours_row else 0
            slabs_per_hour = round(m['slabs'] / hours, 1) if hours > 0 else 0

            ws3.append([month_label, m['slabs'], m['repairs'], unrep, hours, slabs_per_hour])

        for col in ws3.columns:
            ws3.column_dimensions[col[0].column_letter].width = 18

        # ---- Sheet 4: Operator Summary ----
        ws4 = wb.create_sheet("Operator Summary")
        headers4 = ['Operator', 'Slabs', 'Avg Slabs/Hour']
        _style_header(ws4, headers4)

        op_where = where + (" AND " if where else " WHERE ") + "operator IS NOT NULL"
        operators = conn.execute(f"""
            SELECT operator, COUNT(*) as slabs
            FROM repairs{op_where}
            GROUP BY operator ORDER BY operator
        """, params).fetchall()

        for op in operators:
            # Get total hours for this operator
            hours_row = conn.execute("""
                SELECT COALESCE(SUM(
                    CASE WHEN so.hours_override IS NOT NULL THEN so.hours_override
                    ELSE (julianday(COALESCE(so.clock_out, s.ended_at)) - julianday(so.clock_in)) * 24
                    END
                ), 0) as total_hours
                FROM shift_operators so
                JOIN shifts s ON so.shift_id = s.id
                WHERE so.operator = ?
            """, (op['operator'],)).fetchone()
            hours = hours_row['total_hours'] if hours_row else 0
            avg = round(op['slabs'] / hours, 1) if hours > 0 else 0
            ws4.append([op['operator'], op['slabs'], avg])

        for col in ws4.columns:
            ws4.column_dimensions[col[0].column_letter].width = 20

        # ---- Sheet 5: Unrepairable Log ----
        ws5 = wb.create_sheet("Unrepairable Log")
        headers5 = ['Date', 'Colour', 'Lot#', 'Slab#', 'Reason', 'Assessed By']
        _style_header(ws5, headers5)

        unrep_conditions = []
        unrep_params = []
        if date_from:
            unrep_conditions.append("date >= ?")
            unrep_params.append(date_from)
        if date_to:
            unrep_conditions.append("date <= ?")
            unrep_params.append(date_to)
        unrep_where = (" WHERE " + " AND ".join(unrep_conditions)) if unrep_conditions else ""

        unreps = conn.execute(
            f"SELECT * FROM unrepairable_slabs{unrep_where} ORDER BY date, id",
            unrep_params
        ).fetchall()

        for u in unreps:
            reason = u['reason']
            if u['reason_other']:
                reason += f" - {u['reason_other']}"
            ws5.append([u['date'], u['colour'], u['lot_number'], u['slab_number'], reason, u['assessed_by']])

        for col in ws5.columns:
            ws5.column_dimensions[col[0].column_letter].width = 20

        # Save — build a human-friendly filename
        if date_from and date_to:
            filename = f"Repair Report {date_from} to {date_to}.xlsx"
        elif date_from:
            filename = f"Repair Report from {date_from}.xlsx"
        elif date_to:
            filename = f"Repair Report to {date_to}.xlsx"
        else:
            filename = f"Repair Report All.xlsx"
        # Use timestamp in the actual disk filename to avoid collisions
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        disk_filename = f"repair_report_{timestamp}.xlsx"
        filepath = os.path.join(EXPORTS_DIR, disk_filename)
        wb.save(filepath)
        return filepath, filename

    finally:
        conn.close()
