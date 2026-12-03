# npm publish setup (`@dashlink-ai/react-native`)

One-time setup. Use a Dashlink engineering npm account (not a personal login) for org creation and tokens.

## 1. Create the `@dashlink-ai` scope

1. Sign in at [npmjs.com](https://www.npmjs.com/) with the org npm user.
2. Create an organization named **`dashlink-ai`** (npm scope `@dashlink-ai`).
3. Enable **two-factor authentication** for publish.

## 2. Automation token

1. **Access Tokens → Generate New Token → Granular Access Token** (or **Automation** for classic tokens).
2. Permissions: **read and write** for packages under `@dashlink-ai/*`.
3. Copy the token once; store only in GitHub Secrets.

## 3. GitHub secret

On [Dashlink-ai/dashlink-react-native](https://github.com/Dashlink-ai/dashlink-react-native):

- Settings → Secrets and variables → Actions → **New repository secret**
- Name: `NPM_TOKEN`
- Value: the npm token from step 2

Org-level secret `NPM_TOKEN` also works if all SDK repos share one token.

## 4. First publish

The **first** version must be published while logged into npm as an org member (token or browser), unless you pre-register **Trusted publishing** after the package exists:

```bash
npm login   # engineering npm user, not a personal GitHub-linked login
cd path/to/dashlink-react-native
git checkout 1.0.2
npm publish --access public
```

After `@dashlink-ai/react-native` exists on npm, optional **Trusted publishing** (no long-lived token):

1. npmjs.com → package **Settings → Trusted publishers → GitHub Actions**
2. Organization: `Dashlink-ai`, repository: `dashlink-react-native`, workflow: `npm-publish.yml`
3. Workflow already sets `id-token: write` and Node **24** for OIDC.

Tag pushes run [`.github/workflows/npm-publish.yml`](../.github/workflows/npm-publish.yml) with `NPM_TOKEN` **or** OIDC once trusted publishing is configured.

Verify:

```bash
npm view @dashlink-ai/react-native version
```

## Attribution

Create tokens and run workflows while authenticated as **`engineering-dashlink`** on GitHub (see [RELEASING.md](../RELEASING.md)).