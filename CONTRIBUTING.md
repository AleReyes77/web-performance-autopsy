# Contributing to Web Performance Autopsy

Thanks for helping explain why the web is slow. Issues and pull requests are welcome in English or Spanish.

## Before you start

1. **Sign the CLA.** On your first pull request a bot asks you to sign the [Contributor License Agreement](CLA.md)
   by posting a comment. Pull requests cannot be merged without it. The CLA keeps the open core and the commercial
   license compatible; you keep the copyright of your work.
2. **Sign your commits.** `main` only accepts signed commits. The simplest way is SSH signing:

   ```bash
   git config gpg.format ssh
   git config user.signingkey ~/.ssh/id_ed25519.pub
   git config commit.gpgsign true
   ```

   Then add the same public key to GitHub as a **Signing key** (Settings → SSH and GPG keys).
3. **Never commit secrets or private reports.** Reports of your own sites can contain internal URLs; keep them out
   of the repository (`autopsy-report.*` and `reports/` are git-ignored). `npm run scan:secrets` must pass.

## Development

```bash
npm ci
npm run build          # TypeScript project references → packages/*/dist
npm test               # node:test; the live-browser test runs when Chrome or Edge is installed
npm run check          # build + type-check + tests + secret scan (run this before every push)
npm run demo:site      # the slow demo store on http://127.0.0.1:4800/
npm run fixtures:record  # re-record examples/fixtures with a real browser
```

## Guidelines

- The engine (`packages/core`) must stay **dependency-free** and must not use Node-only APIs: it also runs in
  browsers.
- **Every finding explains itself**: evidence, a mechanism for each effect, a counterfactual estimate and the
  experiments that would confirm it. If you cannot estimate an effect honestly, leave `effects` empty — the finding
  becomes an observation instead of a guess.
- Estimates must be **bounded by the phase** they claim (the engine also de-duplicates, but be conservative).
- New analyzers need tests with a synthetic snapshot that proves the cause is found and ranked.
- User-facing text exists in English and Spanish.
- Keep changes focused; describe *why* in the pull request.

## Plugins

New rules can often live in a plugin instead of the core. See [docs/OPEN-CORE.md](docs/OPEN-CORE.md) and
[examples/plugins/risky-cdns.mjs](examples/plugins/risky-cdns.mjs).
