[English](./releasing.md) | **한국어**

# 릴리스

릴리스는 `.github/workflows/release.yml`이 npm [Trusted Publishing](https://docs.npmjs.com/trusted-publishers)(OIDC)으로 배포합니다. 저장소나 secrets에 npm 토큰을 저장하지 않습니다.

## 최초 1회 설정

1. **첫 배포.** npm은 이미 존재하는 패키지에만 trusted publisher를 연결할 수 있습니다. 맨 처음 버전은 메인테이너가 깨끗한 체크아웃에서 2FA로 직접 로그인해 수동 배포합니다.

   ```sh
   pnpm install --frozen-lockfile
   pnpm check
   npm publish --access public
   ```

2. **GitHub environment 및 태그 보호.** *Settings → Environments*에서 `npm` 환경을 만들고 **required reviewers**를 필수 설정합니다. **Deployment branches and tags**는 `main`과 `v*`로 제한하고, `v*` 태그에 **tag ruleset**을 추가합니다(태그 이름 제한만으로는 쓰기 권한자가 병합되지 않은 커밋에 태그를 붙이는 것을 막지 못합니다).

3. **Trusted publisher.** 최신 npm CLI로 등록합니다.

   ```sh
   npm trust github editor-command-core --file release.yml --repo BlueHeartsWorkShop/editor-command-core --env npm --allow-publish -y
   ```

4. **GitHub Pages.** *Settings → Pages → Source*를 **GitHub Actions**로 설정합니다.

## 릴리스 체크리스트

1. `package.json`의 `version`을 올립니다.
2. `CHANGELOG.md`와 `CHANGELOG.ko.md`의 `[Unreleased]` 항목을 새 버전으로 옮깁니다.
3. 로컬에서 검증합니다.

   ```sh
   pnpm check
   pnpm docs:build
   ```

4. `main`에 병합합니다.
5. 버전과 일치하는 태그를 push합니다.

   ```sh
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```

   또는 `main`에서 **Release** 워크플로를 `workflow_dispatch`로 실행합니다. 태그는 워크플로가 생성합니다.

## 워크플로가 하는 일

빌드·테스트 의존성이 `id-token: write` 권한으로 실행되지 않도록 워크플로는 두 job으로 분리되어 있습니다.

1. **`build` job (`contents: read`):**
   - 의존성을 설치하고 `pnpm check`와 문서 빌드를 실행합니다.
   - 모든 진입점을 ESM과 CommonJS로 import해 봅니다.
   - 태그가 `package.json`과 일치하는지, 기존 태그가 있다면 `HEAD`를 가리키는지, `HEAD`가 `origin/main`의 조상인지 확인합니다.
   - `npm pack`으로 tarball을 생성해 아티팩트로 업로드합니다.
2. **`publish` job (`contents: write`, `id-token: write`, `environment: npm`):**
   - 업로드된 tarball을 받아 `--provenance --access public`(버전에 `-`가 있으면 `--tag next` 추가)으로 배포하며, 해당 버전이 이미 npm에 있으면 건너뜁니다.
   - 태그(없는 경우)와 GitHub Release(프리릴리스는 `--prerelease` 추가)를 생성합니다.

이미 릴리스한 버전에 워크플로를 다시 실행해도 안전합니다.

## 문제 해결

| 증상 | 확인 사항 |
| --- | --- |
| 배포 시 `E404` 또는 `ENEEDAUTH` | trusted publisher의 저장소, 워크플로 파일, environment가 정확히 일치해야 합니다. |
| 태그 불일치 에러 | 태그는 `v` + `package.json` 버전이어야 합니다. |
| provenance 에러 | job에 `id-token: write`가 있어야 하고 `repository.url`이 이 저장소를 가리켜야 합니다. |
