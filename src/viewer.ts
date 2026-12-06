/**
 * 캔버스 도면 뷰어: 그리기, 손가락 확대/축소/이동, 탭 처리
 */
import type { Drawing, InsertItem } from './types';

export type Mode = 'select' | 'measure' | 'area';

export interface ViewerEvents {
  onTap(x: number, y: number, sx: number, sy: number): void;
  onViewChange?(): void;
  /** 영역 선택 모드에서 사각형을 다 그렸을 때 (origin 기준 minx,miny,maxx,maxy) */
  onRect?(r: [number, number, number, number]): void;
}

interface Overlay {
  /** 강조할 블록들 */
  highlight: InsertItem[];
  /** 선택된 블록 하나 */
  selected: InsertItem | null;
  /** 측정 점들 (origin 기준 좌표) */
  measure: [number, number][];
  /** 영역 사각형 (origin 기준 두 꼭짓점) */
  rect: [number, number, number, number] | null;
  /** 측정 라벨 포맷 함수 */
  fmt: (len: number) => string;
  /** 마지막 스냅 표시 */
  snapMark: [number, number] | null;
}

export class Viewer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  W = 0; H = 0;
  scale = 1; tx = 0; ty = 0;
  drawing: Drawing | null = null;
  bg = '#111418';
  showText = true;
  /** 블록 이름을 도면 위에 표시 */
  showBlockNames = false;
  /** true 이면 한 손가락 끌기가 이동 대신 사각형 그리기 */
  rectMode = false;
  /** 블록 표시 이름 변환 */
  blockLabel: (it: InsertItem) => string = (it) => it.name;
  overlay: Overlay = { highlight: [], selected: null, measure: [], rect: null, fmt: (l) => l.toFixed(0), snapMark: null };

  private lines: { color: string; path: Path2D }[] = [];
  private fills: { color: string; path: Path2D }[] = [];
  private cache: HTMLCanvasElement = document.createElement('canvas');
  private cacheView = { scale: 1, tx: 0, ty: 0, valid: false };
  private lastFullMs = 0;
  private interacting = false;
  private idleTimer = 0;
  private raf = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: { startX: number; startY: number; t: number; moved: boolean; multi?: boolean; pinchDist: number; midX: number; midY: number } | null = null;

  constructor(canvas: HTMLCanvasElement, private ev: ViewerEvents) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.bindInput();
  }

  setDrawing(d: Drawing) {
    this.drawing = d;
    const mk = (b: Drawing['lines']) => b.map((bt) => {
      const p = new Path2D();
      let k = 0;
      for (let i = 0; i < bt.counts.length; i++) {
        const n = bt.counts[i];
        p.moveTo(bt.coords[k], bt.coords[k + 1]);
        for (let j = 1; j < n; j++) p.lineTo(bt.coords[k + j * 2], bt.coords[k + j * 2 + 1]);
        k += n * 2;
      }
      return { color: bt.color, path: p };
    });
    this.lines = mk(d.lines);
    this.fills = mk(d.fills);
    this.fit();
  }

  /** 도면 전체가 보이도록 */
  fit(b?: [number, number, number, number]) {
    const bb = b || this.drawing?.viewBbox || [0, 0, 100, 100];
    const w = Math.max(bb[2] - bb[0], 1e-6), h = Math.max(bb[3] - bb[1], 1e-6);
    const pad = 24;
    this.scale = Math.min((this.W - pad * 2) / w, (this.H - pad * 2) / h);
    if (!isFinite(this.scale) || this.scale <= 0) this.scale = 1;
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    this.tx = this.W / 2 - cx * this.scale;
    this.ty = this.H / 2 + cy * this.scale;
    this.invalidate();
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.tx) / this.scale, (this.ty - sy) / this.scale];
  }
  toScreen(x: number, y: number): [number, number] {
    return [this.tx + x * this.scale, this.ty - y * this.scale];
  }
  /** 현재 화면에 보이는 영역 (origin 기준) */
  viewBox(): [number, number, number, number] {
    const [x0, y1] = this.toWorld(0, 0);
    const [x1, y0] = this.toWorld(this.W, this.H);
    return [x0, y0, x1, y1];
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    const oldW = this.W, oldH = this.H;
    this.W = r.width; this.H = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    if (oldW && oldH) { this.tx += (this.W - oldW) / 2; this.ty += (this.H - oldH) / 2; }
    this.invalidate();
  }

  /** 도면 다시 그리기 요청 */
  invalidate() {
    this.cacheView.valid = false;
    this.requestFrame();
  }
  /** 오버레이만 다시 그리기 */
  requestFrame() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.frame(); });
  }

  private frame() {
    const ctx = this.ctx;
    const useCache = this.interacting && this.cacheView.scale > 0 && this.lastFullMs > 25 && this.cache.width > 0;
    if (!this.cacheView.valid && !useCache) {
      const t0 = performance.now();
      this.renderDrawing(this.cache);
      this.lastFullMs = performance.now() - t0;
      this.cacheView = { scale: this.scale, tx: this.tx, ty: this.ty, valid: true };
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // 캐시 이미지를 현재 시점에 맞춰 변환해서 그림 (빠른 이동/확대)
    const k = this.scale / this.cacheView.scale;
    const d = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = k < 1;
    ctx.drawImage(this.cache, (this.tx - this.cacheView.tx * k) * d, (this.ty - this.cacheView.ty * k) * d, this.cache.width * k, this.cache.height * k);
    this.renderOverlay();
    this.ev.onViewChange?.();
  }

  private renderDrawing(target: HTMLCanvasElement) {
    target.width = this.canvas.width; target.height = this.canvas.height;
    const ctx = target.getContext('2d', { alpha: false })!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.bg;
    ctx.fillRect(0, 0, target.width, target.height);
    if (!this.drawing) return;
    const d = this.dpr, s = this.scale;
    ctx.setTransform(d * s, 0, 0, -d * s, d * this.tx, d * this.ty);
    ctx.lineWidth = 1 / s;
    ctx.lineJoin = 'round';
    for (const f of this.fills) { ctx.fillStyle = f.color; ctx.fill(f.path); }
    for (const l of this.lines) { ctx.strokeStyle = l.color; ctx.stroke(l.path); }
    if (this.showText) this.renderTexts(ctx);
  }

  private renderTexts(ctx: CanvasRenderingContext2D) {
    const dw = this.drawing!;
    const d = this.dpr;
    const [vx0, vy0, vx1, vy1] = this.viewBox();
    let drawn = 0;
    for (const t of dw.texts) {
      const hp = t.h * this.scale;
      if (hp < 3) continue;
      const reach = t.h * Math.max(2, t.text.length);
      if (t.x + reach < vx0 || t.x - reach > vx1 || t.y + reach < vy0 || t.y - reach > vy1) continue;
      const [sx, sy] = this.toScreen(t.x, t.y);
      ctx.setTransform(d, 0, 0, d, d * sx, d * sy);
      ctx.rotate(-t.rot);
      ctx.font = `${(hp * 1.3).toFixed(1)}px sans-serif`;
      ctx.fillStyle = t.color;
      ctx.textAlign = t.align === 1 ? 'center' : t.align === 2 ? 'right' : 'left';
      ctx.textBaseline = t.valign === 3 ? 'top' : t.valign === 2 ? 'middle' : t.valign === 1 ? 'bottom' : 'alphabetic';
      ctx.fillText(t.text, 0, 0);
      if (++drawn > 6000) break;
    }
  }

  private renderOverlay() {
    const ctx = this.ctx, d = this.dpr, o = this.overlay;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    // 동일 블록 강조
    if (o.highlight.length) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffb300';
      ctx.fillStyle = 'rgba(255,179,0,0.18)';
      for (const it of o.highlight) {
        const [x0, y0] = this.toScreen(it.bbox[0], it.bbox[3]);
        const [x1, y1] = this.toScreen(it.bbox[2], it.bbox[1]);
        let w = x1 - x0, h = y1 - y0;
        let X = x0, Y = y0;
        if (w < 10) { X -= (10 - w) / 2; w = 10; }
        if (h < 10) { Y -= (10 - h) / 2; h = 10; }
        if (X > this.W || Y > this.H || X + w < 0 || Y + h < 0) continue;
        ctx.fillRect(X, Y, w, h);
        ctx.strokeRect(X, Y, w, h);
      }
    }
    if (this.showBlockNames && this.drawing) {
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      let n = 0;
      const placed: number[][] = [];
      for (const it of this.drawing.inserts) {
        const [x0, y0] = this.toScreen(it.bbox[0], it.bbox[3]);
        const [x1, y1] = this.toScreen(it.bbox[2], it.bbox[1]);
        if (x1 < 0 || y1 < 0 || x0 > this.W || y0 > this.H) continue;
        if (x1 - x0 > this.W * 0.5 || y1 - y0 > this.H * 0.5) continue; // 도곽·배경도면 같은 큰 블록은 생략
        const label = this.blockLabel(it);
        const w = ctx.measureText(label).width + 6;
        const cx = (x0 + x1) / 2;
        // 이름표끼리 겹치면 생략 (확대하면 보임)
        const r = [cx - w / 2, y0 - 15, cx + w / 2, y0 - 1];
        if (placed.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])) continue;
        placed.push(r);
        ctx.fillStyle = 'rgba(0,60,120,0.8)';
        ctx.fillRect(cx - w / 2, y0 - 15, w, 14);
        ctx.fillStyle = '#e3f2fd';
        ctx.fillText(label, cx, y0 - 2);
        if (++n > 400) break;
      }
    }
    if (o.selected) {
      const it = o.selected;
      const [x0, y0] = this.toScreen(it.bbox[0], it.bbox[3]);
      const [x1, y1] = this.toScreen(it.bbox[2], it.bbox[1]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#00e5ff';
      ctx.strokeRect(x0 - 3, y0 - 3, x1 - x0 + 6, y1 - y0 + 6);
    }
    // 측정선
    if (o.measure.length) {
      const pts = o.measure.map(([x, y]) => this.toScreen(x, y));
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ff4081';
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      ctx.fillStyle = '#ff4081';
      for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill(); }
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = o.measure[i - 1], [bx, by] = o.measure[i];
        const len = Math.hypot(bx - ax, by - ay);
        const mx = (pts[i - 1][0] + pts[i][0]) / 2, my = (pts[i - 1][1] + pts[i][1]) / 2;
        const label = o.fmt(len);
        const w = ctx.measureText(label).width + 10;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        ctx.fillRect(mx - w / 2, my - 11, w, 22);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, mx, my);
      }
    }
    if (o.rect) {
      const [x0, y0] = this.toScreen(o.rect[0], o.rect[1]);
      const [x1, y1] = this.toScreen(o.rect[2], o.rect[3]);
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#40c4ff';
      ctx.fillStyle = 'rgba(64,196,255,0.10)';
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.setLineDash([]);
    }
    if (o.snapMark) {
      const [x, y] = this.toScreen(o.snapMark[0], o.snapMark[1]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#76ff03';
      ctx.strokeRect(x - 7, y - 7, 14, 14);
    }
  }

  // ---------- 입력 처리 ----------
  private bindInput() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pointers.size === 1) {
        this.gesture = { startX: e.offsetX, startY: e.offsetY, t: performance.now(), moved: false, pinchDist: 0, midX: 0, midY: 0 };
      } else if (this.pointers.size === 2 && this.gesture) {
        this.gesture.moved = true;
        this.gesture.multi = true;
        const [a, b] = [...this.pointers.values()];
        this.gesture.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        this.gesture.midX = (a.x + b.x) / 2; this.gesture.midY = (a.y + b.y) / 2;
      }
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p || !this.gesture) return;
      const g = this.gesture;
      if (this.pointers.size === 1) {
        const dx = e.offsetX - p.x, dy = e.offsetY - p.y;
        if (!g.moved && Math.hypot(e.offsetX - g.startX, e.offsetY - g.startY) > 8) g.moved = true;
        if (g.moved && this.rectMode && !g.multi) {
          const [ax, ay] = this.toWorld(g.startX, g.startY);
          const [bx, by] = this.toWorld(e.offsetX, e.offsetY);
          this.overlay.rect = [ax, ay, bx, by];
          this.requestFrame();
        } else if (g.moved) { this.tx += dx; this.ty += dy; this.startInteract(); }
        p.x = e.offsetX; p.y = e.offsetY;
      } else if (this.pointers.size >= 2) {
        p.x = e.offsetX; p.y = e.offsetY;
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (g.pinchDist > 0) {
          const k = dist / g.pinchDist;
          this.zoomAt(g.midX, g.midY, k, false);
          this.tx += mx - g.midX; this.ty += my - g.midY;
        }
        g.pinchDist = dist; g.midX = mx; g.midY = my;
        this.startInteract();
      }
    });
    const up = (e: PointerEvent) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.delete(e.pointerId);
      const g = this.gesture;
      if (this.pointers.size === 0) {
        if (g && !g.moved && performance.now() - g.t < 600) {
          const [wx, wy] = this.toWorld(e.offsetX, e.offsetY);
          this.ev.onTap(wx, wy, e.offsetX, e.offsetY);
        }
        if (g && g.moved && this.rectMode && !g.multi && this.overlay.rect) {
          const r = this.overlay.rect;
          this.ev.onRect?.([Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]);
        }
        this.gesture = null;
      } else if (this.pointers.size === 1 && g) {
        g.pinchDist = 0; // 한 손가락 남으면 이동 계속
      }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015), true);
    }, { passive: false });
  }

  zoomAt(sx: number, sy: number, k: number, interact = true) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.scale *= k;
    this.tx = sx - wx * this.scale;
    this.ty = sy + wy * this.scale;
    if (interact) this.startInteract();
  }

  private startInteract() {
    this.interacting = true;
    this.requestFrame();
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      this.interacting = false;
      this.invalidate();
    }, 160);
    if (this.lastFullMs <= 25) this.cacheView.valid = false;
  }
}
