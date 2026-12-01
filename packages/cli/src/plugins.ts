// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Plugin loading (open core). A plugin is a module whose default export implements AutopsyPlugin.
 * Plugins are code that runs with your permissions: only load plugins you trust.
 */
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AutopsyPlugin } from '@web-performance-autopsy/core';

export class PluginError extends Error {
  override name = 'PluginError';
}

export function pluginSpecifiers(cli: string[], env: NodeJS.ProcessEnv): string[] {
  const fromEnv = (env.AUTOPSY_PLUGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set([...fromEnv, ...cli])];
}

function toImportable(specifier: string, cwd: string): string {
  const looksLikePath = specifier.startsWith('.') || isAbsolute(specifier) || /\.(m?js|cjs)$/.test(specifier);
  return looksLikePath ? pathToFileURL(resolve(cwd, specifier)).href : specifier;
}

export function validatePlugin(candidate: unknown, specifier: string): AutopsyPlugin {
  const p = (candidate as { default?: unknown })?.default ?? candidate;
  if (!p || typeof p !== 'object') throw new PluginError(`Plugin ${specifier} has no default export.`);
  const plugin = p as AutopsyPlugin;
  if (typeof plugin.name !== 'string' || !plugin.name) throw new PluginError(`Plugin ${specifier} needs a "name".`);
  if (typeof plugin.version !== 'string') throw new PluginError(`Plugin ${plugin.name} needs a "version".`);
  if (plugin.analyzers !== undefined) {
    if (!Array.isArray(plugin.analyzers)) throw new PluginError(`Plugin ${plugin.name}: "analyzers" must be an array.`);
    for (const a of plugin.analyzers) {
      if (!a || typeof a.id !== 'string' || typeof a.analyze !== 'function') throw new PluginError(`Plugin ${plugin.name}: every analyzer needs an "id" and an "analyze" function.`);
    }
  }
  if (plugin.transformReport !== undefined && typeof plugin.transformReport !== 'function') {
    throw new PluginError(`Plugin ${plugin.name}: "transformReport" must be a function.`);
  }
  if (plugin.tier !== undefined && plugin.tier !== 'community' && plugin.tier !== 'premium') {
    throw new PluginError(`Plugin ${plugin.name}: "tier" must be "community" or "premium".`);
  }
  return plugin;
}

export async function loadPlugins(specifiers: string[], cwd: string): Promise<AutopsyPlugin[]> {
  const plugins: AutopsyPlugin[] = [];
  for (const specifier of specifiers) {
    let mod: unknown;
    try {
      mod = await import(toImportable(specifier, cwd));
    } catch (error) {
      throw new PluginError(`Could not load plugin ${specifier}: ${error instanceof Error ? error.message : String(error)}`);
    }
    plugins.push(validatePlugin(mod, specifier));
  }
  return plugins;
}
