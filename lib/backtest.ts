// Token Radar's model check: what radar-2 would have said about the protocols that already trade.
//
// The board ranks pre-token protocols, so the model's numbers are never checked against a market
// price inside the board itself. The snapshot also carries protocols whose tokens already trade,
// with real market caps. This script scores those live protocols with the same model, as if they
// had no token yet, and compares the model's implied value with the market's own value. A model
// that understands launches should land near the market: a median ratio close to one, a high
// share inside a factor of two, and a rank order that follows the market's order.
//
// Run it from the entry directory, after the board is built:
//   MAKEFUN_OUTPUT_DIR=out node lib/backtest.ts --input ../token-radar-01-kit/input/snapshot.json
// It reads the snapshot and, when present, out/board.json (read-only), and writes
// out/backtest.json. The run is deterministic: fixed orders, no clock, no randomness.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { MODEL, MODEL_VERSION, impliedValue, liveRows, parseSnapshot } from './model.ts';
import type { Snapshot, SnapshotProtocol } from './model.ts';

/** The value after `--name` or inside `--name=value`, else `fallback`. */
function option(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === `--${name}` && i + 1 < args.length) return args[i + 1]!;
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return fallback;
}

/** Stop with a message on stderr. */
function die(message: string): never {
  process.stderr.write(`backtest: ${message}\n`);
  process.exit(1);
}

/** Round to `places` decimals, for the report's readable numbers. */
function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** The middle value of a list, or 0 for an empty one. */
function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The arithmetic mean of a list, or 0 for an empty one. */
function meanOf(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/** Average ranks for a list (1 is smallest), ties sharing their mean rank. */
function ranksOf(values: number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value || a.index - b.index);
  const out = new Array<number>(values.length).fill(0);
  let start = 0;
  while (start < order.length) {
    let end = start;
    while (end + 1 < order.length && order[end + 1]!.value === order[start]!.value) end++;
    const shared = (start + end) / 2 + 1;
    for (let k = start; k <= end; k++) out[order[k]!.index] = shared;
    start = end + 1;
  }
  return out;
}

/** Spearman's rank correlation between two lists of the same length, or 0 when it is undefined. */
function spearmanOf(xs: number[], ys: number[]): number {
  if (xs.length === 0 || xs.length !== ys.length) return 0;
  const rx = ranksOf(xs);
  const ry = ranksOf(ys);
  const mx = meanOf(rx);
  const my = meanOf(ry);
  let cross = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = rx[i]! - mx;
    const b = ry[i]! - my;
    cross += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return 0;
  return cross / Math.sqrt(dx * dy);
}

/** One live protocol, scored as if it had no token yet. */
interface ScoredLive {
  slug: string;
  name: string;
  category: string | null;
  chains: number;
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  age_days: number | null;
  implied_usd: number;
  ratio: number;
  log_error: number;
  implied_rank: number;
  mcap_rank: number;
}

/** A slice of the live set, with its own median ratio and hit rate. */
interface Slice {
  label: string;
  count: number;
  median_ratio: number;
  within_two: number;
  within_two_share: number;
}

/** One of the model's worst misses: the market disagreed with it the most. */
interface WorstMiss {
  slug: string;
  name: string;
  ratio: number;
  log_error: number;
}

/** The validation report, as backtest.json carries it. */
interface BacktestReport {
  model: string;
  as_of: string;
  source: string;
  live_count: number;
  skipped: number;
  board_overlap: number | null;
  metrics: {
    median_ratio: number;
    mean_ratio: number;
    median_abs_log_error: number;
    mean_abs_log_error: number;
    mean_abs_pct_error: number;
    within_two: number;
    within_two_share: number;
    within_one_half: number;
    within_one_half_share: number;
    within_one_quarter: number;
    within_one_quarter_share: number;
    overestimated: number;
    underestimated: number;
    spearman: number;
  };
  tvl_slices: Slice[];
  growth_slices: Slice[];
  worst_misses: WorstMiss[];
  rows: ScoredLive[];
}

/** The TVL band a protocol falls in. */
function tvlBand(tvlUsd: number): string {
  if (tvlUsd < 100_000_000) return 'under $100M';
  if (tvlUsd < 1_000_000_000) return '$100M-$1B';
  return 'over $1B';
}

/** The growth sign a protocol carries. */
function growthSign(change7d: number | null): string {
  if (change7d === null) return 'growth unknown';
  return change7d >= 0 ? 'growing (7d >= 0)' : 'shrinking (7d < 0)';
}

/** A slice summary for the rows whose label matches `label`. */
function sliceFor(rows: ScoredLive[], label: string, pick: (row: ScoredLive) => string): Slice {
  const members = rows.filter((r) => pick(r) === label);
  const ratios = members.map((r) => r.ratio);
  const within = members.filter((r) => r.ratio >= 0.5 && r.ratio <= 2).length;
  return {
    label,
    count: members.length,
    median_ratio: roundTo(medianOf(ratios), 4),
    within_two: within,
    within_two_share: members.length === 0 ? 0 : roundTo(within / members.length, 4),
  };
}

const inputArg = option('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : joinPath(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) die(`no snapshot at ${inputFile}: pass --input <snapshot.json|directory>`);
const outDir = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot: Snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
const live = liveRows(snapshot);

const scored: ScoredLive[] = [];
let skipped = 0;
for (const row of live) {
  const protocol: SnapshotProtocol | undefined = bySlug.get(row.slug);
  if (protocol === undefined || (row.mcap_usd ?? 0) <= 0 || row.tvl_usd <= 0) {
    skipped++;
    continue;
  }
  const { implied, age } = impliedValue(protocol, snapshot.as_of, MODEL);
  const mcap = row.mcap_usd!;
  const ratio = implied / mcap;
  scored.push({
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains.length,
    tvl_usd: row.tvl_usd,
    mcap_usd: mcap,
    change_7d: row.change_7d,
    age_days: age,
    implied_usd: implied,
    ratio,
    log_error: Math.log(ratio),
    implied_rank: 0,
    mcap_rank: 0,
  });
}
if (scored.length === 0) die('no live protocol with a market cap to score');

const byImplied = [...scored].sort((a, b) => b.implied_usd - a.implied_usd || (a.slug < b.slug ? -1 : 1));
byImplied.forEach((row, i) => {
  row.implied_rank = i + 1;
});
const byMcap = [...scored].sort((a, b) => b.mcap_usd - a.mcap_usd || (a.slug < b.slug ? -1 : 1));
byMcap.forEach((row, i) => {
  row.mcap_rank = i + 1;
});
scored.sort((a, b) => a.mcap_rank - b.mcap_rank);

const ratios = scored.map((r) => r.ratio);
const absLog = scored.map((r) => Math.abs(r.log_error));
const absPct = scored.map((r) => Math.abs(r.ratio - 1));
const withinTwo = scored.filter((r) => r.ratio >= 0.5 && r.ratio <= 2).length;
const withinHalf = scored.filter((r) => r.ratio >= 2 / 3 && r.ratio <= 1.5).length;
const withinQuarter = scored.filter((r) => r.ratio >= 0.8 && r.ratio <= 1.25).length;
const over = scored.filter((r) => r.ratio > 1).length;
const under = scored.filter((r) => r.ratio < 1).length;
const spearman = spearmanOf(
  scored.map((r) => r.implied_usd),
  scored.map((r) => r.mcap_usd),
);

const tvlLabels = ['under $100M', '$100M-$1B', 'over $1B'];
const tvlSlices = tvlLabels.map((label) => sliceFor(scored, label, (r) => tvlBand(r.tvl_usd)));
const growthLabels = ['growing (7d >= 0)', 'shrinking (7d < 0)', 'growth unknown'];
const growthSlices = growthLabels.map((label) => sliceFor(scored, label, (r) => growthSign(r.change_7d)));

const worstMisses: WorstMiss[] = [...scored]
  .sort((a, b) => Math.abs(b.log_error) - Math.abs(a.log_error) || (a.slug < b.slug ? -1 : 1))
  .slice(0, 3)
  .map((r) => ({ slug: r.slug, name: r.name, ratio: roundTo(r.ratio, 4), log_error: roundTo(r.log_error, 4) }));

let boardOverlap: number | null = null;
const boardPath = joinPath(outDir, 'board.json');
if (existsSync(boardPath)) {
  const boardDoc = JSON.parse(readFileSync(boardPath, 'utf8')) as { rows?: Array<{ slug?: unknown }> };
  const boardSlugs = new Set((boardDoc.rows ?? []).map((r) => (typeof r.slug === 'string' ? r.slug : '')));
  boardOverlap = scored.filter((r) => boardSlugs.has(r.slug)).length;
}

const report: BacktestReport = {
  model: MODEL_VERSION,
  as_of: snapshot.as_of,
  source: snapshot.source,
  live_count: scored.length,
  skipped,
  board_overlap: boardOverlap,
  metrics: {
    median_ratio: roundTo(medianOf(ratios), 4),
    mean_ratio: roundTo(meanOf(ratios), 4),
    median_abs_log_error: roundTo(medianOf(absLog), 4),
    mean_abs_log_error: roundTo(meanOf(absLog), 4),
    mean_abs_pct_error: roundTo(meanOf(absPct), 4),
    within_two: withinTwo,
    within_two_share: roundTo(withinTwo / scored.length, 4),
    within_one_half: withinHalf,
    within_one_half_share: roundTo(withinHalf / scored.length, 4),
    within_one_quarter: withinQuarter,
    within_one_quarter_share: roundTo(withinQuarter / scored.length, 4),
    overestimated: over,
    underestimated: under,
    spearman: roundTo(spearman, 4),
  },
  tvl_slices: tvlSlices,
  growth_slices: growthSlices,
  worst_misses: worstMisses,
  rows: scored.map((r) => ({
    ...r,
    ratio: roundTo(r.ratio, 4),
    log_error: roundTo(r.log_error, 4),
  })),
};

mkdirSync(outDir, { recursive: true });
const outPath = joinPath(outDir, 'backtest.json');
writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

process.stdout.write(
  `backtest: ${MODEL_VERSION} against ${scored.length} live protocols (${skipped} skipped), as of ${snapshot.as_of}\n` +
    `backtest: median ratio ${report.metrics.median_ratio}, mean abs log error ${report.metrics.mean_abs_log_error}, within 2x ${withinTwo}/${scored.length}, spearman ${report.metrics.spearman}\n` +
    `backtest: live rows in the board: ${boardOverlap === null ? 'board.json not present' : boardOverlap}\n` +
    `backtest: wrote ${outPath}\n`,
);
