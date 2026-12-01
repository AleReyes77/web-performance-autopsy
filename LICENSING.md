# Licensing

Web Performance Autopsy follows an **open core** model.

| Part | Where | License |
| --- | --- | --- |
| Engine, collector, CLI, renderers, examples (this repository) | Public | [AGPL-3.0-or-later](LICENSE) |
| Premium plugins (real-user data correlation, source-map bundle composition, multi-page crawls, regression history, hosted service) | Private repository | Commercial, all rights reserved |
| Name and logo "Web Performance Autopsy" | — | Not licensed, see [TRADEMARKS.md](TRADEMARKS.md) |

## What the AGPL means for you

- **Evaluate, learn, use internally, run it in your CI:** allowed, free of charge.
- **Modify it:** allowed. If you distribute your modified version, or **let people use it over a network**
  (for example as a hosted performance-audit service), you must publish the full source code of your version under
  the AGPL.
- **Sell it as a closed product or a competing SaaS without publishing your changes:** not allowed under the AGPL.
  You need a commercial license.

## Commercial license

A commercial license removes the AGPL obligations (closed-source embedding, private SaaS, OEM) and gives access to
the premium plugins. To ask for one, open a
[licensing request](https://github.com/AleReyes77/web-performance-autopsy/issues/new?template=licensing.yml).
Do not put personal or company data in the public issue; the conversation continues privately.

Dual licensing is possible because every contributor signs the [Contributor License Agreement](CLA.md).

## Third-party code

Web Performance Autopsy has **zero runtime dependencies**. Development tools (TypeScript, Node.js type definitions)
are used only to build and are not distributed with the program. The browser it drives (Chrome, Edge, Chromium) is
installed and licensed separately by the user.
