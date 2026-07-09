"""
Rebuild the 'Weekly Report' sheet in the WEEKLY REPAIR REPORT 2026_BACKUP.xlsm file.
Deletes existing sheet, creates a new one from scratch with exact design spec.
"""

import json as _json
import os

import openpyxl
from openpyxl.styles import (
    Font, PatternFill, Alignment, Border, Side, numbers
)
from openpyxl.utils import get_column_letter
from copy import copy

_cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sync_config.json')
FILE_PATH = _json.load(open(_cfg_path))['excel_path'] if os.path.exists(_cfg_path) else ''
SHEET_NAME = "Weekly Report"

# ---------------------------------------------------------------------------
# Color palette
# ---------------------------------------------------------------------------
TEAL_DARK = "006B5E"
TEAL_DARKER = "0A3231"
TEAL_MEDIUM = "008473"
GREEN = "00B050"
LIGHT_TEAL = "B6E3DC"
LIGHTEST_TEAL = "E7F6F3"
WHITE = "FFFFFF"
DARK_TEXT = "1E1916"
GREY_TEXT = "4B5563"
MUTED_TEXT = "9CA3AF"

# ---------------------------------------------------------------------------
# Reusable style helpers
# ---------------------------------------------------------------------------
fill_white = PatternFill(start_color=WHITE, end_color=WHITE, fill_type="solid")
fill_teal_dark = PatternFill(start_color=TEAL_DARK, end_color=TEAL_DARK, fill_type="solid")
fill_teal_darker = PatternFill(start_color=TEAL_DARKER, end_color=TEAL_DARKER, fill_type="solid")
fill_teal_medium = PatternFill(start_color=TEAL_MEDIUM, end_color=TEAL_MEDIUM, fill_type="solid")
fill_green = PatternFill(start_color=GREEN, end_color=GREEN, fill_type="solid")
fill_light_teal = PatternFill(start_color=LIGHT_TEAL, end_color=LIGHT_TEAL, fill_type="solid")
fill_lightest_teal = PatternFill(start_color=LIGHTEST_TEAL, end_color=LIGHTEST_TEAL, fill_type="solid")

font_white_theme0 = Font(color="FFFFFF", bold=True)  # closest to theme=0

thin_side = Side(style="thin")
medium_side = Side(style="medium")
thin_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
thin_border_bottom_medium = Border(
    left=thin_side, right=thin_side, top=thin_side, bottom=medium_side
)
bottom_medium_only = Border(bottom=medium_side)


def apply_to_range(ws, min_row, max_row, min_col, max_col, font=None, fill=None,
                   alignment=None, border=None):
    """Apply styles to a rectangular range."""
    for r in range(min_row, max_row + 1):
        for c in range(min_col, max_col + 1):
            cell = ws.cell(row=r, column=c)
            if font:
                cell.font = font
            if fill:
                cell.fill = fill
            if alignment:
                cell.alignment = alignment
            if border:
                cell.border = border


def build_sheet(ws):
    # -------------------------------------------------------------------
    # Column widths  A=10.71, B=5.71, C=13, D=10.71, E=5.71, F=13,
    #                G=9.71, H-L=13, M=12.71
    # -------------------------------------------------------------------
    col_widths = {
        "A": 10.71, "B": 5.71, "C": 13, "D": 10.71, "E": 5.71, "F": 13,
        "G": 9.71, "H": 13, "I": 13, "J": 13, "K": 13, "L": 13, "M": 12.71,
    }
    for col_letter, width in col_widths.items():
        ws.column_dimensions[col_letter].width = width

    center = Alignment(horizontal="center", vertical="center")
    left_center = Alignment(horizontal="left", vertical="center")
    left_wrap = Alignment(horizontal="left", vertical="center", wrap_text=True)

    # ===================================================================
    # ROW 1 — Title
    # ===================================================================
    ws.row_dimensions[1].height = 45
    ws.merge_cells("A1:M1")
    c = ws.cell(row=1, column=1)
    c.value = "WEEKLY SLAB REPAIR REPORT"
    c.font = Font(bold=True, size=22, color=TEAL_DARK)
    c.fill = fill_white
    c.alignment = Alignment(horizontal="center", vertical="center")

    # ===================================================================
    # ROW 2 — Subtitle
    # ===================================================================
    ws.row_dimensions[2].height = 19.5
    ws.merge_cells("A2:M2")
    c = ws.cell(row=2, column=1)
    c.value = "Week of ..."
    c.font = Font(bold=True, size=14, color=WHITE)
    c.fill = fill_teal_dark
    c.alignment = Alignment(horizontal="center", vertical="center")

    # ===================================================================
    # ROW 3 — spacer
    # ===================================================================

    # ===================================================================
    # ROW 4 — Section headers
    # ===================================================================
    ws.row_dimensions[4].height = 21.75
    # KEY METRICS  A4:F4
    ws.merge_cells("A4:F4")
    c = ws.cell(row=4, column=1)
    c.value = "KEY METRICS"
    c.font = Font(bold=True, size=16, color=TEAL_DARK)
    c.fill = fill_lightest_teal
    c.alignment = left_center
    c.border = bottom_medium_only
    # Apply border to merged area
    for col in range(1, 7):
        ws.cell(row=4, column=col).border = bottom_medium_only
        ws.cell(row=4, column=col).fill = fill_lightest_teal

    # RESULTS  H4:M4
    ws.merge_cells("H4:M4")
    c = ws.cell(row=4, column=8)
    c.value = "RESULTS"
    c.font = Font(bold=True, size=16, color=TEAL_DARK)
    c.fill = fill_lightest_teal
    c.alignment = left_center
    c.border = bottom_medium_only
    for col in range(8, 14):
        ws.cell(row=4, column=col).border = bottom_medium_only
        ws.cell(row=4, column=col).fill = fill_lightest_teal

    # ===================================================================
    # ROW 5 — Sub-headers
    # ===================================================================
    ws.row_dimensions[5].height = 21.75
    metric_label_font = Font(bold=True, size=11, color=TEAL_DARK)

    # A5 "WTD Repaired"
    c = ws.cell(row=5, column=1, value="WTD Repaired")
    c.font = metric_label_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = left_center

    # D5 "MTD Repaired"
    c = ws.cell(row=5, column=4, value="MTD Repaired")
    c.font = metric_label_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = left_center

    # H5 "Outcome"
    c = ws.cell(row=5, column=8, value="Outcome")
    c.font = Font(bold=True, size=10, color=WHITE)
    c.fill = fill_teal_medium
    c.border = thin_border
    c.alignment = center

    # J5 "Count"
    c = ws.cell(row=5, column=10, value="Count")
    c.font = Font(bold=True, size=10, color=WHITE)
    c.fill = fill_teal_medium
    c.border = thin_border
    c.alignment = center

    # K5 "% Total"
    c = ws.cell(row=5, column=11, value="% Total")
    c.font = Font(bold=True, size=10, color=WHITE)
    c.fill = fill_teal_medium
    c.border = thin_border
    c.alignment = center

    # L5:M5 merged (empty header column)
    ws.merge_cells("L5:M5")
    c = ws.cell(row=5, column=12)
    c.fill = fill_teal_medium
    c.border = thin_border
    ws.cell(row=5, column=13).border = thin_border

    # ===================================================================
    # ROW 6-8 — WTD big number + results rows
    # ===================================================================
    # A6:B8 merged — big WTD number placeholder
    ws.merge_cells("A6:B8")
    c = ws.cell(row=6, column=1)
    c.value = 1234
    c.font = Font(bold=True, size=26, color=DARK_TEXT)
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center
    # Ensure borders on merged cells
    for r in range(6, 9):
        for col in [1, 2]:
            cell = ws.cell(row=r, column=col)
            cell.border = thin_border
            cell.fill = fill_white

    # ===================================================================
    # ROW 7 — Arrow + MTD formula + Results Pass row
    # ===================================================================
    arrow_font = Font(size=11, color=TEAL_DARK)
    c = ws.cell(row=7, column=3, value="\u25B6")
    c.font = arrow_font
    c.alignment = center

    c = ws.cell(row=7, column=4, value="MTD formula")
    c.font = Font(bold=False, size=11, color=DARK_TEXT)
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=7, column=6, value="\u25B6")
    c.font = arrow_font
    c.alignment = center

    # H7:I7 "Pass" row
    ws.merge_cells("H7:I7")
    c = ws.cell(row=7, column=8, value="Pass")
    c.font = Font(bold=True, size=10, color=WHITE)
    c.fill = fill_green
    c.border = thin_border
    c.alignment = center
    ws.cell(row=7, column=9).border = thin_border
    ws.cell(row=7, column=9).fill = fill_green

    c = ws.cell(row=7, column=10, value="count formula")
    c.font = Font(bold=True, size=10, color=DARK_TEXT)
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=7, column=11, value="% formula")
    c.font = Font(bold=True, size=10, color=DARK_TEXT)
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("L7:M7")
    ws.cell(row=7, column=12).border = thin_border
    ws.cell(row=7, column=13).border = thin_border

    # ===================================================================
    # ROW 8 — "Fail (Non-Repair Issue)"
    # ===================================================================
    result_label_font = Font(bold=True, size=10, color=WHITE)
    result_value_font = Font(bold=True, size=10, color=DARK_TEXT)
    fail_fill = fill_teal_dark

    ws.merge_cells("H8:I8")
    c = ws.cell(row=8, column=8, value="Fail (Non-Repair Issue)")
    c.font = result_label_font
    c.fill = fail_fill
    c.border = thin_border
    c.alignment = center
    ws.cell(row=8, column=9).border = thin_border
    ws.cell(row=8, column=9).fill = fail_fill

    c = ws.cell(row=8, column=10, value="count formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=8, column=11, value="% formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("L8:M8")
    ws.cell(row=8, column=12).border = thin_border
    ws.cell(row=8, column=13).border = thin_border

    # ===================================================================
    # ROW 9 — YTD / Slabs Per Hour labels
    # ===================================================================
    c = ws.cell(row=9, column=1, value="YTD Repaired")
    c.font = metric_label_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = left_center

    c = ws.cell(row=9, column=4, value="Slabs Per Hour")
    c.font = metric_label_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = left_center

    # H9 "Repair Mark"
    ws.merge_cells("H9:I9")
    c = ws.cell(row=9, column=8, value="Repair Mark")
    c.font = result_label_font
    c.fill = fail_fill
    c.border = thin_border
    c.alignment = center
    ws.cell(row=9, column=9).border = thin_border
    ws.cell(row=9, column=9).fill = fail_fill

    c = ws.cell(row=9, column=10, value="count formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=9, column=11, value="% formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("L9:M9")
    ws.cell(row=9, column=12).border = thin_border
    ws.cell(row=9, column=13).border = thin_border

    # ===================================================================
    # ROW 10 — YTD value + Slabs/Hour value + "Pending"
    # ===================================================================
    c = ws.cell(row=10, column=1, value="YTD formula")
    c.font = Font(bold=True, size=14, color=DARK_TEXT)
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("D10:F10")
    c = ws.cell(row=10, column=4, value="slabs/hour formula")
    c.font = Font(bold=True, size=14, color=DARK_TEXT)
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center
    for col in [5, 6]:
        ws.cell(row=10, column=col).border = thin_border
        ws.cell(row=10, column=col).fill = fill_white

    # H10 "Pending"
    ws.merge_cells("H10:I10")
    c = ws.cell(row=10, column=8, value="Pending")
    c.font = result_label_font
    c.fill = fail_fill
    c.border = thin_border
    c.alignment = center
    ws.cell(row=10, column=9).border = thin_border
    ws.cell(row=10, column=9).fill = fail_fill

    c = ws.cell(row=10, column=10, value="count formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=10, column=11, value="% formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("L10:M10")
    ws.cell(row=10, column=12).border = thin_border
    ws.cell(row=10, column=13).border = thin_border

    # ===================================================================
    # ROW 11 — "Unrepairable"
    # ===================================================================
    ws.merge_cells("H11:I11")
    c = ws.cell(row=11, column=8, value="Unrepairable")
    c.font = result_label_font
    c.fill = fail_fill
    c.border = thin_border
    c.alignment = center
    ws.cell(row=11, column=9).border = thin_border
    ws.cell(row=11, column=9).fill = fail_fill

    c = ws.cell(row=11, column=10, value="count formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=11, column=11, value="% formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("L11:M11")
    ws.cell(row=11, column=12).border = thin_border
    ws.cell(row=11, column=13).border = thin_border

    # ===================================================================
    # ROW 12 — "N/A"
    # ===================================================================
    ws.merge_cells("H12:I12")
    c = ws.cell(row=12, column=8, value="N/A")
    c.font = result_label_font
    c.fill = fail_fill
    c.border = thin_border
    c.alignment = center
    ws.cell(row=12, column=9).border = thin_border
    ws.cell(row=12, column=9).fill = fail_fill

    c = ws.cell(row=12, column=10, value="count formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    c = ws.cell(row=12, column=11, value="% formula")
    c.font = result_value_font
    c.fill = fill_white
    c.border = thin_border
    c.alignment = center

    ws.merge_cells("L12:M12")
    ws.cell(row=12, column=12).border = thin_border
    ws.cell(row=12, column=13).border = thin_border

    # ===================================================================
    # ROWS 13-14 — spacers
    # ===================================================================

    # ===================================================================
    # ROW 15 — Daily Breakdown section header
    # ===================================================================
    ws.row_dimensions[15].height = 21.75
    ws.merge_cells("A15:M15")
    c = ws.cell(row=15, column=1)
    c.value = "DAILY REPAIR BREAKDOWN & TECH HOURS"
    c.font = Font(bold=True, size=13, color=WHITE)
    c.fill = fill_teal_dark
    c.alignment = Alignment(horizontal="center", vertical="center")
    c.border = thin_border_bottom_medium
    for col in range(1, 14):
        cell = ws.cell(row=15, column=col)
        cell.fill = fill_teal_dark
        cell.border = thin_border_bottom_medium

    # ===================================================================
    # ROW 16 — Column headers
    # ===================================================================
    ws.row_dimensions[16].height = 24
    col_header_font = Font(bold=True, size=10, color=WHITE)
    col_header_align = Alignment(horizontal="center", vertical="center")

    # A16:B16 "Day"
    ws.merge_cells("A16:B16")
    c = ws.cell(row=16, column=1, value="Day")
    c.font = col_header_font
    c.fill = fill_teal_darker
    c.alignment = col_header_align
    c.border = thin_border
    ws.cell(row=16, column=2).font = col_header_font
    ws.cell(row=16, column=2).fill = fill_teal_darker
    ws.cell(row=16, column=2).border = thin_border

    # C16 "Tech"
    c = ws.cell(row=16, column=3, value="Tech")
    c.font = col_header_font
    c.fill = fill_teal_darker
    c.alignment = col_header_align
    c.border = thin_border

    # D16 "Slabs"
    c = ws.cell(row=16, column=4, value="Slabs")
    c.font = col_header_font
    c.fill = fill_teal_darker
    c.alignment = col_header_align
    c.border = thin_border

    # E16:F16 "Hours"
    ws.merge_cells("E16:F16")
    c = ws.cell(row=16, column=5, value="Hours")
    c.font = col_header_font
    c.fill = fill_teal_darker
    c.alignment = col_header_align
    c.border = thin_border
    ws.cell(row=16, column=6).font = col_header_font
    ws.cell(row=16, column=6).fill = fill_teal_darker
    ws.cell(row=16, column=6).border = thin_border

    # G16:M16 "SHIFT REMARKS"
    ws.merge_cells("G16:M16")
    c = ws.cell(row=16, column=7, value="SHIFT REMARKS")
    c.font = col_header_font
    c.fill = fill_teal_darker
    c.alignment = col_header_align
    c.border = thin_border
    for col in range(7, 14):
        ws.cell(row=16, column=col).fill = fill_teal_darker
        ws.cell(row=16, column=col).border = thin_border

    # ===================================================================
    # ROWS 17-23 — Data placeholder rows (7 days, 1 tech each)
    # ===================================================================
    day_labels = [
        "Mon 03/02", "Tue 03/03", "Wed 03/04", "Thu 03/05",
        "Fri 03/06", "Sat 03/07", "Sun 03/08"
    ]
    day_font = Font(bold=True, size=10, color=DARK_TEXT)
    tech_font = Font(bold=True, size=10, color=DARK_TEXT)
    slab_font = Font(bold=True, size=10, color=DARK_TEXT)
    hours_font = Font(size=10, color=DARK_TEXT)
    remarks_font = Font(size=9, color=GREY_TEXT)

    for i, label in enumerate(day_labels):
        row = 17 + i

        # A:B merged — day label
        ws.merge_cells(f"A{row}:B{row}")
        c = ws.cell(row=row, column=1, value=label)
        c.font = day_font
        c.fill = fill_light_teal
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = thin_border
        ws.cell(row=row, column=2).fill = fill_light_teal
        ws.cell(row=row, column=2).border = thin_border

        # C — tech initials
        c = ws.cell(row=row, column=3)
        c.font = tech_font
        c.fill = fill_lightest_teal
        c.alignment = center
        c.border = thin_border

        # D — slabs
        c = ws.cell(row=row, column=4)
        c.font = slab_font
        c.fill = fill_light_teal
        c.alignment = center
        c.border = thin_border

        # E:F merged — hours
        ws.merge_cells(f"E{row}:F{row}")
        c = ws.cell(row=row, column=5)
        c.font = hours_font
        c.fill = fill_light_teal
        c.alignment = center
        c.border = thin_border
        ws.cell(row=row, column=6).fill = fill_light_teal
        ws.cell(row=row, column=6).border = thin_border

        # G:M merged — remarks
        ws.merge_cells(f"G{row}:M{row}")
        c = ws.cell(row=row, column=7)
        c.font = remarks_font
        c.fill = fill_lightest_teal
        c.alignment = left_wrap
        c.border = thin_border
        for col in range(7, 14):
            ws.cell(row=row, column=col).fill = fill_lightest_teal
            ws.cell(row=row, column=col).border = thin_border

    # ===================================================================
    # ROW 24 — Weekly Totals
    # ===================================================================
    ws.row_dimensions[24].height = 27.75
    totals_font = Font(bold=True, size=12, color=WHITE)

    ws.merge_cells("A24:C24")
    c = ws.cell(row=24, column=1, value="WEEKLY TOTALS")
    c.font = totals_font
    c.fill = fill_teal_dark
    c.alignment = center
    c.border = thin_border
    for col in [2, 3]:
        ws.cell(row=24, column=col).fill = fill_teal_dark
        ws.cell(row=24, column=col).border = thin_border
        ws.cell(row=24, column=col).font = totals_font

    # D24 = SUM(D17:D23)
    c = ws.cell(row=24, column=4, value="=SUM(D17:D23)")
    c.font = totals_font
    c.fill = fill_teal_dark
    c.alignment = center
    c.border = thin_border

    # E24:F24 merged = SUM(E17:E23)
    ws.merge_cells("E24:F24")
    c = ws.cell(row=24, column=5, value="=SUM(E17:E23)")
    c.font = totals_font
    c.fill = fill_teal_dark
    c.alignment = center
    c.border = thin_border
    ws.cell(row=24, column=6).fill = fill_teal_dark
    ws.cell(row=24, column=6).border = thin_border

    # G24:M24 merged empty
    ws.merge_cells("G24:M24")
    c = ws.cell(row=24, column=7)
    c.fill = fill_teal_dark
    c.border = thin_border
    for col in range(7, 14):
        ws.cell(row=24, column=col).fill = fill_teal_dark
        ws.cell(row=24, column=col).border = thin_border

    # ===================================================================
    # ROW 31 — Footer
    # ===================================================================
    ws.merge_cells("A31:K31")
    c = ws.cell(row=31, column=1)
    c.value = "Generated by COBREROS \u00b7 Repair Intelligence System \u00b7 Acme L&C Canada"
    c.font = Font(size=8, color=MUTED_TEXT)
    c.alignment = Alignment(horizontal="center", vertical="center")


def main():
    print(f"Opening {FILE_PATH} ...")
    wb = openpyxl.load_workbook(FILE_PATH, keep_vba=True)

    # Delete existing sheet if present
    if SHEET_NAME in wb.sheetnames:
        print(f"Deleting existing '{SHEET_NAME}' sheet ...")
        del wb[SHEET_NAME]

    # Create new sheet
    print(f"Creating new '{SHEET_NAME}' sheet ...")
    ws = wb.create_sheet(SHEET_NAME)

    build_sheet(ws)

    print(f"Saving {FILE_PATH} ...")
    wb.save(FILE_PATH)
    print("Done!")


if __name__ == "__main__":
    main()
