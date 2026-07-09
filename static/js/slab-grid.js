/* =============================================
   Slab Grid — Canvas-based defect location marker
   Tap to place, tap marker to remove.
   Supports colour-coded markers per defect type.
   Stores as JSON [{x_percent, y_percent, defect_type}]
   ============================================= */

class SlabGrid {
    constructor(container, onChange, defectTypes) {
        this.container = container;
        this.onChange = onChange || (() => {});
        this.markers = [];
        this.ghostMarkers = []; // Previous repair markers (grey, non-interactive)
        this.markerRadius = 12;
        this.activeType = 1; // default defect type
        this.slabImage = null; // Background slab photo
        this.flipped = false; // 180° flip for label orientation

        // defectTypes: [{key, code, colour, label, isX?}]
        this.defectTypes = defectTypes || [
            { key: 1, code: 'D1', colour: '#e74c3c' },
        ];

        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        container.innerHTML = '';
        container.appendChild(this.canvas);

        this._resize();
        window.addEventListener('resize', () => this._resize());

        // Touch & click
        this.canvas.addEventListener('click', (e) => this._handleTap(e));
        this.canvas.addEventListener('touchend', (e) => {
            e.preventDefault();
            const touch = e.changedTouches[0];
            const rect = this.canvas.getBoundingClientRect();
            this._handleTapAt(touch.clientX - rect.left, touch.clientY - rect.top);
        });
    }

    setActiveType(type) {
        this.activeType = type;
    }

    setGhostMarkers(markers) {
        this.ghostMarkers = markers ? JSON.parse(JSON.stringify(markers)) : [];
        this._draw();
    }

    setSlabImage(url) {
        if (!url) { this.slabImage = null; this._draw(); return; }
        const img = new Image();
        img.onload = () => { this.slabImage = img; this._draw(); };
        img.onerror = () => { this.slabImage = null; this._draw(); };
        img.src = url;
    }

    flip() {
        this.flipped = !this.flipped;
        this._draw();
    }

    _getTypeInfo(typeKey) {
        return this.defectTypes.find(dt => dt.key === typeKey) || this.defectTypes[0];
    }

    _resize() {
        // Slab is 1650mm x 3300mm = 1:2 aspect ratio (portrait)
        const SLAB_RATIO = 2; // height / width
        const containerW = this.container.clientWidth;
        const containerH = this.container.clientHeight || (containerW * SLAB_RATIO);

        // Fit within container keeping 1:2 aspect ratio
        let w, h;
        if (containerH / containerW > SLAB_RATIO) {
            w = containerW;
            h = Math.round(w * SLAB_RATIO);
        } else {
            h = containerH;
            w = Math.round(h / SLAB_RATIO);
        }

        const dpr = window.devicePixelRatio || 1;
        this.canvas.width = w * dpr;
        this.canvas.height = h * dpr;
        this.canvas.style.width = w + 'px';
        this.canvas.style.height = h + 'px';
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.displayWidth = w;
        this.displayHeight = h;
        this._draw();
    }

    _draw() {
        const ctx = this.ctx;
        const w = this.displayWidth;
        const h = this.displayHeight;

        // Slab background
        ctx.fillStyle = '#e8e0d4';
        ctx.fillRect(0, 0, w, h);

        if (this.slabImage) {
            // Draw the slab photo rotated from landscape to portrait
            ctx.save();
            ctx.translate(w / 2, h / 2);
            // Rotate 90° CW to convert landscape image to portrait canvas
            // Add 180° if flipped
            ctx.rotate(Math.PI / 2 + (this.flipped ? Math.PI : 0));
            // After 90° CW rotation: image width maps to canvas height, image height maps to canvas width
            const drawW = h; // image width stretches across canvas height
            const drawH = w; // image height stretches across canvas width
            ctx.drawImage(this.slabImage, -drawW / 2, -drawH / 2, drawW, drawH);
            ctx.restore();
        } else {
            // Generic veining (decorative fallback)
            ctx.strokeStyle = 'rgba(180, 165, 145, 0.4)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(w * 0.1, h * 0.3);
            ctx.quadraticCurveTo(w * 0.4, h * 0.1, w * 0.7, h * 0.5);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(w * 0.3, h * 0.8);
            ctx.quadraticCurveTo(w * 0.6, h * 0.6, w * 0.9, h * 0.7);
            ctx.stroke();
        }

        // Grid lines — centre cross dividing slab into quadrants
        ctx.strokeStyle = 'rgba(0,0,0,0.1)';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(w / 2, 0);
        ctx.lineTo(w / 2, h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, h / 2);
        ctx.lineTo(w, h / 2);
        ctx.stroke();

        // Border
        ctx.strokeStyle = 'rgba(0,0,0,0.2)';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, w - 2, h - 2);

        // Label indicator always at bottom — auto-contrast
        const labelY = h - 12;
        const labelBoxY = h - 22;
        const labelBoxH = 20;
        // Sample brightness of bottom strip to pick contrast
        let isDark = false;
        try {
            const dpr = window.devicePixelRatio || 1;
            const sampleData = ctx.getImageData(
                Math.round(w * 0.3 * dpr), Math.round(labelBoxY * dpr),
                Math.round(w * 0.4 * dpr), Math.round(labelBoxH * dpr)
            ).data;
            let totalBright = 0, count = 0;
            for (let i = 0; i < sampleData.length; i += 16) { // sample every 4th pixel
                totalBright += (sampleData[i] * 0.299 + sampleData[i+1] * 0.587 + sampleData[i+2] * 0.114);
                count++;
            }
            isDark = count > 0 && (totalBright / count) < 128;
        } catch {}
        ctx.fillStyle = isDark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.15)';
        ctx.fillRect(w * 0.25, labelBoxY, w * 0.5, labelBoxH);
        ctx.fillStyle = isDark ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.6)';
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('LABEL', w / 2, labelY);

        // Ghost markers (previous repair — grey, non-interactive)
        this.ghostMarkers.forEach((m) => {
            const x = m.x_percent * w / 100;
            const y = m.y_percent * h / 100;
            const typeInfo = this._getTypeInfo(m.defect_type);

            if (typeInfo && typeInfo.isX) {
                const sz = this.markerRadius;
                ctx.strokeStyle = '#aaa';
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.moveTo(x - sz, y - sz);
                ctx.lineTo(x + sz, y + sz);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(x + sz, y - sz);
                ctx.lineTo(x - sz, y + sz);
                ctx.stroke();
            } else {
                ctx.beginPath();
                ctx.arc(x, y, this.markerRadius, 0, Math.PI * 2);
                ctx.fillStyle = '#bbb';
                ctx.globalAlpha = 0.5;
                ctx.fill();
                ctx.globalAlpha = 1;
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 1.5;
                ctx.stroke();
            }
        });

        // Active markers
        this.markers.forEach((m, i) => {
            const x = m.x_percent * w / 100;
            const y = m.y_percent * h / 100;
            const typeInfo = this._getTypeInfo(m.defect_type);

            if (typeInfo && typeInfo.isX) {
                // Draw black X for "did not repair"
                const sz = this.markerRadius;
                ctx.strokeStyle = typeInfo.colour;
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.moveTo(x - sz, y - sz);
                ctx.lineTo(x + sz, y + sz);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(x + sz, y - sz);
                ctx.lineTo(x - sz, y + sz);
                ctx.stroke();
            } else {
                // Draw coloured dot
                const colour = typeInfo ? typeInfo.colour : '#e74c3c';
                ctx.beginPath();
                ctx.arc(x, y, this.markerRadius, 0, Math.PI * 2);
                ctx.fillStyle = colour;
                ctx.globalAlpha = 0.85;
                ctx.fill();
                ctx.globalAlpha = 1;
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 2;
                ctx.stroke();

                // Number label
                ctx.fillStyle = '#fff';
                ctx.font = 'bold 11px sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(i + 1), x, y);
            }
        });
    }

    _handleTap(e) {
        const rect = this.canvas.getBoundingClientRect();
        this._handleTapAt(e.clientX - rect.left, e.clientY - rect.top);
    }

    _handleTapAt(px, py) {
        const w = this.displayWidth;
        const h = this.displayHeight;

        // Check if tapping an existing marker to remove it
        for (let i = this.markers.length - 1; i >= 0; i--) {
            const m = this.markers[i];
            const mx = m.x_percent * w / 100;
            const my = m.y_percent * h / 100;
            const dist = Math.sqrt((px - mx) ** 2 + (py - my) ** 2);
            if (dist <= this.markerRadius + 6) {
                this.markers.splice(i, 1);
                this._draw();
                this.onChange(this.getMarkers());
                return;
            }
        }

        // Place new marker with active defect type
        const xPct = Math.round(px / w * 1000) / 10;
        const yPct = Math.round(py / h * 1000) / 10;
        this.markers.push({ x_percent: xPct, y_percent: yPct, defect_type: this.activeType });
        this._draw();
        this.onChange(this.getMarkers());
    }

    removeMarker(index) {
        if (index >= 0 && index < this.markers.length) {
            this.markers.splice(index, 1);
            this._draw();
            this.onChange(this.getMarkers());
        }
    }

    getMarkers() {
        return JSON.parse(JSON.stringify(this.markers));
    }

    setMarkers(markers) {
        this.markers = markers ? JSON.parse(JSON.stringify(markers)) : [];
        this._draw();
    }

    clear() {
        this.markers = [];
        this._draw();
        this.onChange([]);
    }
}
