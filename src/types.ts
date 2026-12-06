/** 워커가 메인 스레드로 넘겨주는 "그리기용" 도면 데이터 */

/** 같은 색의 선들을 묶은 묶음. coords 는 origin 기준 상대좌표 [x0,y0,x1,y1,...] */
export interface LineBatch {
  color: string;
  coords: Float64Array;
  /** 각 폴리라인의 점 개수 */
  counts: Uint32Array;
}

export interface TextItem {
  x: number; y: number; // origin 기준
  h: number;            // 글자 높이 (도면 단위)
  rot: number;          // 라디안
  text: string;
  color: string;
  /** 0=왼쪽, 1=가운데, 2=오른쪽 */
  align: 0 | 1 | 2;
  /** 0=기준선, 1=아래, 2=가운데, 3=위 */
  valign: 0 | 1 | 2 | 3;
}

export interface InsertItem {
  /** 화면/집계에 쓰는 블록 이름 */
  name: string;
  layer: string;
  x: number; y: number; // 삽입점 (origin 기준)
  rot: number;          // 도
  sx: number; sy: number;
  bbox: [number, number, number, number]; // minx,miny,maxx,maxy (origin 기준)
  attribs: { tag: string; value: string }[];
}

export interface Drawing {
  fileName: string;
  version: string;
  /** 상대좌표 기준점 (큰 좌표에서도 정밀도 유지용) */
  origin: [number, number];
  /** INSUNITS 값 */
  insUnits: number;
  bbox: [number, number, number, number];
  /** 처음 화면에 맞출 주요 영역 (외곽 쓰레기 객체 제외) */
  viewBbox: [number, number, number, number];
  lines: LineBatch[];
  fills: LineBatch[];
  texts: TextItem[];
  inserts: InsertItem[];
  /** 스냅용 점 [x,y,...] (끝점·중심점) */
  snaps: Float64Array;
  layers: string[];
  warnings: string[];
  stats: Record<string, number>;
}

export type WorkerRequest = { type: 'open'; name: string; data: ArrayBuffer };
export type WorkerResponse =
  | { type: 'progress'; message: string }
  | { type: 'done'; drawing: Drawing }
  | { type: 'error'; message: string };
