/* =============================================
   Barcode Scanner — Code 128 / Acme barcodes
   Parses: CB0023551-0482
     CB    = Line 2 (CA = Line 1)
     00235 = Lot number (first 5 after prefix)
     51    = Pattern ref (ignored)
     0482  = Slab number (after hyphen)
   ============================================= */

const BarcodeScanner = {
    scanner: null,
    _onResult: null,
    _onCancel: null,
    _nativeDetector: null,
    _nativeStream: null,
    _nativeAnimFrame: null,

    parseBarcode(raw) {
        if (!raw || raw.length < 9) return null;
        const cleaned = raw.trim().toUpperCase();

        // Format: CB0025901-0575
        //   CB     = Line (CA=1, CB=2)
        //   002590 = Lot number (6 digits, strip leading zeros)
        //   1      = Pattern ref (ignored)
        //   -0575  = Slab number (after hyphen, optional if scanner misses it)
        const match = cleaned.match(/^(C[AB])(\d{6})\d(?:-(\d+))?$/);
        if (!match) return null;

        const prefix = match[1];
        const line = prefix === 'CA' ? 1 : prefix === 'CB' ? 2 : null;
        const lot_number = match[2].replace(/^0+/, '') || '0';
        const slab_number = match[3] || '';

        return {
            line,
            lot_number,
            slab_number,
            barcode_raw: raw,
        };
    },

    _hasCamera() {
        return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    },

    _hasNativeBarcodeAPI() {
        return typeof BarcodeDetector !== 'undefined';
    },

    async startScan(onResult, onCancel) {
        this._onResult = onResult;
        this._onCancel = onCancel;

        if (!this._hasCamera()) {
            return this._startPhotoScan();
        }

        // Try Chrome's native BarcodeDetector first (much better for 1D barcodes)
        if (this._hasNativeBarcodeAPI()) {
            return this._startNativeScan();
        }

        return this._startLiveScan();
    },

    // Native BarcodeDetector API (Chrome 83+, best for 1D codes)
    async _startNativeScan() {
        const overlay = document.createElement('div');
        overlay.className = 'scanner-overlay';
        overlay.id = 'scanner-overlay';
        overlay.innerHTML = `
            <div style="width:90%;max-width:400px;position:relative;">
                <video id="scanner-video" autoplay playsinline style="width:100%;border-radius:8px;"></video>
                <div style="position:absolute;top:40%;left:5%;right:5%;height:20%;border:2px solid #e67e22;border-radius:4px;pointer-events:none;"></div>
            </div>
            <button class="scanner-cancel" id="scanner-cancel-btn">Cancel</button>
        `;
        document.body.appendChild(overlay);

        document.getElementById('scanner-cancel-btn').addEventListener('click', () => {
            this._stopNativeScan();
            if (this._onCancel) this._onCancel();
        });

        try {
            this._nativeDetector = new BarcodeDetector({
                formats: ['code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a'],
            });

            this._nativeStream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
            });

            const video = document.getElementById('scanner-video');
            video.srcObject = this._nativeStream;
            await video.play();

            const detectLoop = async () => {
                if (!this._nativeStream) return;
                try {
                    const barcodes = await this._nativeDetector.detect(video);
                    if (barcodes.length > 0) {
                        const text = barcodes[0].rawValue;
                        this._stopNativeScan();
                        if (this._onResult) this._onResult(text);
                        return;
                    }
                } catch (e) {}
                this._nativeAnimFrame = requestAnimationFrame(detectLoop);
            };
            this._nativeAnimFrame = requestAnimationFrame(detectLoop);
        } catch (err) {
            this._stopNativeScan();
            if (this._onCancel) this._onCancel();
            throw new Error('Scanner error: ' + (err?.message || err));
        }
    },

    _stopNativeScan() {
        if (this._nativeAnimFrame) {
            cancelAnimationFrame(this._nativeAnimFrame);
            this._nativeAnimFrame = null;
        }
        if (this._nativeStream) {
            this._nativeStream.getTracks().forEach(t => t.stop());
            this._nativeStream = null;
        }
        this._nativeDetector = null;
        this._removeOverlay();
    },

    // html5-qrcode fallback
    async _startLiveScan() {
        const overlay = document.createElement('div');
        overlay.className = 'scanner-overlay';
        overlay.id = 'scanner-overlay';
        overlay.innerHTML = `
            <div id="scanner-reader" style="width:90%;max-width:400px;"></div>
            <button class="scanner-cancel" id="scanner-cancel-btn">Cancel</button>
        `;
        document.body.appendChild(overlay);

        document.getElementById('scanner-cancel-btn').addEventListener('click', () => {
            this.stopScan();
            if (this._onCancel) this._onCancel();
        });

        try {
            if (typeof Html5Qrcode === 'undefined') {
                await this._loadLibrary();
            }

            this.scanner = new Html5Qrcode('scanner-reader', {
                formatsToSupport: [
                    Html5QrcodeSupportedFormats.CODE_128,
                    Html5QrcodeSupportedFormats.CODE_39,
                    Html5QrcodeSupportedFormats.EAN_13,
                ],
            });
            await this.scanner.start(
                { facingMode: 'environment' },
                { fps: 15 },
                (decodedText) => {
                    this.stopScan();
                    if (this._onResult) this._onResult(decodedText);
                },
                () => {}
            );
        } catch (err) {
            this.stopScan();
            if (this._onCancel) this._onCancel();
            throw new Error('Scanner error: ' + (err?.message || err));
        }
    },

    // Photo fallback for HTTP (no camera stream)
    async _startPhotoScan() {
        if (typeof Html5Qrcode === 'undefined') {
            await this._loadLibrary();
        }

        return new Promise((resolve, reject) => {
            const overlay = document.createElement('div');
            overlay.className = 'scanner-overlay';
            overlay.id = 'scanner-overlay';
            overlay.innerHTML = `
                <div style="text-align:center;padding:20px;">
                    <p style="color:#fff;margin-bottom:16px;font-size:16px;">Take a photo of the barcode</p>
                    <label style="display:inline-block;padding:14px 28px;background:#e67e22;color:#fff;border-radius:8px;font-size:16px;cursor:pointer;">
                        Open Camera
                        <input type="file" accept="image/*" capture="environment" id="scanner-file-input" style="display:none;">
                    </label>
                    <br>
                    <button class="scanner-cancel" id="scanner-cancel-btn" style="margin-top:16px;">Cancel</button>
                </div>
            `;
            document.body.appendChild(overlay);

            document.getElementById('scanner-cancel-btn').addEventListener('click', () => {
                this._removeOverlay();
                if (this._onCancel) this._onCancel();
                resolve();
            });

            document.getElementById('scanner-file-input').addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) {
                    this._removeOverlay();
                    if (this._onCancel) this._onCancel();
                    resolve();
                    return;
                }

                try {
                    const scanner = new Html5Qrcode('scanner-overlay');
                    const result = await scanner.scanFileV2(file, true);
                    scanner.clear();
                    this._removeOverlay();
                    if (this._onResult) this._onResult(result.decodedText);
                    resolve();
                } catch (err) {
                    this._removeOverlay();
                    reject(new Error('Could not read barcode. Make sure it fills the photo and is in focus.'));
                }
            });
        });
    },

    _removeOverlay() {
        const overlay = document.getElementById('scanner-overlay');
        if (overlay) overlay.remove();
    },

    async stopScan() {
        this._stopNativeScan();
        try {
            if (this.scanner) {
                await this.scanner.stop();
                this.scanner.clear();
                this.scanner = null;
            }
        } catch (e) {}
        this._removeOverlay();
    },

    async _loadLibrary() {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '/static/lib/html5-qrcode.min.js';
            script.onload = resolve;
            script.onerror = () => {
                const cdn = document.createElement('script');
                cdn.src = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
                cdn.onload = resolve;
                cdn.onerror = reject;
                document.head.appendChild(cdn);
            };
            document.head.appendChild(script);
        });
    }
};
