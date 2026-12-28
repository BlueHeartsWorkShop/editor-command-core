**English** | [한국어](./releasing.ko.md)

# Releasing

Releases are published by `.github/workflows/release.yml` using npm [Trusted Publishing](https://docs.npmjs.com/trusted-publishers) (OIDC). No npm token is stored in the repository or its secrets.

## One-time setup

1. **First publish.** npm can only attach a trusted publisher to a package that already exists. For the very first version, a maintainer publishes manually from a clean checkout, signing in interactively with 2FA:

   ```sh
   pnpm install --frozen-lockfile
   pnpm check
   npm publish --access public
   ```

2. **GitHub environment & tag protection.** Create an environment named `npm` under *Settings → Environments*. Require **required reviewers**, restrict **Deployment branches and tags** to `main` and `v*`, and add a **tag ruleset** protecting `v*` tags (tag-name restrictions alone do not stop a write-access user from tagging an unmerged commit).

3. **Trusted publisher.** With a current npm CLI:

   ```sh
   npm trust github editor-command-core --file release.yml --repo BlueHeartsWorkShop/editor-command-core --env npm --allow-publish -y
   ```

4. **GitHub Pages.** Set *Settings → Pages → Source* to **GitHub Actions**.

## Release checklist

1. Update `version` in `package.json`.
2. Move `[Unreleased]` entries to the new version in `CHANGELOG.md` and `CHANGELOG.ko.md`.
3. Verify locally:

   ```sh
   pnpm check
   pnpm docs:build
   ```

4. Merge to `main`.
5. Push a matching tag:

   ```sh
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```

   Alternatively, run the **Release** workflow from `main` with `workflow_dispatch`. It creates the tag for you.

## What the workflow does

The workflow is split into two jobs so untrusted build/test dependencies never execute with `id-token: write`:

1. **`build` job (`contents: read`):**
   - Installs dependencies, runs `pnpm check` and builds the docs.
   - Imports every entry point as ESM and CommonJS.
   - Verifies that the tag matches `package.json`, that any existing tag points to `HEAD`, and that `HEAD` is an ancestor of `origin/main`.
   - Packs the package tarball (`npm pack`) and uploads it as a build artifact.
2. **`publish` job (`contents: write`, `id-token: write`, `environment: npm`):**
   - Downloads the packed tarball and publishes it with `--provenance --access public` (adding `--tag next` for prerelease versions containing `-`), or skips if that version is already on npm.
   - Creates the tag (if missing) and the GitHub Release (adding `--prerelease` for prerelease versions).

Re-running the workflow for a released version is safe.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `E404` or `ENEEDAUTH` on publish | The trusted publisher's repository, workflow file and environment must match exactly. |
| Tag mismatch error | The tag must be `v` followed by the `package.json` version. |
| Provenance error | The job needs `id-token: write`, and `repository.url` must point to this repository. |
