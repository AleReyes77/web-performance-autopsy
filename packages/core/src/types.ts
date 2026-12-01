// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Data model of Web Performance Autopsy.
 *
 * Every input (live browser run, HAR file, Lighthouse/PageSpeed report) is normalized into a
 * `PageSnapshot`: the evidence. Analyzers read the snapshot and produce `Finding`s. The causal engine
 * links findings to the phases of each metric and ranks them into an `AutopsyReport`.
 *
 * All times are milliseconds relative to the navigation start of the page (time origin = 0).
 * All sizes are bytes.
 */

export type Lang = 'en' | 'es';

/** Where the evidence came from. Determines what can be explained. */
export type EvidenceSource = 'browser' | 'har' | 'lighthouse';

export type ResourceType =
  | 'document'
  | 'script'
  | 'stylesheet'
  | 'image'
  | 'font'
  | 'fetch'
  | 'xhr'
  | 'media'
  | 'other';

export type InitiatorType = 'parser' | 'script' | 'preload' | 'stylesheet' | 'redirect' | 'other';

/** Chromium request priorities, normalized. */
export type Priority = 'VeryHigh' | 'High' | 'Medium' | 'Low' | 'VeryLow';

/** Whether a resource blocked the first render. `probable` comes from heuristics (HAR). */
export type RenderBlocking = 'yes' | 'probable' | 'no';

export interface NetworkConditions {
  name: string;
  latencyMs: number;
  downloadKbps: number;
  uploadKbps: number;
}

export interface Environment {
  userAgent?: string;
  browser?: string;
  device?: 'mobile' | 'desktop';
  viewport?: { width: number; height: number; deviceScaleFactor: number };
  network?: NetworkConditions;
  cpuSlowdown?: number;
  /** Free text about how the evidence was produced (tool, throttling method…). */
  notes?: string[];
}

export interface ResourceTiming {
  /** Time spent waiting in the browser queue before the request was sent (stalled/blocked). */
  queueing?: number;
  dns?: number;
  connect?: number;
  tls?: number;
  /** Server think time: request sent → first byte. */
  wait?: number;
  /** First byte → last byte. */
  download?: number;
}

export interface Resource {
  /** Stable id inside the snapshot (`r1`, `r2`… or the collector's request id). */
  id: string;
  url: string;
  method?: string;
  type: ResourceType;
  mimeType?: string;
  status?: number;
  protocol?: string;
  /** Priority the browser assigned when the request was created. */
  priority?: Priority;
  initiator?: { type: InitiatorType; url?: string; resourceId?: string };
  /** Request created (ms from navigation start). */
  startTime: number;
  /** First byte of the response. */
  responseStart?: number;
  /** Last byte received. */
  endTime: number;
  timing?: ResourceTiming;
  /** Bytes on the wire (headers + compressed body). */
  transferSize?: number;
  /** Decoded body size. */
  resourceSize?: number;
  contentEncoding?: string;
  cacheControl?: string;
  fromCache?: boolean;
  renderBlocking?: RenderBlocking;
  /** Unused bytes measured by code coverage (scripts and stylesheets). */
  unusedBytes?: number;
  /** Set by the engine: resource belongs to another site than the page. */
  thirdParty?: boolean;
  failed?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutShiftSource {
  selector?: string;
  tag?: string;
  previousRect?: Rect;
  currentRect?: Rect;
}

export interface LayoutShift {
  /** When the shift happened. Unknown for some imports. */
  time?: number;
  value: number;
  hadRecentInput?: boolean;
  sources: LayoutShiftSource[];
  /** Cause already diagnosed by another tool (e.g. Lighthouse "Unsized image element"). */
  causeHints?: string[];
}

export interface ScriptAttribution {
  url: string;
  /** Milliseconds of the task attributed to this script. */
  duration: number;
  invoker?: string;
}

export interface LongTask {
  start: number;
  duration: number;
  attribution: ScriptAttribution[];
}

export interface ImageInfo {
  url: string;
  selector?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  /** CSS pixels on screen. */
  displayWidth?: number;
  displayHeight?: number;
  loading?: 'lazy' | 'eager';
  fetchPriority?: 'high' | 'low' | 'auto';
  /** `width`/`height` attributes or CSS aspect-ratio reserve the space before load. */
  hasDimensions?: boolean;
  inViewport?: boolean;
  /** Bytes another tool estimated as wasted (resize/format/compression), when known. */
  wastedBytesHint?: number;
}

export interface LcpElement {
  kind: 'image' | 'text' | 'video' | 'background-image' | 'unknown';
  tag?: string;
  selector?: string;
  url?: string;
  size?: number;
  /** Resource that delivered the element (images), when matched. */
  resourceId?: string;
}

export type MetricId = 'lcp' | 'fcp' | 'cls' | 'tbt' | 'inp' | 'ttfb' | 'load';

export interface Metrics {
  ttfb?: number;
  fcp?: number;
  lcp?: number;
  cls?: number;
  tbt?: number;
  /** Only from field data or when an interaction was measured. */
  inp?: number;
  domContentLoaded?: number;
  load?: number;
}

export interface FieldMetric {
  id: MetricId;
  /** 75th percentile of real users. */
  p75: number;
  category?: string;
}

export interface PageSnapshot {
  schemaVersion: 1;
  url: string;
  finalUrl?: string;
  collectedAt?: string;
  source: EvidenceSource;
  environment?: Environment;
  metrics: Metrics;
  /** Spread across runs when the page was measured several times. */
  metricSamples?: Partial<Record<MetricId, number[]>>;
  runs?: number;
  /** Real-user data (CrUX) when the input carried it. */
  fieldMetrics?: FieldMetric[];
  lcpElement?: LcpElement;
  resources: Resource[];
  longTasks?: LongTask[];
  layoutShifts?: LayoutShift[];
  images?: ImageInfo[];
  dom?: { nodes?: number; depth?: number };
  /** True when the input contained main-thread data (long tasks / script attribution). */
  hasMainThreadData?: boolean;
  warnings?: string[];
}

// ─── Findings and causality ────────────────────────────────────────────────────────────────────

export type Category =
  | 'server'
  | 'network'
  | 'images'
  | 'javascript'
  | 'rendering'
  | 'layout'
  | 'third-party'
  | 'api'
  | 'fonts';

/** A phase of a metric. Causes attach to phases; phases add up to the metric. */
export type PhaseId =
  | 'lcp.ttfb'
  | 'lcp.loadDelay'
  | 'lcp.loadDuration'
  | 'lcp.renderDelay'
  | 'fcp.ttfb'
  | 'fcp.renderBlocking'
  | 'tbt.mainThread'
  | 'cls.shifts'
  | 'load.network';

export interface Evidence {
  label: string;
  value: string;
  /** Resource the evidence points at, when any. */
  resourceId?: string;
}

/** What a finding does to a metric, and how much a fix should save (the counterfactual). */
export interface Effect {
  metric: MetricId;
  phase: PhaseId;
  /** Estimated saving if the cause is removed: ms, or layout-shift score for CLS. */
  estimate: number;
  /** One sentence: the mechanism that links the cause to the phase. */
  mechanism: string;
}

export interface Finding {
  /** Unique id: `<ruleId>` or `<ruleId>:<key>`. */
  id: string;
  ruleId: string;
  category: Category;
  title: string;
  /** Plain-language causal explanation. */
  explanation: string;
  evidence: Evidence[];
  effects: Effect[];
  /** 0–1: how sure the engine is that this cause is real and the estimate is right. */
  confidence: number;
  /** Experiments that would confirm the cause and measure the fix. */
  investigation: string[];
  resources?: string[];
  /** Ids of findings this one feeds (cause → cause edges, e.g. slow API → late LCP discovery). */
  leadsTo?: string[];
  /** Plugin that produced the finding, if not built-in. */
  plugin?: string;
}

export interface RankedFinding extends Finding {
  rank: number;
  /** Comparable impact score (see docs/CAUSAL-MODEL.md). */
  score: number;
  /** Estimated savings per metric after de-duplication inside each phase. */
  savings: Partial<Record<MetricId, number>>;
}

export type Rating = 'good' | 'needs-improvement' | 'poor';

export interface MetricValue {
  id: MetricId;
  value: number;
  rating?: Rating;
  /** Spread across runs (max - min) when known. */
  spread?: number;
}

export interface PhaseAttribution {
  findingId: string;
  title: string;
  ms: number;
  confidence: number;
}

export interface Phase {
  id: PhaseId;
  label: string;
  start: number;
  end: number;
  duration: number;
  attributions: PhaseAttribution[];
  /** Part of the phase no evidence explains. */
  unexplained: number;
}

export interface MetricBreakdown {
  metric: MetricId;
  value: number;
  phases: Phase[];
  /** Fraction (0–1) of the excess over the "good" threshold explained by findings. */
  explainedFraction: number;
}

export interface CausalNode {
  id: string;
  kind: 'metric' | 'phase' | 'cause';
  label: string;
  value?: number;
  rating?: Rating;
}

export interface CausalEdge {
  from: string;
  to: string;
  /** ms (or CLS score) carried by the edge. */
  weight: number;
  confidence: number;
  mechanism: string;
}

export interface CausalGraph {
  nodes: CausalNode[];
  edges: CausalEdge[];
}

export interface WaterfallRow {
  id: string;
  url: string;
  label: string;
  type: ResourceType;
  start: number;
  responseStart?: number;
  end: number;
  transferSize?: number;
  thirdParty?: boolean;
  renderBlocking?: RenderBlocking;
  isLcp?: boolean;
  /** Finding ids that point at this request. */
  findings?: string[];
}

export interface ThirdPartySummary {
  site: string;
  entity?: string;
  requests: number;
  transferSize: number;
  mainThreadMs: number;
  renderBlocking: number;
}

export interface ReportContext {
  requests: number;
  transferSize: number;
  byType: Partial<Record<ResourceType, { requests: number; transferSize: number }>>;
  javascript: { scripts: number; transferSize: number; unusedBytes?: number; mainThreadMs?: number };
  thirdParty: ThirdPartySummary[];
  waterfall: WaterfallRow[];
  layoutShifts: { time?: number; value: number; selectors: string[] }[];
}

export interface AutopsyReport {
  schemaVersion: 1;
  tool: { name: 'web-performance-autopsy'; version: string };
  generatedAt: string;
  lang: Lang;
  page: {
    url: string;
    finalUrl?: string;
    source: EvidenceSource;
    collectedAt?: string;
    environment?: Environment;
    runs?: number;
  };
  metrics: MetricValue[];
  fieldMetrics?: FieldMetric[];
  /** The metric the headline talks about (worst relative to its threshold). */
  primaryMetric?: MetricId;
  headline: string;
  bottleneck?: RankedFinding;
  secondary: RankedFinding[];
  others: RankedFinding[];
  /** Findings with no measurable effect on this load (e.g. cache policy for repeat visits). */
  observations: Finding[];
  breakdowns: MetricBreakdown[];
  causalGraph: CausalGraph;
  context: ReportContext;
  warnings: string[];
  plugins: { name: string; version: string; tier: PluginTier }[];
}

// ─── Plugins (open core) ───────────────────────────────────────────────────────────────────────

export type PluginTier = 'community' | 'premium';

export interface AnalyzerContext {
  snapshot: PageSnapshot;
  derived: import('./derive.js').Derived;
  lang: Lang;
  options: AnalyzeOptions;
}

export interface Analyzer {
  id: string;
  analyze(ctx: AnalyzerContext): Finding[];
}

export interface AutopsyPlugin {
  name: string;
  version: string;
  tier?: PluginTier;
  analyzers?: Analyzer[];
  /** Last chance to enrich or reshape the report. */
  transformReport?(report: AutopsyReport, ctx: AnalyzerContext): AutopsyReport;
}

export interface AnalyzeOptions {
  lang?: Lang;
  plugins?: AutopsyPlugin[];
  /** How many findings are shown as secondary bottlenecks (default 3). */
  secondaryCount?: number;
  /** Rule ids to skip. */
  disabledRules?: string[];
  /** Fixed clock for reproducible reports (tests). */
  now?: Date;
}
