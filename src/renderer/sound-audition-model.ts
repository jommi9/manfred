import type { SoundCodeReference, SoundCueGroup, SoundItem, SoundReviewRecord, SoundReviewStatus } from "./sound-library-model.js";
import { formatDuration, formatSourceSummary } from "./sound-library-model.js";

export type SoundPaneMode = "library" | "audition";
export type AuditionSubView = "matrix" | "deck";
export type AuditionFilter = "all" | "unheard" | "keep" | "redo" | "flagged";

export interface AuditionContextBrief {
  headline: string;
  cueId: string;
  subtitle?: string;
  where?: string;
  triggerRef?: SoundCodeReference;
  sourceSummary: string;
  promptOrDetail?: string;
  hasContext: boolean;
}

export interface AuditionProgress {
  total: number;
  heard: number;
  unheard: number;
  keep: number;
  redo: number;
  flagged: number;
  ratio: number;
}

export interface AuditionFamilySection {
  id: string;
  label: string;
  groups: SoundCueGroup[];
}

export interface ShuffleBagStep {
  take: SoundItem;
  playbackRate: number;
}

export function reviewStatusOf(
  path: string,
  reviews: Readonly<Record<string, SoundReviewRecord>>,
): SoundReviewStatus {
  return reviews[path]?.status ?? "unheard";
}

export function computeAuditionProgress(
  items: readonly SoundItem[],
  reviews: Readonly<Record<string, SoundReviewRecord>>,
): AuditionProgress {
  let keep = 0;
  let redo = 0;
  let unheard = 0;
  let flagged = 0;
  for (const item of items) {
    const status = reviewStatusOf(item.path, reviews);
    if (status === "keep") keep += 1;
    else if (status === "redo") redo += 1;
    else unheard += 1;
    if (item.issues.length > 0) flagged += 1;
  }
  const total = items.length;
  const heard = keep + redo;
  return {
    total,
    heard,
    unheard,
    keep,
    redo,
    flagged,
    ratio: total > 0 ? heard / total : 0,
  };
}

export function groupReviewState(
  group: SoundCueGroup,
  reviews: Readonly<Record<string, SoundReviewRecord>>,
): { keep: number; redo: number; unheard: number; allKeep: boolean; hasRedo: boolean; hasUnheard: boolean } {
  let keep = 0;
  let redo = 0;
  let unheard = 0;
  for (const take of group.takes) {
    const status = reviewStatusOf(take.path, reviews);
    if (status === "keep") keep += 1;
    else if (status === "redo") redo += 1;
    else unheard += 1;
  }
  return {
    keep,
    redo,
    unheard,
    allKeep: group.takes.length > 0 && keep === group.takes.length,
    hasRedo: redo > 0,
    hasUnheard: unheard > 0,
  };
}

export function filterAuditionGroups(
  groups: readonly SoundCueGroup[],
  reviews: Readonly<Record<string, SoundReviewRecord>>,
  filter: AuditionFilter,
  query: string,
): SoundCueGroup[] {
  const q = query.trim().toLowerCase();
  return groups.filter((group) => {
    const state = groupReviewState(group, reviews);
    if (filter === "unheard" && !state.hasUnheard) return false;
    if (filter === "keep" && state.keep === 0) return false;
    if (filter === "redo" && !state.hasRedo) return false;
    if (filter === "flagged" && !group.hasIssues) return false;
    if (q) {
      const hay = [
        group.cueBase,
        group.folder,
        group.category,
        ...group.takes.map((take) =>
          `${take.name} ${take.usageIdea ?? ""} ${take.usageWhere ?? ""} ${take.dialogueText ?? ""} ${reviews[take.path]?.note ?? ""}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function familyLabel(folder: string, category: SoundItem["category"]): string {
  if (folder && folder !== ".") {
    return folder
      .split("/")
      .map((part) => part.replace(/[_-]+/g, " "))
      .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
      .join(" / ");
  }
  return category.toUpperCase();
}

export function groupByAuditionFamily(groups: readonly SoundCueGroup[]): AuditionFamilySection[] {
  const sections = new Map<string, AuditionFamilySection>();
  for (const group of groups) {
    const key = group.folder || group.category;
    let section = sections.get(key);
    if (!section) {
      section = {
        id: key,
        label: familyLabel(group.folder, group.category),
        groups: [],
      };
      sections.set(key, section);
    }
    section.groups.push(group);
  }
  return [...sections.values()];
}

const REFERENCE_PATH_PATTERN = /(?:^|\/)(?:backup[^/]*|existing|old[^/]*|ref(?:erence)?s?|archive)\//i;

/**
 * Picks the best default B-side clip for A/B comparison:
 * 1. A matching backup/reference file in the workspace (e.g. `backup_old_sfx/wicker0.wav` or `*_ref.wav`)
 * 2. Another take in the same cue group (so you can A/B Take 2 vs Take 1)
 * 3. Another clip in the same category/folder.
 */
export function pickDefaultCompareItem(
  activeItem: SoundItem | undefined,
  activeGroup: SoundCueGroup | undefined,
  allItems: readonly SoundItem[],
): SoundItem | undefined {
  if (!activeItem) return undefined;
  const stem = activeItem.cueBase.toLowerCase();
  const exactRef = allItems.find(
    (candidate) =>
      candidate.path !== activeItem.path &&
      (REFERENCE_PATH_PATTERN.test(candidate.path) || candidate.stem.toLowerCase().includes("__ref")) &&
      (candidate.cueBase.toLowerCase() === stem || candidate.stem.toLowerCase().includes(stem)),
  );
  if (exactRef) return exactRef;

  if (activeGroup && activeGroup.takes.length > 1) {
    const sibling = activeGroup.takes.find((take) => take.path !== activeItem.path);
    if (sibling) return sibling;
  }

  return allItems.find(
    (candidate) =>
      candidate.path !== activeItem.path &&
      candidate.category === activeItem.category &&
      !candidate.isLoop,
  );
}

/**
 * Returns loopable ambient/room beds available in the workspace for in-context auditioning,
 * prioritizing room tones and weather/environment beds over music.
 */
export function pickAmbientBeds(allItems: readonly SoundItem[]): SoundItem[] {
  const rank = (item: SoundItem): number => {
    const low = item.stem.toLowerCase();
    if (low.startsWith("amb_") || low.includes("room")) return 0;
    if (low.includes("wind") || low.includes("rain") || low.includes("snow") || low.includes("fire") || low.includes("coals")) return 1;
    if (item.isLoop) return 2;
    return 9;
  };
  return allItems
    .filter((item) => item.isLoop)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * Builds a short shuffled sequence of takes with realistic ±5% pitch variation
 * and no back-to-back repeats, simulating how a game's TakeBag plays in motion.
 */
export function buildShuffleBagSequence(
  takes: readonly SoundItem[],
  steps = 4,
  random: () => number = Math.random,
): ShuffleBagStep[] {
  if (takes.length === 0 || steps <= 0) return [];
  const sequence: ShuffleBagStep[] = [];
  let bag: SoundItem[] = [];
  let lastPath: string | undefined;

  const refill = () => {
    bag = [...takes];
    for (let i = bag.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1)) % (i + 1);
      [bag[i], bag[j]] = [bag[j]!, bag[i]!];
    }
    if (bag.length > 1 && bag[bag.length - 1]?.path === lastPath) {
      const swap = bag[0]!;
      bag[0] = bag[bag.length - 1]!;
      bag[bag.length - 1] = swap;
    }
  };

  for (let i = 0; i < steps; i += 1) {
    if (bag.length === 0) refill();
    const take = bag.pop()!;
    lastPath = take.path;
    const spread = (random() * 2 - 1) * 0.05;
    sequence.push({
      take,
      playbackRate: Number((1 + spread).toFixed(3)),
    });
  }
  return sequence;
}

/**
 * Finds the next cue group after `currentGroupId` that still has an unheard take,
 * wrapping around once before falling back to the next group in list order.
 */
export function nextAuditionGroupId(
  groups: readonly SoundCueGroup[],
  currentGroupId: string | undefined,
  reviews: Readonly<Record<string, SoundReviewRecord>>,
): string | undefined {
  if (groups.length === 0) return undefined;
  const startIdx = Math.max(0, groups.findIndex((g) => g.id === currentGroupId));
  for (let offset = 1; offset <= groups.length; offset += 1) {
    const candidate = groups[(startIdx + offset) % groups.length]!;
    if (groupReviewState(candidate, reviews).hasUnheard) return candidate.id;
  }
  return groups[(startIdx + 1) % groups.length]?.id;
}

/**
 * Downsamples mono PCM samples into normalized RMS/peak waveform bar heights (0.08..1).
 */
export function computeWaveformPeaks(samples: Float32Array, bins = 48): number[] {
  if (bins <= 0) return [];
  if (samples.length === 0) return Array.from({ length: bins }, () => 0.1);
  const raw = new Array<number>(bins).fill(0);
  const step = Math.max(1, Math.floor(samples.length / bins));
  let maxVal = 0;
  for (let i = 0; i < bins; i += 1) {
    const start = Math.min(samples.length - 1, Math.floor((i * samples.length) / bins));
    const end = Math.min(samples.length, Math.max(start + 1, start + step));
    let peak = 0;
    let sumSq = 0;
    for (let j = start; j < end; j += 1) {
      const a = Math.abs(samples[j] ?? 0);
      if (a > peak) peak = a;
      sumSq += a * a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    const blended = peak * 0.65 + rms * 0.35;
    raw[i] = blended;
    if (blended > maxVal) maxVal = blended;
  }
  const norm = maxVal > 1e-4 ? maxVal : 1;
  return raw.map((v) => Number(Math.max(0.08, Math.min(1, v / norm)).toFixed(3)));
}

/**
 * Deterministic low-amplitude bar placeholder used before an audio clip is decoded.
 */
export function placeholderWaveform(seed: string, bins = 32): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let i = 0; i < bins; i += 1) {
    hash ^= i * 2654435761;
    hash = Math.imul(hash, 16777619);
    const env = Math.sin(((i + 0.5) / bins) * Math.PI);
    const jitter = ((hash >>> 0) % 1000) / 1000;
    bars.push(Number(Math.max(0.12, Math.min(0.85, (0.22 + jitter * 0.65) * (0.4 + 0.6 * env))).toFixed(3)));
  }
  return bars;
}

function humanizeCue(cueBase: string): string {
  return cueBase
    .replace(/^[a-z_-]+[:/]/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (ch) => ch.toUpperCase());
}

/**
 * Builds a director-facing context brief explaining WHAT game moment a sound is for,
 * WHERE it triggers in code/world, WHAT is spoken, and HOW it was made.
 */
export function describeSoundContext(
  item: SoundItem,
  group?: SoundCueGroup,
): AuditionContextBrief {
  const cueId = group?.id && group.id !== "./" + item.cueBase ? group.id : item.cueBase;
  const triggerRef = item.references[0];
  const where = item.usageWhere ?? triggerRef?.whereLabel ?? (triggerRef ? `${triggerRef.file}:${triggerRef.line}` : undefined);
  const sourceSummary = formatSourceSummary(item.source);
  const promptOrDetail = item.source.detail?.trim() || undefined;

  let headline: string;
  if (item.dialogueText) {
    const speaker = item.voiceSeed ? `${humanizeCue(item.voiceSeed)}: ` : "";
    headline = `${speaker}“${item.dialogueText}”`;
  } else if (item.usageIdea?.trim()) {
    headline = item.usageIdea.trim();
  } else {
    headline = humanizeCue(item.cueBase);
  }

  const subtitle = item.subtitle && !headline.includes(item.subtitle) ? item.subtitle : undefined;
  const hasContext = Boolean(
    item.usageIdea?.trim() ||
    item.dialogueText ||
    item.subtitle ||
    where ||
    item.references.length > 0 ||
    promptOrDetail,
  );

  return {
    headline,
    cueId,
    ...(subtitle ? { subtitle } : {}),
    ...(where ? { where } : {}),
    ...(triggerRef ? { triggerRef } : {}),
    sourceSummary,
    ...(promptOrDetail ? { promptOrDetail } : {}),
    hasContext,
  };
}

/**
 * Builds an English prompt asking Manfred's agent to inspect the game code and fill in
 * what moment/trigger a sound is for (saving usageIdea & usageWhere metadata).
 */
export function buildExplainContextPrompt(item: SoundItem, group?: SoundCueGroup): string {
  const paths = group && group.takes.length > 1
    ? group.takes.map((take) => `\`${take.path}\``).join(", ")
    : `\`${item.path}\``;
  return [
    `Please explain what game moment and trigger these audio clip(s) are for: ${paths} (cue \`${item.cueBase}\`).`,
    "Check where they are referenced in the game code/config (or note if they are unused candidates), explain what the player is doing when they hear it and what vibe we should listen for, and save a concise `usageIdea` and `usageWhere` into `.ohmygame/sound-library.json`.",
  ].join("\n");
}

/**
 * Builds an English prompt for Manfred's agent to regenerate or refine a cue directly from Audition.
 */
export function buildAuditionActionPrompt(
  item: SoundItem,
  note: string,
  compareItem?: SoundItem,
): string {
  const details: string[] = [];
  if (item.durationSec !== undefined) details.push(formatDuration(item.durationSec));
  if (item.rmsDb !== undefined) details.push(`RMS ${item.rmsDb.toFixed(1)} dB`);
  if (item.peakDb !== undefined) details.push(`peak ${item.peakDb.toFixed(1)} dB`);
  if (item.issues.length > 0) details.push(`flags: ${item.issues.join(", ")}`);
  const source = formatSourceSummary(item.source);
  if (source) details.push(`source: ${source}`);

  const lines = [
    `Audition request for \`${item.path}\` (cue \`${item.cueBase}\`):`,
    `- Current clip: ${details.join(" · ") || item.name}`,
  ];
  if (item.usageIdea) lines.push(`- Usage idea: ${item.usageIdea}`);
  if (compareItem) lines.push(`- Compared against: \`${compareItem.path}\``);
  if (note.trim()) {
    lines.push(`- Ear-review note: ${note.trim()}`);
  }
  lines.push("", "Please regenerate or re-master this take according to the note, meter it cleanly, and update the game audio cut.");
  return lines.join("\n");
}
