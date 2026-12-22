/**
 * /src/components/SignaturePad.js
 * Unterschrift zeichnen — Maus, Finger oder Stift (Pointer Events), Linien geglättet.
 * toDataURL() liefert ein PNG mit transparentem Hintergrund, auf die Unterschrift zugeschnitten.
 *
 *   const pad = new SignaturePad(canvasEl, { onChange: (empty) => … });
 *   pad.clear(); pad.isEmpty(); pad.toDataURL(); pad.destroy();
 */

export class SignaturePad {
    constructor(canvas, { color = '#0f172a', width = 2.4, onChange = null } = {}) {
        this.canvas = canvas;
        this.color = color;
        this.lineWidth = width;
        this.onChange = onChange;
        this.strokes = [];        // [[{x,y}, …], …] in CSS-Pixeln
        this.current = null;
        this.ctx = canvas.getContext('2d');
        this._down = this._down.bind(this);
        this._move = this._move.bind(this);
        this._up = this._up.bind(this);
        this._resize = this._resize.bind(this);
        canvas.style.touchAction = 'none';   // kein Scrollen beim Zeichnen auf dem iPad
        canvas.addEventListener('pointerdown', this._down);
        canvas.addEventListener('pointermove', this._move);
        canvas.addEventListener('pointerup', this._up);
        canvas.addEventListener('pointercancel', this._up);
        canvas.addEventListener('pointerleave', this._up);
        window.addEventListener('resize', this._resize);
        this._resize();
    }

    destroy() {
        const c = this.canvas;
        c.removeEventListener('pointerdown', this._down);
        c.removeEventListener('pointermove', this._move);
        c.removeEventListener('pointerup', this._up);
        c.removeEventListener('pointercancel', this._up);
        c.removeEventListener('pointerleave', this._up);
        window.removeEventListener('resize', this._resize);
    }

    isEmpty() { return !this.strokes.some(s => s.length > 1); }

    clear() {
        this.strokes = [];
        this.current = null;
        this._redraw();
        this.onChange?.(true);
    }

    /** Canvas an die angezeigte Größe anpassen (scharf auf Retina), Striche neu zeichnen. */
    _resize() {
        const r = this.canvas.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        this.canvas.width = Math.round(r.width * dpr);
        this.canvas.height = Math.round(r.height * dpr);
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this._redraw();
    }

    _point(e) {
        const r = this.canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    _down(e) {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ältere Browser */ }
        this.current = [this._point(e)];
        this.strokes.push(this.current);
        this._redraw();
    }

    _move(e) {
        if (!this.current) return;
        e.preventDefault();
        const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        for (const ev of events) this.current.push(this._point(ev));
        this._redraw();
    }

    _up() {
        if (!this.current) return;
        this.current = null;
        this.onChange?.(this.isEmpty());
    }

    _strokePath(ctx, pts, scale = 1, dx = 0, dy = 0) {
        const P = (p) => ({ x: (p.x - dx) * scale, y: (p.y - dy) * scale });
        if (pts.length === 1) {
            const p = P(pts[0]);
            ctx.beginPath(); ctx.arc(p.x, p.y, (this.lineWidth * scale) / 2, 0, Math.PI * 2); ctx.fill();
            return;
        }
        ctx.beginPath();
        let a = P(pts[0]);
        ctx.moveTo(a.x, a.y);
        for (let i = 1; i < pts.length - 1; i++) {
            const b = P(pts[i]); const c = P(pts[i + 1]);
            ctx.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
        }
        const last = P(pts[pts.length - 1]);
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
    }

    _style(ctx, scale = 1) {
        ctx.strokeStyle = this.color; ctx.fillStyle = this.color;
        ctx.lineWidth = this.lineWidth * scale; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    }

    _redraw() {
        const r = this.canvas.getBoundingClientRect();
        this.ctx.clearRect(0, 0, r.width || this.canvas.width, r.height || this.canvas.height);
        this._style(this.ctx);
        for (const s of this.strokes) this._strokePath(this.ctx, s);
    }

    /** PNG (data:-URL) auf die Unterschrift zugeschnitten, doppelte Auflösung, transparenter Hintergrund. */
    toDataURL() {
        if (this.isEmpty()) return null;
        const all = this.strokes.flat();
        const pad = 6;
        const minX = Math.min(...all.map(p => p.x)) - pad, maxX = Math.max(...all.map(p => p.x)) + pad;
        const minY = Math.min(...all.map(p => p.y)) - pad, maxY = Math.max(...all.map(p => p.y)) + pad;
        const scale = 2;
        const out = document.createElement('canvas');
        out.width = Math.max(1, Math.ceil((maxX - minX) * scale));
        out.height = Math.max(1, Math.ceil((maxY - minY) * scale));
        const ctx = out.getContext('2d');
        this._style(ctx, scale);
        for (const s of this.strokes) this._strokePath(ctx, s, scale, minX, minY);
        return out.toDataURL('image/png');
    }
}

export default SignaturePad;
