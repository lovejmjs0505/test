# 스마트포 캐드뷰어

스마트폰에서 DWG(또는 DXF) 도면을 열어 보는 웹앱(PWA)입니다. 전기공사 현장관리·자재 수량 산출용.

## 기능
- DWG / DXF 열기 (폰 안에서 해석, 서버로 전송 안 함)
- 두 손가락 확대·축소, 한 손가락 이동, ⛶ 전체 보기
- 길이 측정: 점을 차례로 눌러 구간·합계 길이 (끝점 맞춤, 도면단위·배율 보정)
- 블록 선택: 블록을 누르면 블록명·레이어·속성값과 **동일 블록 수량** 표시, 같은 블록 모두 강조
- 블록 수량표: 블록별 전체 수량 / 현재 화면 안 수량, 검색, CSV(엑셀) 저장, 표 복사
- 영역 수량: 한 손가락으로 사각형을 그려 그 안의 블록만 집계 (층·구역별 자재 산출)
- 블록명 표시: 도면 위에 블록 이름표 (도곽처럼 큰 블록은 생략)

## 구조
- `src/worker.ts` — [libredwg-web](https://github.com/mlightcad/libredwg-web)(LibreDWG 웹어셈블리)으로 도면 해석 (웹 워커)
- `src/flatten.ts` — 도면 객체를 선·글자·블록 목록으로 변환 (블록은 재귀적으로 풀어서 좌표 변환)
- `src/viewer.ts` — 캔버스 그리기, 터치 제스처
- `src/main.ts` — 화면(UI), 측정, 블록 수량

## 개발
```bash
npm install
npm run dev      # 같은 와이파이의 폰에서 http://<PC IP>:5173 으로 접속
npm run build    # dist/ 에 배포용 파일 생성 (정적 호스팅 아무 곳에나 올리면 됨)
```

## 알려진 제한 (1차 버전)
- 동적 블록은 `*U123` 같은 익명 이름으로 집계됨 (해석기가 원래 이름 정보를 넘겨주지 않음)
- 해치 무늬, 표(ACAD_TABLE), 멀티 지시선, 3D 객체, 이미지 등은 표시하지 않음
- 글꼴(SHX)은 기본 글꼴로 대체
- 집계는 모형공간에 직접 배치된 블록만 (블록 안의 블록은 미집계)

## 라이선스
해석기(libredwg-web)가 GPL-3.0 이므로 이 앱도 GPL-3.0 을 따릅니다.

## 안드로이드 앱(APK)
[Capacitor](https://capacitorjs.com)로 같은 웹앱을 안드로이드 앱으로 포장합니다.
GitHub Actions(`.github/workflows/android.yml`)가 푸시할 때마다 `smartpo-cad-viewer.apk`(디버그 서명)를 만들어 실행 결과의 Artifacts 에 올립니다.

직접 빌드: `npm run build && npx cap sync android && cd android && ./gradlew assembleDebug` (JDK 21, Android SDK 필요)
