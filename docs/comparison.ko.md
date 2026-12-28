[English](./comparison.md) | **한국어**

# 비교

`editor-command-core`는 커스텀 에디터의 헤드리스 커맨드·히스토리·도구 상태 계층에 집중합니다. 대부분의 대안은 세 문제 중 하나만 단독으로 해결하거나, 특정 상태 관리 라이브러리에 묶여 있거나, 도메인 특화 완성형 에디터(캔버스·리치 텍스트) 전체를 제공합니다. 외부 프로젝트의 기능은 버전에 따라 달라지므로 결정하기 전에 각 프로젝트의 문서를 확인하세요.

## 기능 비교표

| | `editor-command-core` | [`p-queue`](https://github.com/sindresorhus/p-queue) | [`zundo`](https://github.com/charkour/zundo) / [`redux-undo`](https://github.com/omnidan/redux-undo) | [`immer` 패치](https://immerjs.github.io/immer/patches/) | [`xstate`](https://github.com/statelyai/xstate) | 완성형 에디터 ([`tldraw`](https://github.com/tldraw/tldraw) / [`ProseMirror`](https://prosemirror.net/) / [`Lexical`](https://lexical.dev/)) |
| --- | --- | --- | --- | --- | --- | --- |
| 주된 목적 | 에디터 코어: 큐 + 히스토리 + 도구 관리 | 비동기 작업 큐 | Zustand / Redux용 스냅샷 undo/redo | 불변 상태 diff 및 패치 | 범용 액터·스테이트차트 엔진 | 완성형 캔버스·리치 텍스트 에디터 |
| 런타임 의존성 | 없음 (0개) | 패키지 매니페스트 확인 | Zustand 또는 Redux | `immer` | `xstate` | 프레임워크·에디터 패키지 |
| 렌더링 / 문서 모델 | 무관 (rendering-agnostic) | 무관 | 스토어 상태에 종속 | 일반 JS / 불변 상태 | 무관 | 자체 캔버스·리치 텍스트 모델 내장 |
| 우선순위 비동기 큐 + 병합 | 내장 (`coalesceKey`, FIFO 동률, `AbortSignal`) | 우선순위·`AbortSignal` 지원, 키 병합 미내장 | 없음 | 없음 | 액터 메일박스 (우선순위 병합 큐 아님) | 도메인별 내부 파이프라인 |
| Undo/redo 방식 | 비동기 커맨드 패턴 (`execute`/`undo`/`redo`) | 없음 | 상태 스냅샷 | 동기 JSON 유사 패치 | 직접 구현 | 자체 문서 트랜잭션 |
| 중첩 트랜잭션 및 롤백 | 내장 (`tx.transaction`, 롤백 실패 시 `AggregateError`로 reject) | 없음 | 없음 | 패치 수동 그룹화 | 없음 | 자체 문서 모델 내 내장 |
| 시간 창 기반 커맨드 병합 | 내장 (`mergeKey`, `mergeWindowMs`, `mergeWith`) | 없음 | 스로틀링 / 동등성 필터 | 패치 수동 압축 | 없음 | 도메인별 구현 |
| 임시 도구 스택 (PDA/FSM) | 내장 (`pushTemporary`/`popTemporary`) | 없음 | 없음 | 없음 | 범용 스테이트차트 (도구 스택 미내장) | 내장 (`tldraw` 등 캔버스 에디터) |
| 누름·홀드 단축키 바인딩 | 내장 (`Space` 홀드, IME/입력 필드/데드 키 가드) | 없음 | 없음 | 없음 | 없음 | 내장 |
| UI 프레임워크 어댑터 | 선택적 React, Vue 3, Svelte 어댑터 | 없음 | Zustand / Redux 바인딩 | 없음 | 공식 React, Vue, Svelte 패키지 | 주로 React 또는 DOM 특화 |
| 통합 퍼사드 | `EditorCore` / `createEditorCore` (큐 + 히스토리 + 도구 모음, 큐 경유 히스토리 작업, 단일 `dispose()`) | 없음 | 없음 | 없음 | 없음 | 에디터 인스턴스에 내장 |
| 큐 내부 구조 | `IndexedBinaryHeap`(조회 O(1), 키 기반 갱신·삭제 O(log n)), O(1) 링 버퍼 이벤트 로그 | — | — | — | — | — |
| 스냅샷·구독 | 큐 lazy 스냅샷, React/Vue/Svelte `selector` + `isEqual` | 이벤트 에미터 | Zustand / Redux selector 활용 | 없음 | 액터 구독 | 프레임워크별 |
| 타입 있는 생명주기 이벤트 | 큐·히스토리·도구 모음의 `onEvent` | 이벤트 에미터 | 없음 | 없음 | Inspection API | 도메인별 |
| 자원 퇴출 | `command.dispose`, `onEvict` (`depth` / `branch` / `clear` / `dispose`) | 없음 | 깊이 제한만 | 없음 | 없음 | 도메인별 |

## 비동기 큐 (`p-queue`)

`p-queue`는 동시 실행 제한, 우선순위, 타임아웃, 속도 제한(`interval`/`intervalCap`), `AbortSignal`을 지원하는 검증된 프로미스 큐입니다. HTTP 요청이나 백그라운드 작업에 시간 기반 속도 제한이 필요하다면 `p-queue`가 더 적합합니다.

`editor-command-core`의 `PriorityCommandQueue`는 인터랙티브 에디터에 맞춰 설계되었습니다.

- **키 기반 병합(`coalesceKey`)**: 반복되는 프리뷰 렌더링이나 레이아웃 재계산이 들어오면 대기 중인 항목을 제자리에서 교체하며, 더 높은 우선순위(`Math.min`)를 유지하고 대체된 핸들을 `CommandCoalescedError`로 reject합니다.
- **외부 스토어 계약**: microtask 배칭과 크기 제한 `recentEvents` 로그를 포함한 `subscribe()`/`getSnapshot()`을 제공하므로 툴바 스피너나 상태 패널을 별도 접착 코드 없이 바로 연결할 수 있습니다.
- **속도 제한(rate-limiting) 미포함**: 시간 간격 스로틀링보다는 동시성, 우선순위, pause/resume, 취소에 집중합니다.

## 스토어 수준 undo/redo (`zundo`, `redux-undo`, `immer` 패치)

`zundo`(Zustand)나 `redux-undo`(Redux) 같은 스냅샷 미들웨어는 스토어 상태가 바뀔 때마다 스냅샷을 자동으로 기록합니다. `immer`의 `produceWithPatches`는 동기 상태 전이에서 최소한의 정방향·역방향 패치를 생성합니다. 에디터 전체 상태가 단일 동기 JS 스토어에 들어가고 메모리 부담이 크지 않다면 두 방식 모두 매우 편리합니다.

`HistoryManager`는 대신 **커맨드 패턴**을 택합니다.

- **비동기 작업과 외부 부수 효과**: WebGL/Canvas 버퍼, WebAssembly/Rust 엔진, IndexedDB, 원격 리소스 핸들처럼 `async` 작업이 필요한 커맨드에 직접 `undo()`/`redo()` 로직을 정의할 수 있습니다.
- **원자적 중첩 트랜잭션**: `history.transaction()`과 `tx.transaction()`은 실패 시 적용된 커맨드를 역순으로 자동 롤백하고, 중첩 경계 너머로 롤백 실패(`AggregateError`)를 전파하며, 롤백에 실패하면 저장 상태를 오염 처리(`isDirty = true`)합니다.
- **시간 창 기반 병합**: 드래그나 슬라이더 조작처럼 같은 `mergeKey`를 가진 연속 커맨드를 `mergeWindowMs` 안에서 하나의 undo 단계로 합칩니다(깊은 호출 스택이 쌓이지 않는 평탄 병합 체인 사용).
- **프레임워크·스토어 독립**: Zustand, Redux, Pinia, 일반 클래스, 비-JS 엔진 어느 쪽과도 함께 쓸 수 있습니다.

실시간 멀티플레이어 공동 편집에서 각 사용자가 자기 작업만 되돌려야 하는 CRDT undo/redo가 필요하다면 [`yjs`](https://docs.yjs.dev/api/undo-manager) (`Y.UndoManager`) 같은 CRDT 라이브러리를 사용하는 것이 맞습니다.

## 상태 머신 (`xstate`)

`xstate`는 계층 상태, 병렬 영역, 액터 생성, 지연 전이, 영속화, 시각화 도구를 모두 제공하는 완전한 액터·스테이트차트 런타임입니다. 복잡한 멀티스텝 워크플로나 분산 액터 그래프에는 `xstate`가 훨씬 강력합니다.

`ToolsetManager`는 의도적으로 작고 에디터에 특화되어 있습니다.

- **기본 도구 + 임시 푸시다운 스택**: `select`나 `draw` 도구를 쓰다가 `Space`를 눌러 임시로 `pan`, `Z`를 눌러 `zoom`으로 전환하고 키를 떼면 원래 도구로 복귀하는 디자인 툴 패턴을 그대로 모델링합니다.
- **단축키 바인딩 내장**: `bindShortcuts()`가 누름·홀드 단축키, 입력 필드 및 IME 조합 무시, `blur`/`focusout` 시 누락된 `keyup` 복구, macOS `Alt` 데드 키의 물리 `KeyboardEvent.code` 폴백까지 처리합니다.

## 완성형 에디터 프레임워크 (`tldraw`, `ProseMirror`, `Lexical`)

화이트보드나 리치 텍스트 에디터를 만든다면 `tldraw`, `ProseMirror`, `Lexical`에서 시작하는 편이 훨씬 빠릅니다. 검증된 문서 스키마, 선택 모델, 접근성, 렌더링 파이프라인이 모두 들어 있습니다.

`editor-command-core`는 기성 에디터 프레임워크가 맞지 않는 **커스텀 에디터**를 위한 코어입니다. CAD·2D/3D 캔버스, 노드 그래프, 타임라인·오디오·비디오 에디터, 지도·다이어그램 도구, 자체 WebGL/Canvas2D/WASM 앱에 잘 맞습니다.

## 직접 조합 (`p-queue` + `immer`/`zundo` + `xstate` + 커스텀 키 리스너)

각 계층을 별도 라이브러리로 조합하면 계층별 교체와 업그레이드가 자유롭습니다. 대신 여러 의존성과 서로 다른 구독 모델을 React/Vue/Svelte에 연결해야 하고, 재진입 라이프사이클 훅·중첩 롤백 오염·SSR 구독 누수·창 포커스 이탈 시 홀드 단축키 고착 같은 에디터 특유의 엣지 케이스를 직접 해결해야 합니다.

## `editor-command-core`가 맞는 경우

- **런타임 의존성 0개**, strict TypeScript 타입, ESM/CJS 듀얼 빌드.
- **독립적인 3개 모듈**(`PriorityCommandQueue`, `HistoryManager`, `ToolsetManager`)이 작은 `subscribe`/`getSnapshot` 스토어 계층만 공유하므로 셋 다 쓰거나 필요한 하나만 골라 쓸 수 있습니다.
- **선택적 React, Vue 3, Svelte 어댑터**와 SSR 안전 구독, `Symbol.dispose`(`using`) 지원.
- **렌더링·상태 방식 무관**: Canvas2D, SVG, WebGL, WebGPU, DOM, WASM/Worker 엔진 어디에나 붙일 수 있습니다.
- **v0.2.0 아키텍처**: 선택적 `EditorCore` 퍼사드, 키 기반 갱신이 O(log n)인 인덱스 힙, O(1) 링 버퍼 이벤트 로그, lazy 큐 스냅샷, `selector`/`isEqual` 구독, 자원 정리를 위한 `onEvict`/`command.dispose`.

## 트레이드오프

- **문서 모델·렌더러 미포함**: 씬 그래프, 선택 상태, 렌더링은 직접 구현합니다.
- **커맨드 작성 필요**: 자동 스냅샷 미들웨어(`zundo`)와 달리 되돌릴 작업마다 `execute`와 `undo`를 정의해야 합니다.
- **단일 사용자 로컬 히스토리**: 실시간 멀티플레이어용 CRDT/OT 충돌 해결은 포함하지 않습니다.
- **속도 제한·풀 스테이트차트 미포함**: 시간 간격 스로틀링 큐나 병렬·계층 스테이트차트가 필요하면 `p-queue`나 `xstate`가 더 적합합니다.

[가이드](./guide.ko.md) · [프레임워크](./frameworks.ko.md) · [아키텍처](./architecture.ko.md) · [API 레퍼런스](./api.ko.md)
