/**
 * libredwg-web 의 DwgDatabase 를 화면에 그리기 쉬운 형태(선 묶음, 글자, 블록 목록)로 바꾼다.
 * 블록(INSERT)은 재귀적으로 풀어서 실제 좌표로 변환한다.
 */
import type { DwgDatabase } from '@mlightcad/libredwg-web';
import { ACI } from './aci';
import type { Drawing, InsertItem, LineBatch, TextItem } from './types';

type Pt = { x: number; y: number; z?: number };
/** 2D 아핀 행렬: x' = a*x + c*y + e, y' = b*x + d*y + f */
type M = [number, number, number, number, number, number];

const I: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const tr = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const rot = (r: number): M => [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
const scl = (sx: number, sy: number): M => [sx, 0, 0, sy, 0, 0];
const ap = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** 행렬의 평균 배율 (글자 높이 변환용) */
const mScale = (m: M) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const mAngle = (m: M) => Math.atan2(m[1], m[0]);
const mMirrored = (m: M) => m[0] * m[3] - m[1] * m[2] < 0;

/** OCS 법선이 (0,0,-1) 인 경우(미러된 객체) X 축 반전 */
function ocs(e: any, m: M): M {
  const z = e.extrusionDirection?.z;
  if (z !== undefined && z < -0.5) return mul(m, scl(-1, 1));
  return m;
}

/** 원호를 점들로 근사 (반시계 방향, 라디안) */
function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, out: number[]) {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += Math.PI * 2;
  if (sweep > Math.PI * 2) sweep = Math.PI * 2;
  const n = Math.max(8, Math.min(256, Math.ceil(sweep / (Math.PI / 36))));
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
}

/** bulge 가 있는 폴리라인 → 점 목록 */
function bulgePts(vs: { x: number; y: number; bulge?: number }[], closed: boolean): number[] {
  const out: number[] = [];
  const n = vs.length;
  if (!n) return out;
  const segs = closed ? n : n - 1;
  out.push(vs[0].x, vs[0].y);
  for (let i = 0; i < segs; i++) {
    const p = vs[i], q = vs[(i + 1) % n];
    const b = p.bulge || 0;
    if (Math.abs(b) > 1e-9) {
      const theta = 4 * Math.atan(b);
      const dx = q.x - p.x, dy = q.y - p.y;
      const chord = Math.hypot(dx, dy);
      if (chord > 0) {
        const r = chord / (2 * Math.sin(theta / 2));
        const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
        const h = r * Math.cos(theta / 2);
        // 중심: 현의 중점에서 수직 방향으로 h 만큼
        const nx = -dy / chord, ny = dx / chord;
        const cx = mx + nx * h, cy = my + ny * h;
        const a0 = Math.atan2(p.y - cy, p.x - cx);
        const steps = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 36)));
        for (let k = 1; k < steps; k++) {
          const a = a0 + (theta * k) / steps;
          out.push(cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a));
        }
      }
    }
    out.push(q.x, q.y);
  }
  return out;
}

/** B-스플라인 (de Boor) */
function splinePts(degree: number, ctrl: Pt[], knots: number[], weights?: number[]): number[] {
  const n = ctrl.length;
  if (n < 2) return [];
  if (!knots || knots.length !== n + degree + 1) {
    // 매듭이 없으면 균일 clamped 매듭 생성
    knots = [];
    for (let i = 0; i < n + degree + 1; i++) {
      knots.push(i <= degree ? 0 : i >= n ? n - degree : i - degree);
    }
  }
  const w = weights && weights.length === n ? weights : null;
  const t0 = knots[degree], t1 = knots[n];
  const steps = Math.min(400, Math.max(16, n * 8));
  const out: number[] = [];
  for (let s = 0; s <= steps; s++) {
    let t = t0 + ((t1 - t0) * s) / steps;
    if (s === steps) t = t1 - 1e-10 * (t1 - t0 || 1);
    let k = degree;
    while (k < n - 1 && t >= knots[k + 1]) k++;
    const d: number[][] = [];
    for (let j = 0; j <= degree; j++) {
      const p = ctrl[j + k - degree];
      const ww = w ? w[j + k - degree] : 1;
      d.push([p.x * ww, p.y * ww, ww]);
    }
    for (let r = 1; r <= degree; r++) {
      for (let j = degree; j >= r; j--) {
        const i = j + k - degree;
        const den = knots[i + degree - r + 1] - knots[i];
        const a = den === 0 ? 0 : (t - knots[i]) / den;
        for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
    }
    const q = d[degree];
    out.push(q[0] / q[2], q[1] / q[2]);
  }
  return out;
}

/** MTEXT 서식 코드 제거 */
export function cleanMText(s: string): string[] {
  let t = s
    .replace(/\\[Pp]/g, '\n')
    .replace(/\\[ACcFfHhQqTtWw][^;]*;/g, '')
    .replace(/\\S([^^;]*)\^([^;]*);/g, '$1/$2')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, '\\');
  t = t.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±');
  return t.split('\n');
}
function cleanText(s: string) {
  return (s || '').replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%[uUoO]/g, '');
}

interface Ctx {
  m: M;
  /** ByBlock 일 때 쓸 색 */
  blockColor: string;
  /** 블록 내부의 "0" 레이어 객체가 따라갈 레이어 */
  blockLayer: string;
  depth: number;
}

export function flatten(db: DwgDatabase, fileName: string, version: string): Drawing {
  const layerColor = new Map<string, string>();
  const layerHidden = new Set<string>();
  for (const l of db.tables.LAYER.entries) {
    layerColor.set(l.name, colorOf(l.colorIndex, (l as any).colorTrue));
    if (l.off || l.frozen || l.colorIndex < 0) layerHidden.add(l.name);
  }
  const blocks = new Map<string, (typeof db.tables.BLOCK_RECORD.entries)[number]>();
  for (const b of db.tables.BLOCK_RECORD.entries) blocks.set(b.name, b);

  // 결과 버퍼 (절대좌표, 나중에 origin 으로 이동)
  const lineMap = new Map<string, { pts: number[]; counts: number[] }>();
  const fillMap = new Map<string, { pts: number[]; counts: number[] }>();
  const texts: TextItem[] = [];
  const inserts: InsertItem[] = [];
  const snaps: number[] = [];
  const skipped: Record<string, number> = {};
  const stats: Record<string, number> = {};
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;

  // 현재 INSERT 의 bbox 를 모으기 위한 스택
  const bboxStack: number[][] = [];
  const grow = (x: number, y: number) => {
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
    for (const b of bboxStack) {
      if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
    }
  };

  function colorOf(idx: number | undefined, rgb?: number): string {
    if (rgb !== undefined && rgb !== null && rgb >= 0) return '#' + (rgb & 0xffffff).toString(16).padStart(6, '0');
    if (idx === undefined || idx < 0) return '#ffffff';
    return ACI[idx] || '#ffffff';
  }
  function entColor(e: any, ctx: Ctx): string {
    if (e.color !== undefined && e.color !== null) return colorOf(undefined, e.color);
    const ci = e.colorIndex;
    if (ci === 0) return ctx.blockColor;
    if (ci === undefined || ci === 256) return layerColor.get(effLayer(e, ctx)) || '#ffffff';
    return colorOf(ci);
  }
  function effLayer(e: any, ctx: Ctx): string {
    return e.layer === '0' && ctx.depth > 0 ? ctx.blockLayer : e.layer;
  }

  function addPoly(color: string, local: number[], m: M, closed = false, fill = false) {
    if (local.length < 4) return;
    const map = fill ? fillMap : lineMap;
    let b = map.get(color);
    if (!b) map.set(color, (b = { pts: [], counts: [] }));
    let n = 0;
    for (let i = 0; i < local.length; i += 2) {
      const [x, y] = ap(m, local[i], local[i + 1]);
      if (!isFinite(x) || !isFinite(y)) continue;
      b.pts.push(x, y);
      grow(x, y);
      n++;
    }
    if (closed && n > 1) {
      b.pts.push(b.pts[b.pts.length - n * 2], b.pts[b.pts.length - n * 2 + 1]);
      n++;
    }
    if (n) b.counts.push(n);
  }
  function addSnap(m: M, x: number, y: number) {
    const [X, Y] = ap(m, x, y);
    if (isFinite(X) && isFinite(Y)) snaps.push(X, Y);
  }
  function addText(m: M, x: number, y: number, h: number, r: number, text: string, color: string,
    align: 0 | 1 | 2, valign: 0 | 1 | 2 | 3) {
    if (!text || !text.trim()) return;
    const [X, Y] = ap(m, x, y);
    if (!isFinite(X) || !isFinite(Y)) return;
    const H = h * mScale(m);
    const R = r + mAngle(m);
    texts.push({ x: X, y: Y, h: H, rot: R, text, color, align, valign });
    // 대략적인 글자 영역을 범위에 포함
    const w = H * 0.8 * text.length;
    const c = Math.cos(R), s = Math.sin(R);
    grow(X, Y); grow(X + w * c, Y + w * s); grow(X - H * s, Y + H * c);
  }

  function textBase(t: any, m: M, color: string) {
    const useAlign = (t.halign || 0) !== 0 || (t.valign || 0) !== 0;
    const p = useAlign && t.endPoint && (t.endPoint.x || t.endPoint.y) ? t.endPoint : t.startPoint;
    let al: 0 | 1 | 2 = 0;
    if (t.halign === 1 || t.halign === 4) al = 1;
    else if (t.halign === 2) al = 2;
    else if (t.halign === 3 || t.halign === 5) { al = 1; }
    let va: 0 | 1 | 2 | 3 = (t.valign || 0) as any;
    if (t.halign === 4) va = 2;
    let pt = p;
    if (t.halign === 3 || t.halign === 5) {
      pt = { x: (t.startPoint.x + t.endPoint.x) / 2, y: (t.startPoint.y + t.endPoint.y) / 2 };
    }
    addText(m, pt.x, pt.y, t.textHeight || 1, t.rotation || 0, cleanText(t.text), color, al, va);
  }

  function drawEntity(e: any, ctx: Ctx) {
    if (e.isVisible === false) return;
    const layer = effLayer(e, ctx);
    if (layerHidden.has(layer)) return;
    const color = entColor(e, ctx);
    const m0 = ctx.m;
    stats[e.type] = (stats[e.type] || 0) + 1;
    switch (e.type) {
      case 'LINE': {
        const a = e.startPoint, b = e.endPoint;
        addPoly(color, [a.x, a.y, b.x, b.y], m0);
        addSnap(m0, a.x, a.y); addSnap(m0, b.x, b.y);
        addSnap(m0, (a.x + b.x) / 2, (a.y + b.y) / 2);
        break;
      }
      case 'LWPOLYLINE': {
        const m = ocs(e, m0);
        const closed = (e.flag & 1) === 1;
        addPoly(color, bulgePts(e.vertices, closed), m);
        for (const v of e.vertices) addSnap(m, v.x, v.y);
        break;
      }
      case 'POLYLINE2D':
      case 'POLYLINE3D': {
        if (e.flag & 64) { // polyface mesh
          skipped['POLYFACE'] = (skipped['POLYFACE'] || 0) + 1;
          break;
        }
        const m = e.type === 'POLYLINE2D' ? ocs(e, m0) : m0;
        const vs = (e.vertices || []).filter((v: any) => !(v.flag & 16));
        const closed = (e.flag & 1) === 1;
        addPoly(color, bulgePts(vs, closed), m);
        for (const v of vs) addSnap(m, v.x, v.y);
        break;
      }
      case 'ARC': {
        const m = ocs(e, m0);
        const pts: number[] = [];
        arcPts(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, pts);
        addPoly(color, pts, m);
        addSnap(m, e.center.x, e.center.y);
        addSnap(m, pts[0], pts[1]); addSnap(m, pts[pts.length - 2], pts[pts.length - 1]);
        break;
      }
      case 'CIRCLE': {
        const m = ocs(e, m0);
        const pts: number[] = [];
        arcPts(e.center.x, e.center.y, e.radius, 0, Math.PI * 2, pts);
        addPoly(color, pts, m);
        addSnap(m, e.center.x, e.center.y);
        break;
      }
      case 'ELLIPSE': {
        const m = ocs(e, m0);
        const c = e.center, mj = e.majorAxisEndPoint;
        const ang = Math.atan2(mj.y, mj.x), a = Math.hypot(mj.x, mj.y), b = a * e.axisRatio;
        let s = e.startAngle, t = e.endAngle;
        let sweep = t - s; while (sweep <= 0) sweep += Math.PI * 2;
        if (Math.abs(sweep - Math.PI * 2) < 1e-6 || sweep > Math.PI * 2) sweep = Math.PI * 2;
        const n = Math.max(16, Math.ceil(sweep / (Math.PI / 36)));
        const pts: number[] = [];
        const ca = Math.cos(ang), sa = Math.sin(ang);
        for (let i = 0; i <= n; i++) {
          const u = s + (sweep * i) / n;
          const x = a * Math.cos(u), y = b * Math.sin(u);
          pts.push(c.x + x * ca - y * sa, c.y + x * sa + y * ca);
        }
        addPoly(color, pts, m);
        addSnap(m, c.x, c.y);
        break;
      }
      case 'SPLINE': {
        let pts: number[] = [];
        if (e.controlPoints?.length >= 2) pts = splinePts(e.degree || 3, e.controlPoints, e.knots, e.weights);
        else if (e.fitPoints?.length >= 2) {
          // 맞춤점만 있으면 Catmull-Rom 으로 부드럽게
          const f = e.fitPoints as Pt[];
          for (let i = 0; i < f.length - 1; i++) {
            const p0 = f[Math.max(0, i - 1)], p1 = f[i], p2 = f[i + 1], p3 = f[Math.min(f.length - 1, i + 2)];
            for (let k = 0; k < 8; k++) {
              const t = k / 8, t2 = t * t, t3 = t2 * t;
              const cr = (a: number, b: number, c: number, d: number) =>
                0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
              pts.push(cr(p0.x, p1.x, p2.x, p3.x), cr(p0.y, p1.y, p2.y, p3.y));
            }
          }
          pts.push(f[f.length - 1].x, f[f.length - 1].y);
        }
        addPoly(color, pts, m0);
        if (pts.length >= 2) { addSnap(m0, pts[0], pts[1]); addSnap(m0, pts[pts.length - 2], pts[pts.length - 1]); }
        break;
      }
      case 'POINT': {
        addSnap(m0, e.position.x, e.position.y);
        break;
      }
      case 'SOLID':
      case 'TRACE': {
        const m = ocs(e, m0);
        const c4 = e.corner4 || e.corner3;
        addPoly(color, [e.corner1.x, e.corner1.y, e.corner2.x, e.corner2.y, c4.x, c4.y, e.corner3.x, e.corner3.y], m, true, true);
        break;
      }
      case '3DFACE': {
        const cs = [e.corner1, e.corner2, e.corner3, e.corner4].filter(Boolean);
        addPoly(color, cs.flatMap((p: Pt) => [p.x, p.y]), m0, true);
        break;
      }
      case 'HATCH': {
        const m = ocs(e, m0);
        const solid = e.solidFill === 1;
        for (const bp of e.boundaryPaths || []) {
          let pts: number[] = [];
          if (bp.vertices) pts = bulgePts(bp.vertices, true);
          else for (const ed of bp.edges || []) {
            if (ed.type === 1) pts.push(ed.start.x, ed.start.y, ed.end.x, ed.end.y);
            else if (ed.type === 2) {
              const seg: number[] = [];
              if (ed.isCCW === false) {
                // 시계방향 호: 각도가 반전되어 저장됨 → -end..-start 를 그린 뒤 순서를 뒤집음
                arcPts(ed.center.x, ed.center.y, ed.radius, -ed.endAngle, -ed.startAngle, seg);
                for (let i = seg.length - 2; i >= 0; i -= 2) pts.push(seg[i], seg[i + 1]);
              } else {
                arcPts(ed.center.x, ed.center.y, ed.radius, ed.startAngle, ed.endAngle, seg);
                pts.push(...seg);
              }
            } else if (ed.type === 4 && ed.controlPoints?.length) {
              pts.push(...splinePts(ed.degree, ed.controlPoints, ed.knots));
            }
          }
          if (solid) addPoly(color, pts, m, true, true);
          else addPoly(color, pts, m, true);
        }
        break;
      }
      case 'TEXT': {
        textBase(e, ocs(e, m0), color);
        break;
      }
      case 'MTEXT': {
        const lines = cleanMText(e.text || '');
        const h = e.textHeight || 1;
        let r = e.rotation || 0;
        if (e.direction && (e.direction.x || e.direction.y)) r = Math.atan2(e.direction.y, e.direction.x);
        const ap0 = e.attachmentPoint || 1; // 1..9
        const col = (ap0 - 1) % 3, row = Math.floor((ap0 - 1) / 3);
        const lh = h * 1.6 * (e.lineSpacing || 1);
        const total = lh * (lines.length - 1) + h;
        // 첫 줄 윗선의 위치 계산 (rotation 적용 전 로컬좌표)
        let top = 0;
        if (row === 1) top = total / 2;
        else if (row === 2) top = total;
        const c = Math.cos(r), s = Math.sin(r);
        lines.forEach((ln, i) => {
          const dy = top - h - i * lh; // 기준선
          const x = e.insertionPoint.x - s * dy, y = e.insertionPoint.y + c * dy;
          addText(m0, x, y, h, r, ln, color, col as 0 | 1 | 2, 0);
        });
        break;
      }
      case 'ATTRIB':
        break; // INSERT 처리 시 함께 그림
      case 'DIMENSION': {
        const b = blocks.get(e.name);
        if (b) for (const c of b.entities) drawEntity(c, { m: m0, blockColor: color, blockLayer: layer, depth: ctx.depth + 1 });
        break;
      }
      case 'INSERT': {
        drawInsert(e, ctx, color, layer);
        break;
      }
      case 'LEADER': {
        const vs = e.vertices as Pt[] | undefined;
        if (vs?.length) addPoly(color, vs.flatMap((p) => [p.x, p.y]), m0);
        break;
      }
      default:
        skipped[e.type] = (skipped[e.type] || 0) + 1;
    }
  }

  function drawInsert(e: any, ctx: Ctx, color: string, layer: string) {
    const b = blocks.get(e.name);
    if (!b) return;
    if (ctx.depth > 12) return; // 순환 방지
    const base = b.basePoint || { x: 0, y: 0 };
    const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
    const sx = e.xScale || 1, sy = e.yScale || 1;
    const r = e.rotation || 0;
    const mo = ocs(e, ctx.m);
    for (let ci = 0; ci < cols; ci++) for (let ri = 0; ri < rows; ri++) {
      const ox = ci * (e.columnSpacing || 0), oy = ri * (e.rowSpacing || 0);
      const m = mul(mo, mul(tr(e.insertionPoint.x, e.insertionPoint.y), mul(rot(r), mul(tr(ox, oy), mul(scl(sx, sy), tr(-base.x, -base.y))))));
      const top = ctx.depth === 0;
      if (top) bboxStack.push([Infinity, Infinity, -Infinity, -Infinity]);
      for (const c of b.entities) {
        if (c.type === 'ATTDEF') continue;
        drawEntity(c, { m, blockColor: color, blockLayer: layer, depth: ctx.depth + 1 });
      }
      // 속성값 (부모 좌표계 기준)
      const attribs: { tag: string; value: string }[] = [];
      for (const a of e.attribs || []) {
        const val = a.text?.text ?? '';
        attribs.push({ tag: a.tag || a.attrTag || '', value: val });
        if (a.flags & 1) continue; // 숨김 속성
        if (a.isVisible === false) continue;
        const ac = entColor(a, { ...ctx, blockColor: color });
        if (a.text) textBase({ ...a.text, text: val }, ocs(a.text, ctx.m), ac);
      }
      if (top) {
        const bb = bboxStack.pop()!;
        const [ix, iy] = ap(ctx.m, e.insertionPoint.x, e.insertionPoint.y);
        if (!isFinite(bb[0])) { bb[0] = bb[2] = ix; bb[1] = bb[3] = iy; }
        inserts.push({
          name: e.name, layer, x: ix, y: iy, rot: (r * 180) / Math.PI, sx, sy,
          bbox: bb as [number, number, number, number], attribs,
        });
        snaps.push(ix, iy);
      }
    }
  }

  const root: Ctx = { m: I, blockColor: '#ffffff', blockLayer: '0', depth: 0 };
  for (const e of db.entities) {
    if ((e as any).isInPaperSpace) continue;
    try { drawEntity(e, root); } catch (err) { skipped['ERROR:' + e.type] = (skipped['ERROR:' + e.type] || 0) + 1; }
  }

  if (!isFinite(minx)) { minx = miny = 0; maxx = maxy = 100; }

  // 극단적으로 먼 객체(쓰레기 좌표) 때문에 화면이 망가지는 것 방지: 범위는 그대로 두되 origin 만 중심
  const ox = (minx + maxx) / 2, oy = (miny + maxy) / 2;
  const toBatches = (map: Map<string, { pts: number[]; counts: number[] }>): LineBatch[] =>
    [...map].map(([color, v]) => {
      const c = new Float64Array(v.pts.length);
      for (let i = 0; i < v.pts.length; i += 2) { c[i] = v.pts[i] - ox; c[i + 1] = v.pts[i + 1] - oy; }
      return { color, coords: c, counts: Uint32Array.from(v.counts) };
    });
  for (const t of texts) { t.x -= ox; t.y -= oy; }
  for (const it of inserts) {
    it.x -= ox; it.y -= oy;
    it.bbox = [it.bbox[0] - ox, it.bbox[1] - oy, it.bbox[2] - ox, it.bbox[3] - oy];
  }
  const sn = new Float64Array(snaps.length);
  for (let i = 0; i < snaps.length; i += 2) { sn[i] = snaps[i] - ox; sn[i + 1] = snaps[i + 1] - oy; }

  // 멀리 떨어진 몇몇 객체 때문에 도면이 점처럼 작게 보이는 것을 막기 위한 "주요 영역"
  const viewBbox = robustBbox([...lineMap.values()].map((v) => v.pts), ox, oy) || [minx - ox, miny - oy, maxx - ox, maxy - oy];

  const warnings: string[] = [];
  const sk = Object.entries(skipped);
  if (sk.length) warnings.push('표시하지 않은 객체: ' + sk.map(([k, v]) => `${k} ${v}개`).join(', '));
  void mMirrored;

  return {
    fileName, version,
    origin: [ox, oy],
    insUnits: (db.header as any)?.INSUNITS ?? 0,
    bbox: [minx - ox, miny - oy, maxx - ox, maxy - oy],
    viewBbox,
    lines: toBatches(lineMap),
    fills: toBatches(fillMap),
    texts, inserts, snaps: sn,
    layers: db.tables.LAYER.entries.map((l) => l.name),
    warnings, stats,
  };
}

/** 점들의 0.5%~99.5% 구간으로 주요 영역 계산 */
function robustBbox(arrs: number[][], ox: number, oy: number): [number, number, number, number] | null {
  let total = 0;
  for (const a of arrs) total += a.length / 2;
  if (total < 50) return null;
  const step = Math.max(1, Math.floor(total / 40000));
  const xs: number[] = [], ys: number[] = [];
  let k = 0;
  for (const a of arrs) for (let i = 0; i < a.length; i += 2) {
    if (k++ % step) continue;
    xs.push(a[i] - ox); ys.push(a[i + 1] - oy);
  }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  const q = (v: number[], f: number) => v[Math.min(v.length - 1, Math.max(0, Math.floor(v.length * f)))];
  const x0 = q(xs, 0.005), x1 = q(xs, 0.995), y0 = q(ys, 0.005), y1 = q(ys, 0.995);
  const mx = (x1 - x0) * 0.05 || 1, my = (y1 - y0) * 0.05 || 1;
  return [x0 - mx, y0 - my, x1 + mx, y1 + my];
}
