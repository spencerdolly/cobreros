/* =============================================
   OCR — Tesseract.js for thickness, date & full-label scan
   Lazy-loads on first use. Manual fallback always available.
   Worker is terminated after each scan to free memory on mobile.
   ============================================= */

// ---- Label parser: extracts structured fields from raw OCR text ----
const LabelParser = {
    // Map of lowercase phrases → defect codes
    _defectMap: {
        'contamination black':  'CB',
        'contamination_black':  'CB',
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
    },

    parse(rawText) {
        const fields = {};
        const text = rawText || '';

        // Colour: always try fuzzy matching against known colours first (most reliable)
        fields.colour = this._fuzzyMatchColour(text);

        // Also try pattern match "COLOUR_30mm" to extract the nominal header thickness
        let headerThickness = null;
        const colourMatch = text.match(/([A-Za-z][A-Za-z\s]+?)[_\s](\d+)\s*mm/i);
        if (colourMatch) {
            if (!fields.colour) fields.colour = colourMatch[1].trim();
            headerThickness = colourMatch[2]; // e.g. "30" from "SOHO_30mm"
        }

        // Barcode text: appears twice on label — cross-reference for accuracy
        // Also handle OCR misreads: O→0, I→1, S→5, etc.
        const barcodeMatches = text.match(/C[AB]\d{5,7}-?\d{2,5}/gi) || [];
        // Also try "Lot #:" prefix pattern
        const lotPrefixMatch = text.match(/Lot\s*#?\s*:?\s*(C[AB]\d{5,7}-?\d{2,5})/i);
        if (lotPrefixMatch && !barcodeMatches.includes(lotPrefixMatch[1])) {
            barcodeMatches.push(lotPrefixMatch[1]);
        }

        if (barcodeMatches.length > 0) {
            // Parse all matches and pick the most common lot/slab combo
            const candidates = [];
            for (const raw of barcodeMatches) {
                // Normalize: ensure hyphen exists (OCR might drop it)
                let cleaned = raw.toUpperCase();
                if (!cleaned.includes('-') && cleaned.length >= 10) {
                    cleaned = cleaned.slice(0, 9) + '-' + cleaned.slice(9);
                }
                const parsed = BarcodeScanner.parseBarcode(cleaned);
                if (parsed) candidates.push({ ...parsed, barcode_raw: raw });
            }

            if (candidates.length > 0) {
                // If multiple readings agree, use that; otherwise use first
                let best = candidates[0];
                if (candidates.length >= 2) {
                    // Find lot/slab that appears most frequently
                    const votes = {};
                    candidates.forEach(c => {
                        const key = c.lot_number + '-' + c.slab_number;
                        votes[key] = (votes[key] || 0) + 1;
                    });
                    const topKey = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
                    best = candidates.find(c => c.lot_number + '-' + c.slab_number === topKey) || best;
                }
                fields.line = best.line;
                fields.lot_number = best.lot_number;
                fields.slab_number = best.slab_number;
                fields.barcode_raw = best.barcode_raw;
            }
        }

        // Thickness: The actual thickness is handwritten in red next to printed "mm"
        // near the "RP" section. OCR may read "30.1" as "30.1", "301", "30 1", "30|1", etc.
        // Header has nominal like "30mm" which we must skip.
        // Also skip slab dimensions like "1.65X3.3" from the header.
        let best = null;

        // Extract slab dimensions from header to exclude (e.g. "1.65X3.3" or "1.65x3.3")
        const dimsMatch = text.match(/(\d+\.?\d*)\s*[xX×]\s*(\d+\.?\d*)/);
        const dimVals = dimsMatch ? [dimsMatch[1], dimsMatch[2]] : [];

        // Strategy 1: Look for "XX.X mm" pattern (decimal followed by mm)
        const thickWithMm = text.match(/(\d+[.\s·,]\d+)\s*mm/gi);
        if (thickWithMm) {
            for (const m of thickWithMm) {
                // Normalize separators: space, middot, comma → decimal point
                let val = m.match(/(\d+[.\s·,]\d+)/)[1].replace(/[\s·,]/g, '.');
                const num = parseFloat(val);
                if (num >= 10 && num <= 50 && !dimVals.includes(val)) { best = val; break; }
            }
        }

        // Strategy 2: Look for any decimal XX.X in the 10-50 range (not in header dims)
        if (!best) {
            const allDecimals = text.match(/\d+[.\s·,]\d+/g);
            if (allDecimals) {
                for (const raw of allDecimals) {
                    const val = raw.replace(/[\s·,]/g, '.');
                    const num = parseFloat(val);
                    if (num >= 10 && num <= 50 && !dimVals.includes(val)) { best = val; break; }
                }
            }
        }

        // Strategy 3: "30 1" or "301" near "mm" — OCR misread of "30.1"
        if (!best) {
            const nearMm = text.match(/(\d{2,3})\s*mm/gi);
            if (nearMm) {
                for (const m of nearMm) {
                    const digits = m.match(/(\d{2,3})/)[1];
                    if (headerThickness && digits === headerThickness) continue;
                    if (digits.length === 3) {
                        // "301" → "30.1"
                        const val = digits.slice(0, 2) + '.' + digits.slice(2);
                        const num = parseFloat(val);
                        if (num >= 10 && num <= 50) { best = val; break; }
                    }
                }
            }
        }

        // Strategy 4: fallback — integer "XX mm" that isn't the header nominal
        if (!best) {
            const intMatches = text.match(/(\d+)\s*mm/gi);
            if (intMatches) {
                for (const m of intMatches) {
                    const val = m.match(/(\d+)/)[1];
                    if (headerThickness && val === headerThickness) continue;
                    const num = parseInt(val);
                    if (num >= 10 && num <= 50) { best = val; break; }
                }
            }
        }
        if (best) fields.thickness_mm = best;

        // Date: M/DD/YYYY or MM/DD/YYYY
        const dateMatch = text.match(/\b(\d{1,2}\/\d{1,2}\/\d{4})\b/);
        if (dateMatch) {
            fields.date_sent_to_repair = dateMatch[1];
        }

        // Defect type: longest-match substring search
        const lower = text.toLowerCase();
        // Sort phrases longest-first so "contamination back" matches before "contamination"
        const phrases = Object.keys(this._defectMap).sort((a, b) => b.length - a.length);
        for (const phrase of phrases) {
            if (lower.includes(phrase)) {
                fields.defect_type_1 = this._defectMap[phrase];
                break;
            }
        }

        return fields;
    },

    // Fuzzy match: look for any known colour name in OCR text (case-insensitive)
    _fuzzyMatchColour(text) {
        const KNOWN = [
            'Alpine', 'Artisan Grey', 'Aurora', 'Cascade', 'Coast',
            'Meridian', 'Monsoon', 'Oceana', 'Ridge', 'Slate',
            'Storm', 'Summit', 'Tundra', 'Whistler Gold', 'Whistler',
        ];
        const upper = text.toUpperCase();
        // Check longest names first to match "Whistler Gold" before "Whistler"
        const sorted = [...KNOWN].sort((a, b) => b.length - a.length);
        for (const name of sorted) {
            if (upper.includes(name.toUpperCase())) {
                return name;
            }
        }
        return null;
    },
};

const OCR = {
    worker: null,
    loading: false,
    _onProgress: null,

    async _createWorker() {
        if (typeof Tesseract === 'undefined') {
            await this._loadLibrary();
        }
        return await Tesseract.createWorker('eng', 1, {
            logger: (m) => {
                if (this._onProgress && m.status === 'recognizing text') {
                    this._onProgress(35 + Math.round(m.progress * 50), 'Reading text...');
                }
            },
        });
    },

    async _terminateWorker() {
        if (this.worker) {
            try { await this.worker.terminate(); } catch {}
            this.worker = null;
        }
    },

    async _loadLibrary() {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
        });
    },

    async captureAndRecognize(type = 'thickness') {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/*';
            input.capture = 'environment';

            input.onchange = async (e) => {
                const file = e.target.files[0];
                if (!file) { resolve(null); return; }

                try {
                    const result = await this.recognize(file, type);
                    resolve(result);
                } catch (err) {
                    resolve({ text: '', confidence: 0, error: err.message });
                }
            };

            input.click();
        });
    },

    async recognize(imageSource, type = 'thickness') {
        const worker = await this._createWorker();

        try {
            const img = await this._loadImage(imageSource);

            // Cap dimensions — small target for single-field OCR
            const MAX_DIM = 1200;
            let w = img.width, h = img.height;
            const maxSide = Math.max(w, h);
            if (maxSide > MAX_DIM) {
                const scale = MAX_DIM / maxSide;
                w = Math.round(w * scale);
                h = Math.round(h * scale);
            }

            let canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, w, h);
            img.src = '';

            // Convert using min-channel: captures ALL ink colours (red, blue, black)
            // Red ink (255,0,0) → min=0 → black. White (255,255,255) → 255 → white.
            const imageData = ctx.getImageData(0, 0, w, h);
            const data = imageData.data;
            for (let i = 0; i < data.length; i += 4) {
                const mn = Math.min(data[i], data[i+1], data[i+2]);
                const val = mn < 140 ? 0 : 255;
                data[i] = data[i+1] = data[i+2] = val;
            }
            ctx.putImageData(imageData, 0, 0);

            const whitelist = type === 'thickness' ? '0123456789.' : '0123456789/';
            await worker.setParameters({ tessedit_char_whitelist: whitelist });

            const { data: result } = await worker.recognize(canvas);

            // Free canvas
            canvas.width = 1;
            canvas.height = 1;
            canvas = null;

            let text = result.text.trim().replace(/[^0-9./]/g, '');

            return {
                text,
                confidence: result.confidence,
                needsReview: result.confidence < 70,
            };
        } finally {
            try { await worker.terminate(); } catch {}
        }
    },

    async scanFullLabel(onProgress) {
        const report = (pct, label) => {
            if (onProgress) onProgress(pct, label);
        };

        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/*';
            input.capture = 'environment';

            input.onchange = async (e) => {
                const file = e.target.files[0];
                if (!file) { resolve(null); return; }

                let worker = null;
                try {
                    report(5, 'Loading OCR engine...');
                    worker = await this._createWorker();

                    report(15, 'Preparing image...');
                    const img = await this._loadImage(file);

                    // Fit image within memory-safe bounds
                    const MAX_DIM = 1800;
                    const MIN_WIDTH = 1200;
                    let scale = 1;
                    if (img.width < MIN_WIDTH) {
                        scale = MIN_WIDTH / img.width;
                    }
                    const scaledW = img.width * scale;
                    const scaledH = img.height * scale;
                    const maxSide = Math.max(scaledW, scaledH);
                    if (maxSide > MAX_DIM) {
                        scale *= MAX_DIM / maxSide;
                    }
                    const w = Math.round(img.width * scale);
                    const h = Math.round(img.height * scale);

                    let canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    let ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, w, h);
                    img.src = '';

                    // Convert using min-channel: captures ALL ink colours (red, blue, black)
                    report(25, 'Reading label...');
                    const imageData = ctx.getImageData(0, 0, w, h);
                    const data = imageData.data;
                    for (let i = 0; i < data.length; i += 4) {
                        const mn = Math.min(data[i], data[i+1], data[i+2]);
                        data[i] = data[i+1] = data[i+2] = mn;
                    }
                    ctx.putImageData(imageData, 0, 0);

                    await worker.setParameters({ tessedit_char_whitelist: '' });
                    this._onProgress = report;
                    const ocrResult = await worker.recognize(canvas);
                    this._onProgress = null;

                    // Free canvas
                    canvas.width = 1;
                    canvas.height = 1;
                    canvas = null;
                    ctx = null;

                    report(90, 'Parsing fields...');
                    const raw = ocrResult.data.text.trim();
                    const fields = LabelParser.parse(raw);

                    report(100, 'Done');

                    resolve({
                        raw,
                        confidence: ocrResult.data.confidence,
                        fields,
                    });
                } catch (err) {
                    resolve({ raw: '', confidence: 0, fields: {}, error: err.message });
                } finally {
                    if (worker) {
                        try { await worker.terminate(); } catch {}
                    }
                }
            };

            input.click();
        });
    },

    _loadImage(source) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                if (img._objectUrl) {
                    URL.revokeObjectURL(img._objectUrl);
                    img._objectUrl = null;
                }
                resolve(img);
            };
            img.onerror = reject;
            if (source instanceof File || source instanceof Blob) {
                const url = URL.createObjectURL(source);
                img._objectUrl = url;
                img.src = url;
            } else {
                img.src = source;
            }
        });
    },
};
