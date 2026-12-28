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

2. **GitHub environment.** Create an environment named `npm` under *Settings → Environments*. Add required reviewers if releases should be approved.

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
   git tag v0.1.0
   git push origin v0.1.0
   ```

   Alternatively, run the **Release** workflow from `main` with `workflow_dispatch`. It creates the tag for you.

## What the workflow does

1. Installs, runs `pnpm check` and builds the docs.
2. Imports every entry point as ESM and CommonJS.
3. Checks that the tag matches `package.json`.
4. Publishes with provenance, or skips if that version is already on npm.
5. Creates the tag (if missing) and the GitHub Release.

Re-running the workflow for a released version is safe.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `E404` or `ENEEDAUTH` on publish | The trusted publisher's repository, workflow file and environment must match exactly. |
| Tag mismatch error | The tag must be `v` followed by the `package.json` version. |
| Provenance error | The job needs `id-token: write`, and `repository.url` must point to this repository. |
