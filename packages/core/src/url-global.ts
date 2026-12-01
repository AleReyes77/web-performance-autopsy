// SPDX-License-Identifier: AGPL-3.0-or-later
// The core targets plain ES2023 so it runs in Node.js and in browsers without either set of type
// definitions. URL is the only host API it uses; this is the subset it relies on (WHATWG URL Standard).
export {};

declare global {
  class URL {
    constructor(url: string, base?: string | URL);
    readonly href: string;
    readonly origin: string;
    readonly protocol: string;
    readonly host: string;
    readonly hostname: string;
    readonly pathname: string;
    readonly search: string;
  }
}
