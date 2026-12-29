[English](https://github.com/BlueHeartsWorkShop/editor-command-core/blob/main/CHANGELOG.md) | **한국어**

# 변경 이력

이 프로젝트의 주요 변경 사항을 기록합니다.

형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 따르며, 버전은 [Semantic Versioning](https://semver.org/lang/ko/)을 준수합니다.

## [Unreleased]

## [0.3.0] - 2026-12-29

### 추가

- **코어 & 오류 처리**: 재사용 가능한 `EventEmitter<TEvent>`를 공개하고 `StoreEmitter`, `PriorityCommandQueue`, `HistoryManager`, `ToolsetManager`, `EditorCore`에 주입 가능한 `onError?: (error: unknown) => void` 옵션을 추가했습니다(미지정 시 `reportAsyncError` 폴백).
- **헤드리스 `EditorCore`**: `EditorCoreConfig.toolset`을 선택적(optional)으로 완화해 도구 정의 없이 `queue + history` 조합만으로 헤드리스/문서 에디터를 구성할 수 있습니다.
- **큐 ↔ 히스토리 `AbortSignal` 전파**: `HistoryCommand.execute/undo/redo`, `TransactionContext`, `HistoryManager.execute()`, `HistoryManager.transaction()`에 선택적 `signal?: AbortSignal` 지원을 추가하고 `EditorCore.executeQueued()`/`transactionQueued()`에 연결해 커밋 직전 취소 시 실행을 중단하고 이미 실행된 트랜잭션 단계를 롤백합니다.
- **취소 정리 대기 `drain`**: `PriorityCommandQueue.drain({ includeCancelled?: boolean })` 옵션을 추가해 취소 후 정리 중인(winding-down) 비동기 작업 완료까지 안전하게 대기할 수 있습니다.

### 변경

- **내부 모듈 구조 개편**: `src/`를 단일 책임 기준의 `core/`, `queue/`, `history/`, `toolset/`, `shortcuts/`, `adapters/` 모듈로 재편했습니다(`HistoryManager`를 `types`/`merge`/`eviction`/`transaction`/`history-manager`로 분해, `RingBuffer` 및 `adapters/shared.ts` 추출). 기존 `.`, `./react`, `./vue`, `./svelte` 공개 export와 `"sideEffects": false`는 100% 하위 호환을 유지합니다.
- **스냅샷 성능·메모리 최적화**: `ToolsetManager`를 `lazy: true` 지연 평가로 통일하고, `undoStack`/`redoStack`/`recentEvents`에 변경 버전 캐싱을 도입해 스칼라 상태 변경 시 `O(N)` 배열 재할당을 제거했으며, `StoreEmitter.dispose()` 시 캐시된 스냅샷 참조를 해제합니다.
- **단축키 단일 진실 공급원(SSOT)**: `ToolsetManager.bindShortcuts()`의 ~110줄 중복 단축키 로직을 제거하고 `shortcuts/shortcuts.ts`에 위임하도록 통합했습니다.
- **React Concurrent 안전화**: `src/adapters/react.ts`의 렌더 중 ref 직접 변이를 제거하고 committed ref에 `{ store, selector, isEqual, selected }`를 함께 추적해 custom `isEqual` 사용 중 selector 전환 시 stale 객체가 반환되지 않도록 개선했습니다.

### 수정

- **ToolsetManager 생성자 초기화 순서**: `initial.onEnter()` 호출 이전에 `StoreEmitter`를 초기화해 `onEnter` 내부에서 `getSnapshot()`/`refresh()`가 안전하게 동작하도록 수정했습니다.
- **ToolsetManager `dispose()` 리소스 누수**: 개별 `unbind()` 호출을 `try/catch`와 `finally`로 감싸 앞선 해제 오류가 발생해도 나머지 바인딩·이벤트·`store.flush()`/`store.dispose()`가 모두 실행되도록 보장했습니다.
- **ToolsetManager `getSnapshot()` 순수성**: `getSnapshot()` 중 지연된 `flushReleased()`를 중복 방지 마이크로태스크로 예약해 React Concurrent Mode에서 `useSyncExternalStore` 읽기가 순수하게 유지되도록 수정했습니다.
- **PriorityCommandQueue `dispose()` 정리 순서**: `clearPending()` 이벤트 발행 중 `runningCount`가 조기에 0으로 보이지 않도록 대기 항목 정리와 실행 중 항목 abort 이후 `running.clear()` 및 `resolveDrains()`를 마무리하도록 조정했습니다.

## [0.2.2] - 2026-12-28

### 수정

- **PriorityCommandQueue**: 6개 커맨드 상태 모두(`maxEventLog: 0` 포함)에 대해 `appendEvent()` + `store.invalidate()` + `emitEvent()`를 복원하고, `dispose()`에서 `eventListeners.clear()`를 복원했으며, `abortEntry()`가 `notify` 플래그를 준수하도록 수정해 `batchNotifications: false`에서 `clearPending()`이 1회만 알리도록 바로잡았습니다.
- **HistoryManager**:
  - `dispose()`에서 남은 `pendingEvictions`를 `"dispose"` 사유로 정리하고 `commit()`의 중복 깊이 퇴출을 제거해 모든 퇴출 항목이 정확히 한 번만 실행되도록 수정했습니다.
  - 최상위 `bindDispose(command)`를 추출하고 `merge()`에서 기존 `disposables` 배열에 `push`하도록 변경해(O(1) 분할 상환) 클로저가 이전 커맨드를 붙잡지 않게 했습니다.
  - `clear()` 항목을 `pendingEvictions`에 넣어 재진입 `dispose()` 시 남은 항목을 `"dispose"`로 정리하고 `"clear"` 이벤트를 건너뛰도록 수정했습니다. 롤백 중 재진입 `dispose()` 시 남은 커맨드의 `undo()`를 중단하고 `discardInFlight()`를 호출하며, 유한하지 않은 `command.timestamp`를 `RangeError`로 거부합니다.
- **단축키 및 ToolsetManager**:
  - `matchesShortcut()`에서 빈 단축키를 차단하고, 영문자·숫자·이름 있는 키의 예상치 못한 `Shift`를 거부(Shift 구두점은 유지)하며, CJK IME `Process` / `keyCode === 229` 이벤트를 무시하고 `event.composedPath?.()[0] ?? event.target`을 사용하도록 수정했습니다.
  - `ToolsetManager` 생성 시 `initial.onEnter`를 초기 스냅샷 생성보다 먼저 실행해 `canActivate`가 컨텍스트 초기화 이후 1회만 실행되게 하고, `config.transitions`를 불변 `Map<TToolId, ReadonlySet<TToolId>>`로 스냅샷했습니다.
- **StoreEmitter**: `flush()`에 `flushing` 가드와 반복 `while (this.pending && !this.disposed)` 루프를 추가해 `batchNotifications: false`에서의 재귀/중복 알림을 방지했습니다.

### 문서 및 테스트

- `README.md` 및 `README.ko.md`를 갱신했습니다(`IndexedBinaryHeap`, 큐·히스토리 lazy `StoreEmitter`, `onEvict` 및 `HistoryCommand.dispose`).
- `docs/guide.md` 및 `docs/guide.ko.md`에 대칭적인 트러블슈팅 및 레시피 섹션을 추가했습니다.
- `tests/arch-round1-regressions.test.ts`에 Round 1 회귀 테스트 14건을 추가했습니다(전체 168/168 통과).

## [0.2.1] - 2026-12-28

### 수정

- **PriorityCommandQueue**: 동기 링 버퍼 기록(`appendEvent`)과 이벤트 리스너 전달(`emitEvent`)을 분리하고 상태·링 버퍼 갱신 이후에 `invalidate()`를 호출하도록 수정해, `batchNotifications: false` 환경의 `recentEvents` 누락과 중복 알림을 제거했습니다.
- **HistoryManager**: `commit()`의 분기 퇴출(branch eviction) 중 재진입 `dispose()`가 발생할 때 지연 깊이 퇴출과 남은 redo 항목을 `"dispose"` 사유로 한 번만 정리하고 해제 이후 이벤트를 발생시키지 않도록 보강했습니다.

### 문서 및 테스트

- `docs/architecture*.md`와 `docs/api*.md`에서 `PriorityCommandQueue`와 `HistoryManager` 모두 lazy `StoreEmitter`를 사용하도록(`ToolsetManager`만 eager) 바로잡고 `invalidate()` 설명을 갱신했습니다.
- `docs/architecture*.md`와 `CHANGELOG*.md`에서 `ToolsetManager.bindShortcuts`가 공용 단축키 헬퍼를 재사용하면서 자체 키보드/포커스 리스너 루프를 유지한다고 명확히 기술했습니다.
- `SECURITY.md` 지원 버전 표에 `0.2.x`를 추가했습니다.
- `RT-01`, `RT-02`, `IndexedBinaryHeap.clear()`/`toArray()`, `EditorCore` 인스턴스 설정 및 `dispose()` 에러 집계, React 어댑터 커스텀 `isEqual`·스토어 교체, `onEvent`/`onEvict`/`command.dispose` 에러 격리 단위 테스트를 추가했습니다.

## [0.2.0] - 2026-12-28

### 추가

- `PriorityCommandQueue`, `HistoryManager`, `ToolsetManager`를 묶는 `EditorCore` 퍼사드와 `createEditorCore()`(`EditorCoreConfig`, `QueuedHistoryOptions` 포함). `executeQueued()`, `transactionQueued()`, 단일 `dispose()`를 제공합니다.
- `IndexedBinaryHeap<TKey, TValue>`: `has`/`get`/`peek` O(1), `set`/`delete`/`pop` O(log n).
- 독립 단축키 엔진: `bindShortcuts`, `parseShortcut`, `matchesShortcut`, `isEditableTarget`, `isSpaceControlTarget`, `getOwnerWindow`와 `ParsedShortcut` / `ShortcutBinding` 타입.
- `StoreEmitterOptions`(`batchNotifications`, `lazy`). `StoreEmitter`가 `boolean | StoreEmitterOptions`를 받습니다.
- `PriorityCommandQueue`(`CommandEventListener`), `HistoryManager`(`HistoryEvent`, `HistoryEventListener`), `ToolsetManager`(`ToolsetEvent`, `ToolsetEventListener`)의 타입 있는 `onEvent(listener)` 훅.
- `HistoryCommand.dispose()`, `HistoryManagerOptions.onEvict`, `HistoryEvictReason` 타입(`"depth"`, `"branch"`, `"clear"`, `"dispose"`).
- `RollbackFailureError` export(`code: "ROLLBACK_FAILURE"`).
- React, Vue, Svelte 어댑터(`useExternalStore`, `useExternalStoreWithStop`, `useCommandQueue`, `useHistory`, `useToolset`, `toSvelteStore`, `createCommandQueueStore`, `createHistoryStore`, `createToolsetStore`)에 선택적 `selector`, `isEqual` 인자와 `SnapshotSelector`, `EqualityFn` 타입 추가.

### 변경

- `PriorityCommandQueue`가 대기 커맨드를 `IndexedBinaryHeap`에 보관하므로 병합·취소 시 큐 전체를 탐색하지 않으며, 이벤트 로그는 고정 크기 O(1) 링 버퍼에 보관합니다.
- `PriorityCommandQueue`와 `HistoryManager`가 lazy `StoreEmitter`를 사용합니다. 스냅샷은 `getSnapshot()` 호출 또는 알림이 리스너에 도달할 때 다시 만들어집니다.
- `ToolsetManager.bindShortcuts`는 공용 단축키 파싱·매칭·대상 판별 헬퍼를 재사용하면서 임시 도구 프레임과 지연 해제를 위한 자체 리스너 루프를 유지합니다.
- `ToolsetManager`가 훅 에러 때만이 아니라 모든 `activate`, `pushTemporary`, `popTemporary` 이후 스냅샷을 갱신합니다.
- README, CHANGELOG, 가이드, API 레퍼런스, 아키텍처, 프레임워크, 비교, 인덱스 문서(영·한)를 v0.2.0에 맞게 갱신했습니다.

### 수정

- 생명주기·재진입 강화: 진행 중인 `execute`, `undo`, `redo`, `transaction`, `mergeWith()` 중에 `HistoryManager`를 `dispose()`하면 대기 중인 커맨드를 정확히 한 번 폐기하고(`command.dispose`, `"dispose"` 사유의 `onEvict`), 해제 이후 이벤트를 발생시키지 않으며 `savedCursor`를 건드리지 않습니다.
- `command.dispose`, `onEvict`, `onEvent` 리스너에서 발생한 에러는 큐·히스토리·도구 모음 동작을 깨뜨리지 않고 비동기로 보고됩니다. 이벤트 전달은 리스너 복사본을 순회하며 도중에 제거된 리스너는 건너뜁니다.
- 큐·히스토리·도구 모음의 `dispose()`가 스토어를 해제하기 전에 마지막 스냅샷을 발행하므로 구독자가 최종 상태를 확인할 수 있습니다.
- `EditorCore.dispose()`는 한 매니저가 throw 해도 모든 매니저를 시도한 뒤 모인 에러를 다시 던집니다.

## [0.1.3] - 2026-12-28

### 추가

- `p-queue`, `zundo`, `redux-undo`, `immer` 패치, `yjs`, `xstate`, 완성형 에디터(`tldraw`, `ProseMirror`, `Lexical`), 직접 조합(DIY)과 비교하는 영·한 비교 가이드(`docs/comparison.md`, `docs/comparison.ko.md`)를 추가하고 VitePress 사이드바에 반영했습니다.

### 변경

- `README.md`와 `README.ko.md`에 비교 요약 표와 `useExternalStoreWithStop`, `refresh()`, `dispose()` 항목을 추가하고, npmjs.com에서 링크가 깨지지 않도록 README·CHANGELOG의 모든 링크를 GitHub 절대 URL로 통일했습니다.
- `docs/api*.md`의 롤백·복구 실패 시 `AggregateError` 및 `isDirty` 동작, `docs/guide*.md`의 `batchNotifications` 범위, `docs/releasing*.md`의 기존 태그 커밋 검증, `CONTRIBUTING.md`의 Node.js `>=20` 및 명령어 안내를 보강했습니다.

## [0.1.2] - 2026-12-28

### 변경

- `.github/workflows/release.yml`을 `build`(`contents: read`)와 `publish`(`id-token: write`, `environment: npm`) 두 job으로 분리해 패킹된 tarball 아티팩트만 배포하도록 강화하고, `origin/main` 조상 커밋 검증 및 프리릴리스(`--tag next` / `--prerelease`) 지원을 추가했습니다.
- `moduleResolution: "node"`(node10) 소비자를 위해 `package.json`에 `typesVersions`를 추가하고 배포 `files`에 `CHANGELOG.ko.md`를 포함했습니다.

### 수정

- **HistoryManager**: 중첩 트랜잭션의 롤백 실패를 바깥 트랜잭션으로 전파해 에러를 catch하더라도 손상된 상태가 커밋되지 않도록 수정했습니다. 트랜잭션 콜백이 예외를 던진 뒤 아직 시작되지 않은 대기 `tx` 작업 실행을 건너뛰며, 복구/롤백 실패 시 `savedCursor = null`(`isDirty = true`)로 설정하고, `maxDepth`, `mergeWith` 롤백, `clear()`/`dispose()` 직렬화, 재진입 동작을 강화했습니다.
- **ToolsetManager**: 전환 맵 조회에 `Object.hasOwn`을 사용해 `Object.prototype` 충돌을 차단했습니다. macOS `Alt` 데드 키(`Dead`)의 물리 `code` 폴백을 지원하고, `event.key`가 없는 합성 키보드 이벤트를 안전하게 처리하며, `canActivate` 가드를 `run()`으로 감쌌습니다. 또한 `store.invalidate()` 중 `canActivate`에서 `dispose()`된 경우를 포함해 `dispose()` 이후 남은 라이프사이클 훅 실행을 중단하고, stale 홀드 해제 시 `unbind()`/`dispose()`된 리스너 재진입을 차단하며, `pushTemporary` 롤백의 `onResume` 중 해제된 홀드 도구가 정상 pop되도록 수정했습니다.
- **PriorityCommandQueue & StoreEmitter**: 비표준 `AbortController` 폴리필이 동기 throw하더라도 Promise가 영구 대기하지 않도록 `abort()` 전에 `reject()`를 호출합니다. `Uint8Array` 등 `ArrayBufferView` 스냅샷에 대한 `Object.freeze`를 건너뛰고 재진입 리스너·해제 경로를 강화했습니다.
- **Vue & Svelte 어댑터**: `window`가 없는 Vue 컴포넌트에서는 구독을 `onBeforeMount`로 미뤄 SSR 구독 누수를 막으면서 비-DOM 커스텀 렌더러 반응성을 유지합니다. effect scope 밖 호출 시 경고 및 누수 방지, `useExternalStoreWithStop` 추가, Svelte 어댑터 에러 정리를 보강했습니다.
- **데모 & 문서**: 트랜잭션 진행 중 Undo/Redo를 비활성화하고 이동할 도형이 없을 때 `"Already aligned."`를 표시하도록 개선했습니다. 커맨드 훅 재진입 교착 경고와 중첩 롤백 동작, 강화된 릴리스 보안 가이드를 문서화하고 CI 매트릭스에 Node 20을 추가했습니다.

## [0.1.1] - 2026-12-28

### 수정

- GitHub Actions OIDC Trusted Publishing + Sigstore provenance로 정식 배포 (`0.1.0` 초기 스테이징 충돌 해소).

## [0.1.0] - 2026-12-28

### 추가

- `BinaryHeap` 기반 `PriorityCommandQueue`: FIFO 동률 처리 우선순위, 동시 실행 제한, 키 기반 병합, `AbortSignal` 취소, pause/resume, drain, 이벤트 로그.
- `HistoryManager`: 직렬화된 undo/redo, 롤백을 지원하는 중첩 트랜잭션, 시간 창 기반 병합, 저장 상태 추적, 깊이 제한.
- `ToolsetManager`: 기본 도구 상태 머신, 임시 도구 스택, 가드, 라이프사이클 훅, 누름·홀드 단축키.
- React, Vue 3, Svelte 어댑터.
- 모든 매니저의 `Symbol.dispose` 지원.
- 타입 선언을 포함한 ESM·CommonJS 빌드.
- 영문·한국어 문서 사이트와 인터랙티브 데모.

[Unreleased]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/releases/tag/v0.1.0
