// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Test conditions. Network values follow Lighthouse's presets with its DevTools adjustment factors
 * (request latency = RTT × 3.75, throughput × 0.9), because DevTools throttling applies per request.
 */
import type { NetworkConditions } from '@web-performance-autopsy/core';

export type DevicePreset = 'mobile' | 'desktop';
export type NetworkPreset = 'slow4g' | 'fast4g' | 'cable' | 'none';

export interface DeviceSettings {
  device: DevicePreset;
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  cpuSlowdown: number;
  network: NetworkPreset;
}

export const DEVICES: Record<DevicePreset, DeviceSettings> = {
  // Lighthouse's default mobile: a mid-range Android phone on a slow 4G connection.
  mobile: { device: 'mobile', width: 412, height: 823, deviceScaleFactor: 1.75, mobile: true, cpuSlowdown: 4, network: 'slow4g' },
  desktop: { device: 'desktop', width: 1350, height: 940, deviceScaleFactor: 1, mobile: false, cpuSlowdown: 1, network: 'cable' },
};

const RTT_FACTOR = 3.75;
const THROUGHPUT_FACTOR = 0.9;

function preset(name: string, rttMs: number, downKbps: number, upKbps: number): NetworkConditions {
  return { name, latencyMs: rttMs * RTT_FACTOR, downloadKbps: downKbps * THROUGHPUT_FACTOR, uploadKbps: upKbps * THROUGHPUT_FACTOR };
}

export const NETWORKS: Record<Exclude<NetworkPreset, 'none'>, NetworkConditions> = {
  slow4g: preset('Slow 4G', 150, 1638.4, 750),
  fast4g: preset('Fast 4G', 60, 9000, 3000),
  cable: preset('Cable', 40, 10240, 10240),
};

export function isDevicePreset(value: string): value is DevicePreset {
  return value === 'mobile' || value === 'desktop';
}

export function isNetworkPreset(value: string): value is NetworkPreset {
  return value === 'slow4g' || value === 'fast4g' || value === 'cable' || value === 'none';
}
