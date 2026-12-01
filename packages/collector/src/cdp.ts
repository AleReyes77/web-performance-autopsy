// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Minimal Chrome DevTools Protocol client over `--remote-debugging-pipe`: JSON messages separated by a
 * NUL byte, written to the browser's fd 3 and read from its fd 4. No TCP port is ever opened, so no
 * other process on the machine can attach to the browser.
 */
import type { Readable, Writable } from 'node:stream';

type Handler = (params: Record<string, unknown>, sessionId?: string) => void;

interface Pending {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  method: string;
  timer: NodeJS.Timeout;
}

export class CdpError extends Error {
  override name = 'CdpError';
}

export class CdpConnection {
  #nextId = 1;
  #pending = new Map<number, Pending>();
  #handlers = new Map<string, Set<Handler>>();
  #buffer = '';
  #closed = false;
  readonly #input: Writable;
  readonly timeoutMs: number;

  constructor(input: Writable, output: Readable, timeoutMs = 30_000) {
    this.#input = input;
    this.timeoutMs = timeoutMs;
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => this.#onData(chunk));
    output.on('close', () => this.#close(new CdpError('Browser connection closed.')));
    output.on('error', (error: Error) => this.#close(error));
    input.on('error', (error: Error) => this.#close(error));
  }

  get closed(): boolean {
    return this.#closed;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.#closed) return Promise.reject(new CdpError(`Cannot call ${method}: the browser connection is closed.`));
    const id = this.#nextId++;
    const message = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CdpError(`${method} timed out after ${this.timeoutMs} ms.`));
      }, this.timeoutMs);
      this.#pending.set(id, { resolve: resolve as Pending['resolve'], reject, method, timer });
      this.#input.write(`${message}\0`);
    });
  }

  on(event: string, handler: Handler): () => void {
    const set = this.#handlers.get(event) ?? new Set();
    set.add(handler);
    this.#handlers.set(event, set);
    return () => set.delete(handler);
  }

  dispose(): void {
    this.#close(new CdpError('Connection disposed.'));
  }

  #onData(chunk: string): void {
    this.#buffer += chunk;
    let end: number;
    while ((end = this.#buffer.indexOf('\0')) !== -1) {
      const raw = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + 1);
      if (raw) this.#dispatch(raw);
    }
  }

  #dispatch(raw: string): void {
    let message: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string }; sessionId?: string };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof message.id === 'number') {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new CdpError(`${pending.method}: ${message.error.message ?? 'protocol error'}`));
      else pending.resolve(message.result ?? {});
      return;
    }
    if (message.method) {
      for (const handler of this.#handlers.get(message.method) ?? []) {
        try {
          handler(message.params ?? {}, message.sessionId);
        } catch {
          // a failing listener must not break the protocol loop
        }
      }
    }
  }

  #close(error: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}

/** Convenience wrapper bound to one target session. */
export class CdpSession {
  readonly connection: CdpConnection;
  readonly sessionId: string;

  constructor(connection: CdpConnection, sessionId: string) {
    this.connection = connection;
    this.sessionId = sessionId;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.connection.send<T>(method, params, this.sessionId);
  }

  on(event: string, handler: (params: Record<string, unknown>) => void): () => void {
    return this.connection.on(event, (params, sessionId) => {
      if (sessionId === this.sessionId) handler(params);
    });
  }
}
