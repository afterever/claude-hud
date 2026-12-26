import type { FirstLineSegment, PathLevels } from '../config.ts';
import { DEFAULT_CONFIG } from '../config.ts';
import { formatAuthSegment } from '../auth.ts';
import { formatEffort } from '../effort.ts';
import { formatUsd } from '../cost.ts';
import { formatModelName, getProviderLabel, resolveModelName } from '../stdin.ts';
import { t } from '../i18n/index.ts';
import { formatTokens } from '../utils/format.ts';
import { getFileHref, safeHyperlink } from '../utils/hyperlinks.ts';
import { displayLabel, sanitizeDisplayText } from '../utils/sanitize.ts';
import { truncateString } from '../utils/truncate.ts';
import type { SessionTokenUsage } from '../types.ts';
import type { Frame, Layout } from './frame.ts';
import { custom, dim, getContextColor, green, label, model as modelColor, project as projectColor, RESET, warning } from './colors.ts';
import { claudeCodeVersion, effort, sessionCostUsd, sessionDuration, sessionName } from './derive.ts';
import { vcsPart } from './vcs.ts';

/** A first-line part; `key` lets projectLineOrder move it, null keeps its slot. */
export interface Part {
  key: FirstLineSegment | null;
  text: string;
}

function effortSuffix(f: Frame): string {
  const display = f.config?.display;
  const info = display?.showEffortLevel ? effort(f) : null;
  return info ? ` ${formatEffort(info, display?.effortFormat)}` : '';
}

const MODEL_EMOJI: Record<string, string> = { opus: '👑', sonnet: '💎', haiku: '✨', fable: '🦄' };
const MODEL_FAMILY = /^(?:Claude\s+)?(Opus|Sonnet|Haiku|Fable)\b/i;

/** `[Opus 5.5 ◑ high | Bedrock]`, or with the provider first when showProvider is on; modelEmoji gives `👑 ◑` with no brackets. */
export function modelBadge(f: Frame): string {
  const display = f.config?.display;
  const formatted = sanitizeDisplayText(formatModelName(resolveModelName(f.stdin, f.transcript, display?.modelSource), display?.modelFormat, display?.modelOverride));
  const name = display?.modelEmoji ? formatted.replace(MODEL_FAMILY, (_, family: string) => MODEL_EMOJI[family.toLowerCase()]) : formatted;
  const core = `${name}${effortSuffix(f)}`;
  const provider = getProviderLabel(f.stdin);
  let text = provider ? `${core} | ${provider}` : core;
  if (display?.showProvider) {
    const shown = display.providerName?.trim() || provider;
    text = shown ? `${shown} | ${core}` : core;
  }
  return modelColor(display?.modelEmoji ? text : `[${text}]`, f.config?.colors);
}

const pathSegments = (path: string): string[] => path.split(/[/\\]/).filter(Boolean);

/** An untrusted cwd shown with the configured number of trailing segments, on POSIX and Windows. */
function formatProjectPath(cwd: string, pathLevels: PathLevels): string {
  const safe = sanitizeDisplayText(cwd);
  const segments = pathSegments(safe);
  if (pathLevels !== 'full') {
    return segments.slice(-pathLevels).join('/') || (/^[/\\]/.test(safe) ? '/' : safe);
  }
  if (/^[\\/]{2}/.test(safe)) return segments.length > 0 ? `//${segments.join('/')}` : '//';
  if (/^[A-Za-z]:[\\/]/.test(safe)) return segments.length === 1 ? `${segments[0]}/` : segments.join('/');
  if (/^[\\/]/.test(safe)) return segments.length > 0 ? `/${segments.join('/')}` : '/';
  return segments.join('/') || safe;
}

/**
 * The name of the directory Claude Code was launched in, when the shown path no
 * longer includes it: cwd left it or is pathLevels or more below it.
 */
function launchDirName(cwd: string, launchDir: unknown, pathLevels: PathLevels): string | null {
  if (pathLevels === 'full' || typeof launchDir !== 'string') return null;
  const launch = pathSegments(sanitizeDisplayText(launchDir));
  const current = pathSegments(sanitizeDisplayText(cwd));
  const inside = launch.every((segment, i) => current[i] === segment);
  if (inside && current.length - launch.length < pathLevels) return null;
  return launch.at(-1) ?? null;
}

const MAX_ADDED_DIRS = 5;
const ADDED_DIR_NAME_MAX = 24;

function addedDirNames(f: Frame): Array<{ dir: string; name: string }> {
  const dirs = f.stdin.workspace?.added_dirs;
  if (!Array.isArray(dirs)) return [];
  return dirs
    .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
    .map((dir) => {
      const segments = pathSegments(dir);
      const name = sanitizeDisplayText(segments[segments.length - 1] ?? dir);
      return { dir, name: truncateString(name, ADDED_DIR_NAME_MAX, '…') };
    })
    .filter(({ name }) => name.length > 0);
}

/** Linked added-dir names, capped at five; `prefix` is the inline `+`. */
export function addedDirs(f: Frame, prefix: string, joiner: string): string | null {
  const dirs = addedDirNames(f);
  if (dirs.length === 0) return null;
  const shown = dirs.slice(0, MAX_ADDED_DIRS).map(({ dir, name }) => safeHyperlink(getFileHref(dir), dim(`${prefix}${name}`)));
  if (dirs.length > MAX_ADDED_DIRS) shown.push(dim(`+${dirs.length - MAX_ADDED_DIRS} more`));
  return shown.join(joiner);
}

/**
 * The project path with its VCS segment, as one part or, with
 * branchOverflow "wrap", two. Expanded links the path and inlines added dirs.
 */
export function projectParts(f: Frame, layout: Layout): string[] {
  const display = f.config?.display;
  const colors = f.config?.colors;
  let project: string | null = null;
  if (display?.showProject !== false && f.stdin.cwd) {
    const pathLevels = f.config?.pathLevels ?? 1;
    const path = formatProjectPath(f.stdin.cwd, pathLevels);
    const launch = display?.showLaunchDir ? launchDirName(f.stdin.cwd, f.stdin.workspace?.project_dir, pathLevels) : null;
    const text = projectColor(launch ? `${launch} › ${path}` : path, colors);
    project = layout === 'expanded' ? safeHyperlink(getFileHref(f.stdin.cwd), text) : text;
  }
  if (layout === 'expanded' && display?.showAddedDirs !== false && (display?.addedDirsLayout ?? 'inline') === 'inline') {
    const dirs = addedDirs(f, '+', ' ');
    if (dirs) project = project ? `${project} ${dirs}` : dirs;
  }

  const vcs = vcsPart(f, layout);
  if (project && vcs) {
    const overflow = f.config.gitStatus?.branchOverflow ?? DEFAULT_CONFIG.gitStatus.branchOverflow;
    return overflow === 'wrap' ? [project, vcs] : [`${project} ${vcs}`];
  }
  return [project ?? vcs].filter((part): part is string => !!part);
}

const ADVISOR_MAX_LENGTH = 64;
const ADVISOR_ID = /^(?:claude-)?(opus|sonnet|haiku)-(\d+)-(\d+)/i;

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** `claude-opus-4-7` → `Opus 4.7`; aliases like `opus` → `Opus`. */
function prettifyAdvisorId(rawId: string): string {
  const id = rawId.trim();
  const match = id.match(ADVISOR_ID);
  if (match) return `${capitalize(match[1])} ${match[2]}.${match[3]}`;
  if (/^(opus|sonnet|haiku)$/i.test(id)) return capitalize(id);
  return id.replace(/^claude-/i, '');
}

export function advisorPart(f: Frame): string | null {
  const display = f.config?.display;
  if (display?.showAdvisor !== true) return null;
  const clean = (value: unknown): string => displayLabel(value, ADVISOR_MAX_LENGTH);
  const override = clean(display.advisorOverride);
  const name = override || clean(prettifyAdvisorId(clean(f.transcript?.advisorModel)));
  return name ? `${label(`${t('label.advisor')}:`, f.config?.colors)} ${name}` : null;
}

const labeled = (f: Frame, text: string | null | undefined): string | null => (text ? label(text, f.config?.colors) : null);

export function sessionNamePart(f: Frame): string | null {
  return f.config?.display?.showSessionName ? labeled(f, sessionName(f)) : null;
}

export function versionPart(f: Frame): string | null {
  const version = f.config?.display?.showClaudeCodeVersion ? claudeCodeVersion(f) : undefined;
  return labeled(f, version && `CC v${version}`);
}

export function durationPart(f: Frame): string | null {
  const duration = f.config?.display?.showDuration === true ? sessionDuration(f) : '';
  return labeled(f, duration && `⏱ ${duration}`);
}

export function extraPart(f: Frame): string | null {
  return labeled(f, f.extraLabel);
}

/** `$1.90/0.21/0.21`: session, today and week under one `$`; only a session figure is green. */
function compactCost(f: Frame, session: number | null, today: number | null, week: number | null): string | null {
  const totals = [today, week].filter((usd) => usd !== null).map((usd) => usd.toFixed(2)).join('/');
  if (session === null) return labeled(f, totals && `$${totals}`);
  return green(`$${session.toFixed(2)}`) + (labeled(f, totals && `/${totals}`) ?? '');
}

/** `Cost $1.23 | Today $4.56 | Week $12.00`, one dim span. */
export function costPart(f: Frame): string | null {
  const display = f.config?.display;
  const session = display?.showCost === true ? sessionCostUsd(f) : null;
  const today = display?.showDailyCost === true ? f.costTotals?.todayUsd ?? null : null;
  const week = display?.showWeeklyCost === true ? f.costTotals?.weekUsd ?? null : null;
  if (display?.compactCounters) return compactCost(f, session, today, week);
  const parts = [
    session !== null ? `${t('label.cost')} ${formatUsd(session)}` : null,
    today !== null ? `${t('label.today')} ${formatUsd(today)}` : null,
    week !== null ? `${t('label.week')} ${formatUsd(week)}` : null,
  ].filter(Boolean);
  return labeled(f, parts.join(' | '));
}

export function speedPart(f: Frame): string | null {
  if (!f.config?.display?.showSpeed || f.outputSpeed === null) return null;
  if (f.config.display.compactCounters) return labeled(f, `🚀 ${Math.round(f.outputSpeed)}/s`);
  return labeled(f, `${t('format.out')}: ${f.outputSpeed.toFixed(1)} ${t('format.tokPerSec')}`);
}

export function authPart(f: Frame): string | null {
  return labeled(f, formatAuthSegment(f.authInfo, f.config?.display));
}

export function customLinePart(f: Frame, position: 'first' | 'last'): string | null {
  const display = f.config?.display;
  if (!display?.customLine || (display.customLinePosition ?? 'last') !== position) return null;
  return custom(display.customLine, f.config?.colors);
}

/** `2 CLAUDE.md`, `3 rules`, `4 MCPs`, `1 hooks`, once their total reaches environmentThreshold. */
export function configCountParts(f: Frame, mcpSuffix = ''): string[] {
  const display = f.config?.display;
  const total = f.claudeMdCount + f.rulesCount + f.mcpCount + f.hooksCount;
  if (display?.showConfigCounts !== true || total === 0 || total < (display?.environmentThreshold ?? 0)) return [];
  const colors = f.config?.colors;
  return [
    f.claudeMdCount > 0 ? label(`${f.claudeMdCount} CLAUDE.md`, colors) : null,
    f.rulesCount > 0 ? label(`${f.rulesCount} ${t('label.rules')}`, colors) : null,
    f.mcpCount > 0 ? `${label(`${f.mcpCount} MCPs`, colors)}${mcpSuffix}` : null,
    f.hooksCount > 0 ? label(`${f.hooksCount} ${t('label.hooks')}`, colors) : null,
  ].filter((part): part is string => part !== null);
}

const CACHE_TTL_SECONDS: Record<string, number> = { '5m': 300, '1h': 3600 };

/** `💤 19:13 in 59m51s` until the prompt cache expires, `💤 expired` once cold; null before caching is observed. */
function promptCacheTimer(f: Frame): string | null {
  const cache = f.stdin.prompt_cache;
  if (!f.config?.display?.showPromptCache || !cache?.caching_observed) return null;
  const colors = f.config?.colors;
  const expiresAtMs = typeof cache.expires_at === 'number' ? cache.expires_at * 1000 : 0;
  const remainingMs = cache.warm ? expiresAtMs - f.now : 0;
  if (remainingMs <= 0) return label(`💤 ${t('status.expired')}`, colors);
  const warnMs = Math.max(60, Math.floor((CACHE_TTL_SECONDS[cache.ttl ?? ''] ?? 300) / 5)) * 1000;
  const totalSeconds = Math.max(0, Math.round(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const at = new Date(Math.floor(expiresAtMs / 60000) * 60000);
  const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const left = `💤 ${clock} in ${minutes > 0 ? `${minutes}m` : ''}${totalSeconds % 60}s`;
  return remainingMs <= warnMs ? warning(left, colors) : `${getContextColor(0, colors)}${left}${RESET}`;
}

/** `🎯 94.3%`: the prompt-cache hit rate, when showCacheHitRate is on and the ratio is known. */
function cacheHitText(f: Frame): string {
  const ratio = f.stdin.prompt_cache?.hit_ratio;
  if (f.config?.display?.showCacheHitRate !== true || typeof ratio !== 'number' || !Number.isFinite(ratio)) return '';
  return ` 🎯 ${Math.min(100, Math.max(0, ratio * 100)).toFixed(1)}%`;
}

const totalTokens = (tokens: SessionTokenUsage): number =>
  tokens.inputTokens + tokens.outputTokens + tokens.cacheCreationTokens + tokens.cacheReadTokens;

/**
 * `Tokens 262k (in: 6k, out: 2k, cache: 254k)` from the transcript's session totals, then
 * `Last turn 48k` for the latest turn, each when its flag is on. cacheOnTokensRow appends
 * ` 🎯 94.3% 💤 19:13 in 59m51s` to the session totals. compactTokens writes them as
 * `🧩 262k (6k/2k/254k)` and `💬 48k`, keeping a zero so each number stays in its place.
 */
export function sessionTokensSummary(f: Frame, prefix: string): string | null {
  const display = f.config?.display;
  const short = display?.compactTokens === true;
  const segments: string[] = [];
  const tokens = f.transcript.sessionTokens;
  if (display?.showSessionTokens && tokens && totalTokens(tokens) > 0) {
    const parts = [`${t('format.in')}: ${formatTokens(tokens.inputTokens)}`, `${t('format.out')}: ${formatTokens(tokens.outputTokens)}`];
    const cache = tokens.cacheCreationTokens + tokens.cacheReadTokens;
    if (cache > 0) parts.push(`${t('format.cache')}: ${formatTokens(cache)}`);
    const total = formatTokens(totalTokens(tokens));
    const summary = short
      ? `🧩 ${total} (${[tokens.inputTokens, tokens.outputTokens, cache].map((n) => formatTokens(n)).join('/')})`
      : `${prefix} ${total} (${parts.join(', ')})`;
    // The timer carries its own colour, so it stays outside label().
    const hit = display.cacheOnTokensRow ? cacheHitText(f) : '';
    const timer = display.cacheOnTokensRow ? promptCacheTimer(f) : null;
    segments.push(label(`${summary}${hit}`, f.config?.colors) + (timer ? ` ${timer}` : ''));
  }
  const turn = f.transcript.lastTurnTokens;
  if (display?.showLastTurnTokens && turn && totalTokens(turn) > 0) {
    segments.push(label(`${short ? '💬' : t('label.lastTurn')} ${formatTokens(totalTokens(turn))}`, f.config?.colors));
  }
  return segments.length > 0 ? segments.join(` ${label('│', f.config?.colors)} `) : null;
}

// A task open this long lost its completion (a crashed or killed session), so it no longer counts.
const OPEN_TASK_STALE_MS = 12 * 60 * 60 * 1000;

function runningCount(f: Frame, kind: 'agent' | 'workflow'): number {
  return (f.transcript.openTasks ?? [])
    .filter((task) => task.kind === kind && f.now - task.startTime.getTime() <= OPEN_TASK_STALE_MS).length;
}

/** `🤖 2 🐝 1`: the running counts that are switched on and above zero. */
function compactCounts(f: Frame): string | null {
  const display = f.config?.display;
  const count = (icon: string, kind: 'agent' | 'workflow', on: boolean | undefined) => {
    const running = on === true ? runningCount(f, kind) : 0;
    return running > 0 ? `${icon} ${running}` : null;
  };
  const counts = [count('🤖', 'agent', display?.showAgentCount), count('🐝', 'workflow', display?.showWorkflowCount)];
  return labeled(f, counts.filter(Boolean).join(' '));
}

/** `Agents: 2`: this session's subagents still running, shown at zero too. compactCounters puts both counts here. */
export function agentCountPart(f: Frame): string | null {
  if (f.config?.display?.compactCounters) return compactCounts(f);
  return f.config?.display?.showAgentCount === true ? labeled(f, `${t('label.agents')}: ${runningCount(f, 'agent')}`) : null;
}

/** `Workflows: 1`: this session's workflows still running, shown at zero too. */
export function workflowCountPart(f: Frame): string | null {
  if (f.config?.display?.compactCounters) return null;
  return f.config?.display?.showWorkflowCount === true ? labeled(f, `${t('label.workflows')}: ${runningCount(f, 'workflow')}`) : null;
}

export function compactionsPart(f: Frame): string | null {
  const count = f.transcript.compactionCount ?? 0;
  return f.config?.display?.showCompactions === true && count > 0 ? label(`${t('label.compactions')}: ${count}`, f.config?.colors) : null;
}
