"""
Server-side label scanning — barcode decode + OCR + DB lookup.

Phase 1: zxing-cpp + pyzbar multi-scale barcode cascade → DB lookup
Phase 2: EasyOCR fallback for barcode text, colour, defect, date
Phase 3: HSV red-ink isolation for thickness → manual confirm (future)
"""

import re
import cv2
import numpy as np
import zxingcpp
from pyzbar.pyzbar import decode, ZBarSymbol

from .database import get_connection

# Barcode pattern: CB0025901-0575 (strict, for physical barcode decode)
BARCODE_RE = re.compile(r'^(C[AB])(\d{6})\d-(\d{3,5})$')

# OCR barcode pattern: looser, handles O→0 misreads, partial matches
OCR_BARCODE_RE = re.compile(r'C[ABO0][O0]\d{4,6}\d?[-–]?\d{2,5}', re.IGNORECASE)

# Known colours
KNOWN_COLOURS = [
    'Alpine', 'Artisan Grey', 'Aurora', 'Cascade', 'Coast',
    'Meridian', 'Monsoon', 'Oceana', 'Ridge', 'Slate',
    'Storm', 'Summit', 'Tundra', 'Whistler Gold', 'Whistler',
]
KNOWN_COLOURS_UPPER = {c.upper(): c for c in KNOWN_COLOURS}

# Defect phrase → code mapping (longest-first matching)
DEFECT_MAP = {
    'contamination_black': 'CB',
    'contamination black': 'CB',
    'contamination back':  'CB',
    'contamination':       'C',
    'discolouration':      'DS',
    'discoloration':       'DS',
    'dry spot':            'DS',
    'foreign material':    'FM',
    'open crack':          'OC',
    'stain':               'ST',
    'translucency':        'TR',
    'visible back':        'VB',
    'void pinhole':        'VP',
    'pinhole':             'VP',
    'void through':        'VT',
    'not cured':           'NC',
    'press break':         'PB',
    'chip lamination':     'CL',
    'chip/lamination':     'CL',
    'slab press break':    'SPB',
}
DEFECT_PHRASES = sorted(DEFECT_MAP.keys(), key=len, reverse=True)

# Date pattern
DATE_RE = re.compile(r'\b(\d{1,2})[/\\](\d{1,2})[/\\](\d{4})\b')

# Lazy-loaded EasyOCR reader
_ocr_reader = None


def _get_ocr_reader():
    global _ocr_reader
    if _ocr_reader is None:
        import easyocr
        _ocr_reader = easyocr.Reader(['en'], gpu=False, verbose=False)
    return _ocr_reader


def _release_ocr_reader():
    """Free OCR model memory after scan."""
    global _ocr_reader
    _ocr_reader = None


def preload_ocr():
    """No-op — OCR loads on demand and releases after use to save memory."""
    pass


def parse_barcode_text(raw):
    """Parse structured fields from barcode string like CB0025901-0575."""
    if not raw:
        return None
    cleaned = raw.strip().upper()
    # Normalize OCR misreads: O→0
    cleaned = cleaned.replace('O', '0', 2)  # first two chars after C might be O
    # Re-check: force C[AB] prefix
    if len(cleaned) >= 2:
        cleaned = 'C' + cleaned[1:]  # keep C
        if cleaned[1] not in ('A', 'B'):
            # CB is line 2, most common
            cleaned = 'CB' + cleaned[2:]
    m = BARCODE_RE.match(cleaned)
    if not m:
        return None
    prefix = m.group(1)
    line = 1 if prefix == 'CA' else 2
    lot_number = m.group(2).lstrip('0') or '0'
    slab_number = m.group(3).lstrip('0') or '0'
    return {
        'line': line,
        'lot_number': lot_number,
        'slab_number': slab_number,
        'barcode_raw': raw,
    }


def decode_barcode_from_image(gray):
    """Try barcode decode on a grayscale image. Returns raw string or None."""
    h, w = gray.shape

    for scale in [0.5, 1.0]:
        sw, sh = int(w * scale), int(h * scale)
        if sw < 50 or sh < 50:
            continue
        resized = cv2.resize(gray, (sw, sh))

        # Try zxing first (faster), then pyzbar as fallback
        variants = [resized, cv2.threshold(
            cv2.GaussianBlur(resized, (5, 5), 0),
            0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU
        )[1]]

        for processed in variants:
            try:
                results = zxingcpp.read_barcodes(processed)
                for r in results:
                    text = r.text.strip()
                    if BARCODE_RE.match(text.upper()):
                        return text
            except Exception:
                pass

        # pyzbar fallback — only on original (not thresholded)
        try:
            results = decode(resized, symbols=[ZBarSymbol.CODE128])
            for r in results:
                text = r.data.decode('utf-8').strip()
                if BARCODE_RE.match(text.upper()):
                    return text
        except Exception:
            pass

    return None


def decode_barcode(img_bytes):
    """Multi-scale barcode decode with rotation. Returns (raw_string, oriented_img) or (None, img)."""
    arr = np.frombuffer(img_bytes, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        return None, None

    # Downscale large images for faster barcode decode
    h, w = img.shape[:2]
    max_side = max(h, w)
    if max_side > 1600:
        scale = 1600 / max_side
        img = cv2.resize(img, (int(w * scale), int(h * scale)))

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    # Try original orientation first, then rotations
    rotations = [
        (None, gray, img),
        (cv2.ROTATE_90_COUNTERCLOCKWISE, None, None),
        (cv2.ROTATE_90_CLOCKWISE, None, None),
        (cv2.ROTATE_180, None, None),
    ]

    for rot, gray_variant, img_variant in rotations:
        if rot is not None:
            gray_variant = cv2.rotate(gray, rot)
            img_variant = cv2.rotate(img, rot)
        result = decode_barcode_from_image(gray_variant)
        if result:
            return result, img_variant

    # No barcode found — return original image for OCR
    return None, img


def orient_for_ocr(img):
    """Ensure image is portrait (h > w). Returns oriented colour image."""
    h, w = img.shape[:2]
    if w > h:
        # Landscape — try CCW first (most common phone orientation)
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def run_ocr(img):
    """Run EasyOCR on a colour image. Returns list of (text, confidence)."""
    reader = _get_ocr_reader()
    # Downscale for faster OCR if needed
    h, w = img.shape[:2]
    max_side = max(h, w)
    if max_side > 1200:
        scale = 1200 / max_side
        img = cv2.resize(img, (int(w * scale), int(h * scale)))
    # Convert BGR to RGB for EasyOCR
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    results = reader.readtext(rgb)
    return [(text, conf) for _, text, conf in results]


def extract_barcode_from_ocr(ocr_results):
    """Find barcode text in OCR results."""
    for text, conf in ocr_results:
        m = OCR_BARCODE_RE.search(text)
        if m:
            raw = m.group()
            # Normalize: O→0, ensure hyphen
            cleaned = raw.upper().replace('O', '0')
            if '-' not in cleaned and '–' not in cleaned and len(cleaned) >= 10:
                cleaned = cleaned[:9] + '-' + cleaned[9:]
            elif '–' in cleaned:
                cleaned = cleaned.replace('–', '-')
            parsed = parse_barcode_text(cleaned)
            if parsed:
                return parsed
    return None


def extract_colour_from_ocr(ocr_results):
    """Find colour name in OCR results."""
    all_text_upper = ' '.join(text for text, _ in ocr_results).upper()
    # Check each known colour (longest first for "Whistler Gold" before "Whistler")
    for colour_upper, colour in sorted(KNOWN_COLOURS_UPPER.items(), key=lambda x: len(x[0]), reverse=True):
        if colour_upper in all_text_upper:
            return colour
    # Also check split across fragments (e.g., "AUK" at end + "MONT" somewhere)
    # Not needed — the full name is usually in the header line
    return None


def extract_defect_from_ocr(ocr_results):
    """Find defect type in OCR results."""
    all_text_lower = ' '.join(text for text, _ in ocr_results).lower()
    # Normalize: underscores→spaces, collapse whitespace
    all_text_normalized = re.sub(r'[_\s]+', ' ', all_text_lower)
    # Also try with underscores preserved (some OCR reads "contamination_black" as one word)
    for phrase in DEFECT_PHRASES:
        phrase_normalized = re.sub(r'[_\s]+', ' ', phrase)
        if phrase in all_text_lower or phrase_normalized in all_text_normalized:
            return DEFECT_MAP[phrase]
    # Fuzzy fallback: check individual OCR regions for close matches
    # Handles common OCR misreads like D→J, S→5, etc.
    for text, conf in ocr_results:
        t = text.strip().lower().replace('_', ' ')
        # "Jry Spot" → "dry spot", "0pen crack" → "open crack"
        for phrase in DEFECT_PHRASES:
            if len(t) >= len(phrase) - 2 and len(t) <= len(phrase) + 2:
                # Check if at least 70% of characters match
                matches = sum(1 for a, b in zip(t, phrase) if a == b)
                if matches >= len(phrase) * 0.7:
                    return DEFECT_MAP[phrase]
    return None


def extract_date_from_ocr(ocr_results):
    """Find date in OCR results. Returns M/D/YYYY format."""
    for text, conf in ocr_results:
        m = DATE_RE.search(text)
        if m:
            month, day, year = m.group(1), m.group(2), m.group(3)
            yr = int(year)
            if 2020 <= yr <= 2030:
                return f"{int(month)}/{int(day)}/{year}"
    return None


def check_ocr_orientation(img):
    """
    Run OCR on both portrait orientations, return (best_img, ocr_results).
    Picks the orientation that finds more recognizable fields.
    """
    h, w = img.shape[:2]

    if w <= h:
        # Already portrait — just run OCR
        ocr = run_ocr(img)
        return img, ocr

    # Landscape — try both rotations
    ccw = cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    ocr_ccw = run_ocr(ccw)

    # Score: count how many key fields we found
    score_ccw = 0
    if extract_colour_from_ocr(ocr_ccw):
        score_ccw += 1
    if extract_barcode_from_ocr(ocr_ccw):
        score_ccw += 1
    if extract_defect_from_ocr(ocr_ccw):
        score_ccw += 1

    # If CCW found at least 2 fields, use it (avoid slower CW test)
    if score_ccw >= 2:
        return ccw, ocr_ccw

    # Try CW
    cw = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    ocr_cw = run_ocr(cw)

    score_cw = 0
    if extract_colour_from_ocr(ocr_cw):
        score_cw += 1
    if extract_barcode_from_ocr(ocr_cw):
        score_cw += 1
    if extract_defect_from_ocr(ocr_cw):
        score_cw += 1

    if score_cw > score_ccw:
        return cw, ocr_cw
    return ccw, ocr_ccw


def lookup_colour_from_db(lot_number):
    """Look up colour from existing repairs with same lot number."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT colour FROM repairs WHERE lot_number = ? AND colour IS NOT NULL "
            "ORDER BY id DESC LIMIT 1",
            (lot_number,)
        ).fetchone()
        return row['colour'] if row else None
    finally:
        conn.close()


def scan_label(img_bytes):
    """
    Full label scan pipeline.
    Phase 1: Barcode decode (fast) → parse fields + DB colour lookup
    Phase 2: EasyOCR fallback for any missing fields
    Returns dict with fields + confidence info.
    """
    result = {
        'barcode_raw': None,
        'line': None,
        'lot_number': None,
        'slab_number': None,
        'colour': None,
        'thickness_mm': None,
        'defect_type_1': None,
        'date_sent_to_repair': None,
        'barcode_decoded': False,
    }

    # Phase 1: Barcode decode (tries all rotations)
    raw_barcode, oriented_img = decode_barcode(img_bytes)
    if raw_barcode:
        parsed = parse_barcode_text(raw_barcode)
        if parsed:
            result.update(parsed)
            result['barcode_decoded'] = True

            # DB lookup for colour
            colour = lookup_colour_from_db(parsed['lot_number'])
            if colour:
                result['colour'] = colour

    # Phase 2: OCR for remaining fields
    if oriented_img is not None:
        needs_ocr = (
            not result['barcode_decoded'] or
            not result['colour']
        )

        if needs_ocr:
            best_img, ocr_results = check_ocr_orientation(oriented_img)

            # Fill missing barcode from OCR
            if not result['barcode_decoded']:
                ocr_barcode = extract_barcode_from_ocr(ocr_results)
                if ocr_barcode:
                    result.update(ocr_barcode)
                    result['barcode_decoded'] = True
                    # Try DB colour lookup with OCR-extracted lot
                    if not result['colour']:
                        colour = lookup_colour_from_db(ocr_barcode['lot_number'])
                        if colour:
                            result['colour'] = colour

            # Fill colour from OCR if still missing
            if not result['colour']:
                result['colour'] = extract_colour_from_ocr(ocr_results)

            # Fill defect type from OCR
            if not result['defect_type_1']:
                result['defect_type_1'] = extract_defect_from_ocr(ocr_results)

            # Fill date from OCR
            if not result['date_sent_to_repair']:
                result['date_sent_to_repair'] = extract_date_from_ocr(ocr_results)

    # Phase 3: thickness is manual confirm only (no AI pre-fill)

    # Free OCR model memory
    _release_ocr_reader()

    return result
