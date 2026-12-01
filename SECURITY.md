# Security policy

## Reporting a vulnerability

**Do not open a public issue for security problems.** Use GitHub's private reporting:
[Report a vulnerability](https://github.com/AleReyes77/web-performance-autopsy/security/advisories/new).

Include the affected version, steps to reproduce and the expected impact. You will get a first answer within
5 working days. Fixes are released as soon as possible and credited to the reporter unless you prefer otherwise.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | ✅ |

## Threat model

Web Performance Autopsy reads evidence that comes from **arbitrary web pages**: URLs, element selectors, headers and
timings are attacker-controlled data. The project is built so that analyzing a hostile page cannot harm the person
running the analysis or the people who read the report.

| Risk | Protection |
| --- | --- |
| A page injects markup or script into the HTML report | Every string is HTML-escaped; the report contains no `<script>` at all and declares `Content-Security-Policy: default-src 'none'`. A test injects `<script>` and `onerror=` payloads on every build. |
| A page injects escape sequences into the terminal | Control characters (C0/C1, including ESC) are stripped from every input string before analysis. |
| A crafted HAR/Lighthouse/snapshot file exhausts memory or crashes the engine | Inputs are validated and bounded (file size, number of requests, tasks, shifts, string lengths); unknown fields are dropped; numbers must be finite. |
| Another local process takes over the browser | The browser is driven through `--remote-debugging-pipe`: no debugging TCP port is ever opened. |
| The analyzed page reads the user's data | Each run uses a **fresh, temporary browser profile** (no cookies, logins or history), deleted afterwards. Downloads are denied and JavaScript dialogs dismissed. |
| The probe is tampered with by the page | The in-page probe runs in an **isolated world**; the page cannot see or modify it. It only reads. |
| Non-web URLs (`file://`, `chrome://`, `javascript:`) or URLs with credentials | Rejected before a browser starts. |
| Browser sandbox disabled | The Chromium sandbox stays on. `--no-sandbox` is only used when explicitly requested (`AUTOPSY_NO_SANDBOX=1`) for throwaway CI containers. |
| Plugins | Plugins are code and run with your permissions. Only load plugins you trust; a plugin that throws never breaks an analysis. |

## How the repository protects itself

- **No secrets in the repository.** `npm run scan:secrets` runs locally and in CI; TruffleHog scans every push and
  the full history; GitHub secret scanning with push protection is enabled.
- **Dependencies:** zero runtime dependencies; Dependabot keeps development tools and GitHub Actions up to date.
- **Static analysis:** CodeQL (`security-extended`) runs on every push, every pull request and weekly.
- **Pinned actions:** every GitHub Action is pinned to a full commit SHA; workflows use least-privilege permissions.
- **Signed commits:** commits on `main` are cryptographically signed and show as Verified; force-pushes and branch
  deletion are blocked.
