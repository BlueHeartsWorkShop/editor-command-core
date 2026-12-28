[English](./CHANGELOG.md) | **한국어**

# 변경 이력

이 프로젝트의 주요 변경 사항을 기록합니다.

형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 따르며, 버전은 [Semantic Versioning](https://semver.org/lang/ko/)을 준수합니다.

## [Unreleased]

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

[Unreleased]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/BlueHeartsWorkShop/editor-command-core/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/BlueHeartsWorkShop/editor-command-core/releases/tag/v0.1.0
