// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Finds and launches a Chromium-based browser (Chrome, Edge, Chromium, Brave) in headless mode. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { CdpConnection } from './cdp.js';

export class BrowserNotFoundError extends Error {
  override name = 'BrowserNotFoundError';
}

/** Well-known install locations, most common first. */
export function candidatePaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((r): r is string => Boolean(r));
    const rel = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'Chromium\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'Google\\Chrome Beta\\Application\\chrome.exe',
      'Microsoft\\Edge Beta\\Application\\msedge.exe',
    ];
    return roots.flatMap((root) => rel.map((r) => join(root, r)));
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/snap/bin/chromium',
    '/usr/bin/brave-browser',
  ];
}

export function findBrowser(explicit?: string, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string {
  const wanted = explicit || env.AUTOPSY_BROWSER || env.CHROME_PATH;
  if (wanted) {
    if (!exists(wanted)) throw new BrowserNotFoundError(`Browser not found at ${wanted}.`);
    return wanted;
  }
  const found = candidatePaths(process.platform, env).find((p) => exists(p));
  if (!found) {
    throw new BrowserNotFoundError(
      'No Chromium-based browser found (Chrome, Edge, Chromium or Brave). Install one or set AUTOPSY_BROWSER to its executable.',
    );
  }
  return found;
}

export interface LaunchOptions {
  executablePath?: string;
  /** Chrome's sandbox stays on unless explicitly disabled (only for throwaway CI containers). */
  noSandbox?: boolean;
  timeoutMs?: number;
  extraArgs?: string[];
}

export interface Browser {
  connection: CdpConnection;
  executablePath: string;
  close(): Promise<void>;
}

/** Flags in the spirit of Lighthouse/Puppeteer: a clean, quiet, deterministic browser. */
export function browserArgs(userDataDir: string, options: LaunchOptions = {}): string[] {
  return [
    '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-breakpad',
    '--disable-client-side-phishing-detection',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-sync',
    '--disable-hang-monitor',
    '--disable-popup-blocking',
    '--disable-prompt-on-repost',
    '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,msEdgeSidebarV2,EdgeCollections',
    '--metrics-recording-only',
    '--no-service-autorun',
    '--password-store=basic',
    '--use-mock-keychain',
    '--mute-audio',
    '--hide-scrollbars',
    ...(options.noSandbox ? ['--no-sandbox'] : []),
    ...(options.extraArgs ?? []),
    'about:blank',
  ];
}

export async function launchBrowser(options: LaunchOptions = {}): Promise<Browser> {
  const executablePath = findBrowser(options.executablePath);
  const userDataDir = mkdtempSync(join(tmpdir(), 'perf-autopsy-'));
  const child: ChildProcess = spawn(executablePath, browserArgs(userDataDir, options), {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    if (stderr.length < 20_000) stderr += chunk;
  });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const spawnError = new Promise<never>((_, reject) => child.once('error', (error) => reject(error)));

  const input = child.stdio[3] as Writable | null;
  const output = child.stdio[4] as Readable | null;
  if (!input || !output) {
    child.kill();
    throw new Error('Could not open the DevTools pipe to the browser.');
  }
  const connection = new CdpConnection(input, output, options.timeoutMs ?? 30_000);

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await Promise.race([connection.send('Browser.close'), delay(3000)]);
    } catch {
      // already gone
    }
    connection.dispose();
    if (child.exitCode === null) {
      await Promise.race([exited, delay(3000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    // The profile is throwaway; Windows may hold file locks for a moment after exit.
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // left in the temp folder; the OS cleans it eventually
    }
  };

  try {
    await Promise.race([
      connection.send('Browser.getVersion'),
      spawnError,
      exited.then(() => {
        throw new Error(`The browser exited during startup.${stderr ? `\n${stderr.trim().slice(0, 2000)}` : ''}`);
      }),
    ]);
  } catch (error) {
    await close();
    throw error;
  }
  return { connection, executablePath, close };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.());
}
