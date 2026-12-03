# Releasing @dashlink-ai/react-native

Checklist for maintainers. Use the **engineering-dashlink** Git identity on release commits.

### GitHub account (public attribution)

Tags, pushes, and **Actions → Run workflow** are attributed to the **GitHub user** that performed the push or dispatch—not the commit author name. On public org repos, use only **`engineering-dashlink`**:

```bash
gh auth switch -h github.com -u engineering-dashlink
gh auth setup-git -h github.com
```

Then push tags and any manual workflow dispatch from that session. Personal accounts should not push to `Dashlink-ai/*` or trigger org workflows.

## Before every release

1. Bump `version` in [`package.json`](package.json), `sdkVersion` in [`src/index.ts`](src/index.ts), and [`ios/dashlink-react-native.podspec`](ios/dashlink-react-native.podspec).
2. Update native install pins in README and [`docs/getting-started.md`](docs/getting-started.md).
3. Add a section to [`CHANGELOG.md`](CHANGELOG.md).
4. Ensure **CI** passes on `main` (typecheck, `npm pack`, iOS pod lint).

## npm one-time setup

See [`docs/npm-publish-setup.md`](docs/npm-publish-setup.md) for `@dashlink` org and `NPM_TOKEN`.

## Git tag (npm + GitHub)

```bash
git checkout main
git pull
git tag -a 1.0.x -m "Release 1.0.x"
git push origin 1.0.x
```

Tag push runs **npm publish** when `NPM_TOKEN` is configured.

## Repository visibility

Ship from a **public** repo when the version is consumer-ready (first **1.0.2** release):

```bash
gh repo edit Dashlink-ai/dashlink-react-native --visibility public
```

Run that as **engineering-dashlink**.

## After publish

- Confirm `npm view @dashlink-ai/react-native version`.
- Mintlify [React Native guide](https://docs.dashlink.ai/guides/app-dynamic-links/react-native) install pin matches README.
- Scan GitHub Actions; delete any workflow runs whose actor is not **engineering-dashlink**.