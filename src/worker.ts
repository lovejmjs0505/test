/// <reference lib="webworker" />
import { Dwg_File_Type, LibreDwg } from '@mlightcad/libredwg-web';
import { flatten } from './flatten';
import type { WorkerRequest, WorkerResponse } from './types';

let libPromise: Promise<LibreDwg> | null = null;
const post = (m: WorkerResponse, t?: Transferable[]) => (self as any).postMessage(m, t || []);

function getLib() {
  // wasm 파일 위치는 번들러(Vite)가 자동으로 처리
  if (!libPromise) libPromise = LibreDwg.create();
  return libPromise;
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'open') return;
  try {
    post({ type: 'progress', message: '해석기 불러오는 중…' });
    const lib = await getLib();
    post({ type: 'progress', message: '도면 해석 중…' });
    const isDxf = /\.dxf$/i.test(msg.name);
    const content: string | ArrayBuffer = isDxf ? new TextDecoder().decode(msg.data) : msg.data;
    const dwg = lib.dwg_read_data(content, isDxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG);
    if (dwg === undefined || dwg === null) throw new Error('도면을 읽지 못했습니다. 지원하지 않는 버전이거나 손상된 파일일 수 있습니다.');
    let version = '';
    try { version = lib.dwg_get_version_type(dwg)?.description ?? ''; } catch { /* ignore */ }
    const db = lib.convert(dwg);
    lib.dwg_free(dwg);
    post({ type: 'progress', message: '화면 데이터 만드는 중…' });
    const drawing = flatten(db, msg.name, version);
    const tf: Transferable[] = [drawing.snaps.buffer];
    for (const b of [...drawing.lines, ...drawing.fills]) tf.push(b.coords.buffer, b.counts.buffer);
    post({ type: 'done', drawing }, tf);
  } catch (err: any) {
    post({ type: 'error', message: err?.message || String(err) });
  }
};
