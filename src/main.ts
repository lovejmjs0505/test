import './style.css';
import type { Drawing, InsertItem, WorkerResponse } from './types';
import { Viewer, type Mode } from './viewer';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('cv');
let mode: Mode = 'select';
let drawing: Drawing | null = null;
/** 블록 이름 → 해당 블록 목록 */
let groups = new Map<string, InsertItem[]>();
let selectedName: string | null = null;

const viewer = new Viewer(canvas, {
  onTap: handleTap,
  onViewChange: () => { if (listOpen) scheduleListRefresh(); },
  onRect: showArea,
});

// ---------------- 파일 열기 ----------------
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
  const m = ev.data;
  if (m.type === 'progress') $('busyMsg').textContent = m.message;
  else if (m.type === 'error') { busy(false); toast('열기 실패: ' + m.message, 6000); }
  else if (m.type === 'done') { busy(false); loadDrawing(m.drawing); }
};
worker.onerror = (e) => { busy(false); toast('해석기 오류: ' + (e.message || e), 6000); };

$<HTMLInputElement>('file').addEventListener('change', async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  openFile(f);
  (e.target as HTMLInputElement).value = '';
});

async function openFile(f: File) {
  busy(true, '파일 읽는 중…');
  const data = await f.arrayBuffer();
  worker.postMessage({ type: 'open', name: f.name, data }, [data]);
}

// 다른 앱에서 "공유/열기"로 들어오거나 드래그앤드롭
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) openFile(f);
});
if ('launchQueue' in window) {
  (window as any).launchQueue.setConsumer(async (p: any) => {
    if (p.files?.length) openFile(await p.files[0].getFile());
  });
}

function loadDrawing(d: Drawing) {
  drawing = d;
  $('empty').hidden = true;
  $('title').textContent = d.fileName + (d.version ? ` · ${d.version}` : '');
  groups = new Map();
  for (const it of d.inserts) {
    let g = groups.get(it.name);
    if (!g) groups.set(it.name, (g = []));
    g.push(it);
  }
  selectedName = null;
  viewer.overlay.highlight = [];
  viewer.overlay.selected = null;
  viewer.overlay.measure = [];
  viewer.setDrawing(d);
  // 도면 단위 기본값
  const unitMap: Record<number, string> = { 1: '25.4', 4: '1', 5: '10', 6: '1000' };
  $<HTMLSelectElement>('mUnit').value = unitMap[d.insUnits] || '1';
  updateMeasure();
  closeSheet();
  const nBlocks = d.inserts.length;
  toast(`열기 완료 · 블록 ${nBlocks.toLocaleString()}개 (${groups.size}종)`);
  if (d.warnings.length) console.info(d.warnings.join('\n'));
}

// ---------------- 모드 / 토글 ----------------
function setMode(m: Mode) {
  mode = m;
  $('modeSelect').classList.toggle('active', m === 'select');
  $('modeMeasure').classList.toggle('active', m === 'measure');
  $('modeArea').classList.toggle('active', m === 'area');
  viewer.rectMode = m === 'area';
  if (m !== 'area') viewer.overlay.rect = null;
  if (m === 'area') toast('한 손가락으로 끌어서 영역을 지정하세요. 확대·이동은 두 손가락으로 합니다.', 4000);
  $('measureBar').hidden = m !== 'measure';
  if (m === 'measure') closeSheet();
  viewer.overlay.snapMark = null;
  viewer.requestFrame();
}
$('modeSelect').onclick = () => setMode('select');
$('modeMeasure').onclick = () => setMode('measure');
$('modeArea').onclick = () => setMode('area');
$('toggleNames').onclick = () => {
  viewer.showBlockNames = !viewer.showBlockNames;
  $('toggleNames').classList.toggle('active', viewer.showBlockNames);
  viewer.requestFrame();
};
$('toggleText').onclick = () => {
  viewer.showText = !viewer.showText;
  $('toggleText').classList.toggle('active', viewer.showText);
  viewer.invalidate();
};
$('btnFit').onclick = () => viewer.fit();
$('btnList').onclick = () => openList();
$('sheetClose').onclick = () => {
  closeSheet();
  selectedName = null;
  viewer.overlay.highlight = [];
  viewer.overlay.selected = null;
  viewer.overlay.rect = null;
  viewer.requestFrame();
};

viewer.blockLabel = (it) => displayName(it.name);

function displayName(name: string) {
  if (/^\*U\d+/i.test(name)) return `${name} (익명)`;
  return name;
}

// ---------------- 탭 처리 ----------------
function handleTap(wx: number, wy: number) {
  if (!drawing) return;
  if (mode === 'measure') {
    let p: [number, number] = [wx, wy];
    if ($<HTMLInputElement>('mSnap').checked) {
      const s = nearestSnap(wx, wy, 22 / viewer.scale);
      if (s) p = s;
      viewer.overlay.snapMark = s;
    }
    viewer.overlay.measure.push(p);
    updateMeasure();
    viewer.requestFrame();
    return;
  }
  if (mode === 'area') return;
  // 선택 모드: 누른 위치의 블록 찾기 (가장 작은 것)
  const tol = 8 / viewer.scale;
  let best: InsertItem | null = null, bestArea = Infinity;
  for (const it of drawing.inserts) {
    const b = it.bbox;
    if (wx < b[0] - tol || wx > b[2] + tol || wy < b[1] - tol || wy > b[3] + tol) continue;
    const area = (b[2] - b[0]) * (b[3] - b[1]);
    if (area < bestArea) { best = it; bestArea = area; }
  }
  if (!best) {
    viewer.overlay.selected = null;
    viewer.overlay.highlight = [];
    selectedName = null;
    closeSheet();
    viewer.requestFrame();
    return;
  }
  showBlock(best);
}

function nearestSnap(x: number, y: number, r: number): [number, number] | null {
  const s = drawing!.snaps;
  let bi = -1, bd = r * r;
  for (let i = 0; i < s.length; i += 2) {
    const dx = s[i] - x, dy = s[i + 1] - y;
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; bi = i; }
  }
  return bi >= 0 ? [s[bi], s[bi + 1]] : null;
}

// ---------------- 블록 정보 ----------------
function showBlock(it: InsertItem) {
  selectedName = it.name;
  const same = groups.get(it.name) || [];
  viewer.overlay.selected = it;
  viewer.overlay.highlight = same;
  viewer.requestFrame();
  const inView = countInView(same);
  const fmt = (v: number) => (Math.round(v * 1000) / 1000).toString();
  const attrs = it.attribs.length
    ? `<div class="kv">${it.attribs.map((a) => `<div>${esc(a.tag)}</div><div>${esc(a.value)}</div>`).join('')}</div>`
    : '';
  openSheet(`블록: ${displayName(it.name)}`, `
    <div class="kv">
      <div>동일 블록 수량</div><div><span class="big">${same.length.toLocaleString()}</span> 개
        <span class="muted">(현재 화면 안 ${inView}개)</span></div>
      <div>블록명</div><div>${esc(it.name)}</div>
      <div>레이어</div><div>${esc(it.layer)}</div>
      <div>회전</div><div>${fmt(it.rot)}°</div>
      <div>배율</div><div>X ${fmt(it.sx)} / Y ${fmt(it.sy)}</div>
    </div>
    ${attrs ? '<div class="muted">속성</div>' + attrs : ''}
    <div class="row-btns">
      <button class="btn" id="bFitAll">같은 블록 모두 보기</button>
      <button class="btn" id="bList">전체 블록 수량표</button>
    </div>`);
  $('bFitAll').onclick = () => fitTo(same);
  $('bList').onclick = () => openList();
}

function fitTo(items: InsertItem[]) {
  if (!items.length) return;
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const it of items) {
    b[0] = Math.min(b[0], it.bbox[0]); b[1] = Math.min(b[1], it.bbox[1]);
    b[2] = Math.max(b[2], it.bbox[2]); b[3] = Math.max(b[3], it.bbox[3]);
  }
  const w = b[2] - b[0], h = b[3] - b[1];
  const m = Math.max(w, h) * 0.08 || 10;
  viewer.fit([b[0] - m, b[1] - m, b[2] + m, b[3] + m]);
}

function countInView(items: InsertItem[]) {
  const [x0, y0, x1, y1] = viewer.viewBox();
  let n = 0;
  for (const it of items) if (it.x >= x0 && it.x <= x1 && it.y >= y0 && it.y <= y1) n++;
  return n;
}

// ---------------- 블록 수량표 ----------------
let listOpen = false;
let listFilter = '';
let listTimer = 0;
function scheduleListRefresh() {
  clearTimeout(listTimer);
  listTimer = window.setTimeout(renderListRows, 250);
}

function openList() {
  if (!drawing) { toast('먼저 도면을 열어주세요'); return; }
  openSheet(`블록 수량표 (${groups.size}종 / ${drawing.inserts.length.toLocaleString()}개)`, `
    <input id="lq" class="search" placeholder="블록명 검색" value="${esc(listFilter)}" />
    <div class="row-btns">
      <button class="btn" id="lCsv">CSV(엑셀) 저장</button>
      <button class="btn" id="lCopy">표 복사</button>
      <span class="muted" style="align-self:center">‘화면 안’은 지금 보이는 영역의 수량</span>
    </div>
    <table class="list"><thead><tr><th>블록명</th><th class="n">전체</th><th class="n">화면 안</th></tr></thead>
    <tbody id="lrows"></tbody></table>
    ${drawing.warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('')}`);
  listOpen = true;
  const q = $<HTMLInputElement>('lq');
  q.oninput = () => { listFilter = q.value; renderListRows(); };
  $('lCsv').onclick = exportCsv;
  $('lCopy').onclick = () => copyTable();
  renderListRows();
}

function sortedGroups(g: Map<string, InsertItem[]> = groups) {
  return [...g.entries()].sort((a, b) => {
    const an = a[0].startsWith('*') ? 1 : 0, bn = b[0].startsWith('*') ? 1 : 0;
    return an - bn || b[1].length - a[1].length || a[0].localeCompare(b[0], 'ko');
  });
}

function renderListRows() {
  const tb = document.getElementById('lrows');
  if (!tb || !listOpen) return;
  const f = listFilter.trim().toLowerCase();
  const rows = sortedGroups().filter(([n]) => !f || n.toLowerCase().includes(f));
  tb.innerHTML = rows.map(([name, items]) => `
    <tr data-n="${esc(name)}" class="${name === selectedName ? 'sel' : ''}">
      <td>${esc(name)}${name.startsWith('*') ? '<span class="tag">익명</span>' : ''}</td>
      <td class="n">${items.length.toLocaleString()}</td>
      <td class="n">${countInView(items).toLocaleString()}</td>
    </tr>`).join('');
  tb.querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const name = (tr as HTMLElement).dataset.n!;
      selectedName = name;
      viewer.overlay.highlight = groups.get(name) || [];
      viewer.overlay.selected = null;
      viewer.requestFrame();
      tb.querySelectorAll('tr.sel').forEach((r) => r.classList.remove('sel'));
      tr.classList.add('sel');
    });
    tr.addEventListener('dblclick', () => fitTo(groups.get((tr as HTMLElement).dataset.n!) || []));
  });
}

/** 엑셀·카톡에 붙여넣을 수 있도록 탭으로 구분한 표를 복사 */
function copyTable(src: [string, InsertItem[]][] = sortedGroups()) {
  const rows = ['블록명\t수량\t레이어'];
  for (const [name, items] of src) {
    rows.push([name, items.length, [...new Set(items.map((i) => i.layer))].join(' / ')].join('\t'));
  }
  navigator.clipboard.writeText(rows.join('\n'))
    .then(() => toast('블록 수량표를 복사했습니다. 엑셀이나 메모에 붙여넣으세요.'))
    .catch(() => toast('복사하지 못했습니다'));
}

function exportCsv() {
  if (!drawing) return;
  const lines = ['블록명,수량,레이어'];
  for (const [name, items] of sortedGroups()) {
    const layers = [...new Set(items.map((i) => i.layer))].join(' / ');
    lines.push([name, items.length, layers].map(csvCell).join(','));
  }
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const fname = drawing.fileName.replace(/\.(dwg|dxf)$/i, '') + '_블록수량.csv';
  const file = new File([blob], fname, { type: 'text/csv' });
  const nav = navigator as any;
  if (nav.canShare?.({ files: [file] })) {
    nav.share({ files: [file], title: fname }).catch(() => download(blob, fname));
  } else download(blob, fname);
}
function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const csvCell = (v: unknown) => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// ---------------- 영역 수량 ----------------
function showArea(r: [number, number, number, number]) {
  if (!drawing) return;
  const inside = drawing.inserts.filter((it) => it.x >= r[0] && it.x <= r[2] && it.y >= r[1] && it.y <= r[3]);
  const g = new Map<string, InsertItem[]>();
  for (const it of inside) {
    let a = g.get(it.name);
    if (!a) g.set(it.name, (a = []));
    a.push(it);
  }
  const rows = sortedGroups(g);
  viewer.overlay.highlight = inside;
  viewer.overlay.selected = null;
  viewer.requestFrame();
  const fmt = (v: number) => fmtLen(v);
  openSheet(`영역 안 블록 ${inside.length.toLocaleString()}개 (${g.size}종)`, `
    <div class="muted">영역 크기 ${fmt(r[2] - r[0])} × ${fmt(r[3] - r[1])} · 블록 삽입점이 영역 안에 있는 것만 셉니다</div>
    <div class="row-btns"><button class="btn" id="aCopy">표 복사</button></div>
    <table class="list"><thead><tr><th>블록명</th><th class="n">수량</th></tr></thead><tbody>
    ${rows.map(([n, a]) => `<tr data-n="${esc(n)}"><td>${esc(n)}${n.startsWith('*') ? '<span class="tag">익명</span>' : ''}</td><td class="n">${a.length.toLocaleString()}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">영역 안에 블록이 없습니다</td></tr>'}
    </tbody></table>`);
  $('aCopy').onclick = () => copyTable(rows);
  $('sheetBody').querySelectorAll('tr[data-n]').forEach((tr) => tr.addEventListener('click', () => {
    viewer.overlay.highlight = g.get((tr as HTMLElement).dataset.n!) || [];
    viewer.requestFrame();
  }));
}

// ---------------- 길이 측정 ----------------
function unitToMm() {
  return parseFloat($<HTMLSelectElement>('mUnit').value) * (parseFloat($<HTMLInputElement>('mScale').value) || 1);
}
function fmtLen(drawingLen: number) {
  const mm = drawingLen * unitToMm();
  if (mm >= 1000) return `${(mm / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })} m`;
  return `${mm.toLocaleString(undefined, { maximumFractionDigits: 1 })} mm`;
}
viewer.overlay.fmt = fmtLen;

function updateMeasure() {
  const pts = viewer.overlay.measure;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  $('mTotal').textContent = pts.length < 2 ? (pts.length ? '다음 점을 누르세요' : '시작점을 누르세요') : fmtLen(total);
  const segs = Math.max(0, pts.length - 1);
  $('mLast').textContent = segs ? `${segs}구간` + (segs > 1 ? ` · 마지막 ${fmtLen(Math.hypot(pts[segs][0] - pts[segs - 1][0], pts[segs][1] - pts[segs - 1][1]))}` : '') : '';
}
$('mUndo').onclick = () => { viewer.overlay.measure.pop(); viewer.overlay.snapMark = null; updateMeasure(); viewer.requestFrame(); };
$('mClear').onclick = () => { viewer.overlay.measure = []; viewer.overlay.snapMark = null; updateMeasure(); viewer.requestFrame(); };
$('mUnit').onchange = () => { updateMeasure(); viewer.requestFrame(); };
$('mScale').oninput = () => { updateMeasure(); viewer.requestFrame(); };

// ---------------- 공통 UI ----------------
function openSheet(title: string, html: string) {
  listOpen = false;
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  $('sheet').hidden = false;
}
function closeSheet() {
  $('sheet').hidden = true;
  listOpen = false;
}
function busy(on: boolean, msg = '') {
  $('busy').hidden = !on;
  if (msg) $('busyMsg').textContent = msg;
}
let toastTimer = 0;
function toast(msg: string, ms = 2500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), ms);
}
function esc(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

// 오프라인 사용 (PWA)
const isNativeApp = !!(window as any).Capacitor?.isNativePlatform?.();
if (isNativeApp) {
  // 안드로이드 파일 선택기는 .dwg 확장자를 몰라서 파일이 회색으로 막히는 경우가 있음 → 모든 파일 허용
  $<HTMLInputElement>('file').removeAttribute('accept');
}
if (!isNativeApp && 'serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
(window as any).__viewer = viewer; // 디버그/테스트용
