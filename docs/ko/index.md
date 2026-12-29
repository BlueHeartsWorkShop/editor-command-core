---
layout: home

hero:
  name: editor-command-core
  tagline: 에디터를 만들기 위한 의존성 없는 TypeScript 코어 — 우선순위 커맨드, 트랜잭션 undo/redo, 도구 상태 관리.
  actions:
    - theme: brand
      text: 시작하기
      link: /ko/guide
    - theme: alt
      text: 라이브 데모
      link: https://blueheartsworkshop.github.io/editor-command-core/demo/
    - theme: alt
      text: GitHub
      link: https://github.com/BlueHeartsWorkShop/editor-command-core

features:
  - title: 우선순위 커맨드 큐
    details: 동시 실행 수를 제한하며 비동기 커맨드를 우선순위대로 실행합니다. 키 기반 병합, AbortSignal 취소, pause/resume을 지원합니다.
  - title: 트랜잭션 히스토리
    details: 직렬화된 undo/redo, 자동 롤백 트랜잭션, 시간 창 기반 병합, 저장 지점 표시를 제공합니다.
  - title: 경량 PDA/FSM 도구 관리
    details: 기본 도구 하나와 임시 도구 스택, 전환 규칙, 누름·홀드 단축키를 관리합니다.
  - title: 멀티 프레임워크 어댑터
    details: 하나의 subscribe/getSnapshot 계약 위에 React, Vue 3, Svelte 선택적 진입점을 제공합니다.
  - title: 런타임 의존성 0
    details: 렌더링 방식에 묶이지 않는 ESM·CommonJS 빌드. UI 프레임워크는 선택적 peer dependency입니다.
  - title: 최신 자원 관리
    details: 모든 매니저가 Symbol.dispose를 구현하므로 using 선언과 함께 쓸 수 있습니다.
  - title: 헤드리스 EditorCore
    details: v0.3.0에서는 도구 모음 없이도 큐와 히스토리를 조합할 수 있습니다. 큐의 취소 신호가 히스토리까지 전달되며, 커밋 전에 취소되면 실행을 마친 커맨드를 롤백합니다.
  - title: 이벤트와 스냅샷
    details: 공개 EventEmitter와 설정 가능한 에러 핸들러를 제공합니다. 스냅샷은 지연 계산하며, 변경되지 않은 히스토리 스택과 최근 이벤트 배열은 재사용합니다.
---
