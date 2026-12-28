# Contributing

Thanks for helping improve `editor-command-core`.

## Setup

You need Node.js 20, 22 or 24 (`>=20`) and pnpm 12.

```sh
git clone https://github.com/BlueHeartsWorkShop/editor-command-core.git
cd editor-command-core
pnpm install
```

## Commands

| Command | What it does |
| --- | --- |
| `pnpm check` | Type-check (library and demo), test, build the library and the demo |
| `pnpm test:watch` | Run tests in watch mode |
| `pnpm docs:dev` | Start the documentation site locally |
| `pnpm docs:build` | Build the documentation site |
| `pnpm docs:preview` | Preview the built documentation site |
| `pnpm demo:dev` | Start the interactive demo |
| `pnpm demo:build` | Build the interactive demo |

## Layout

```text
src/            core library
src/adapters/   React, Vue and Svelte entry points
tests/          Vitest tests
demo/           interactive demo (React)
docs/           VitePress site (page.md and page.ko.md)
.github/        CI, docs and release workflows
```

## Guidelines

- **Zero runtime dependencies.** UI frameworks stay optional peer dependencies.
- **Bilingual docs.** Change English and Korean files together (`README`, `CHANGELOG`, `docs/`).
- **Neutral examples.** Use generic editor concepts such as shapes, documents and tools. Do not include proprietary names, data or code from other organizations.
- **Tests.** Add or update tests for behavior changes.
- **Commits.** Follow [Conventional Commits](https://www.conventionalcommits.org/), for example `fix: release held tool on blur`.

## Pull request checklist

- [ ] `pnpm check` passes
- [ ] `pnpm docs:build` passes
- [ ] English and Korean documentation are updated
- [ ] `CHANGELOG.md` and `CHANGELOG.ko.md` have an `[Unreleased]` entry
- [ ] No new runtime dependency
- [ ] Commit messages follow Conventional Commits

Report security issues privately, as described in [SECURITY.md](./SECURITY.md). Release steps are in [docs/releasing.md](./docs/releasing.md).
