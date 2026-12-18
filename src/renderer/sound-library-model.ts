import type { WorkspaceFile } from "../shared/contracts.js";
import type {
  SoundClipAnalysis,
  SoundCodeReference,
  SoundLibraryIndex,
  SoundRealLifeType,
  SoundSourceInfo,
  SoundSourceKind,
  SoundUsageStatus,
} from "../shared/sound-library.js";

export type {
  SoundClipAnalysis,
  SoundCodeReference,
  SoundLibraryIndex,
  SoundRealLifeType,
  SoundSourceInfo,
  SoundSourceKind,
  SoundUsageStatus,
};

export type SoundCategory = "all" | "sfx" | "voices" | "effort" | "radio" | "loops" | "flagged" | "unheard" | "keep" | "redo";
export type SoundUsageFilter = "all" | SoundUsageStatus;
export type SoundSourceFilter = "all" | SoundSourceKind;
export type SoundReviewStatus = "unheard" | "keep" | "redo";

export interface SoundReviewRecord {
  status: SoundReviewStatus;
  note?: string;
}

export interface LoudnessEntry {
  file?: string;
  dur_s?: number;
  peak_db?: number;
  rms_db?: number;
  crest_db?: number;
  autocorr?: number;
  sr?: number;
  issues?: string[];
}

export interface LoudnessManifest {
  entries?: LoudnessEntry[];
}

export interface VoiceManifestEntry {
  text?: string;
  seed?: string;
  exaggeration?: number;
  mode?: string;
}

export interface SoundItem {
  path: string;
  relativeAudioPath: string;
  name: string;
  stem: string;
  folder: string;
  category: "sfx" | "voices" | "effort" | "radio" | "other";
  size: number;
  modifiedAt?: string;
  isLoop: boolean;
  cueBase: string;
  durationSec?: number;
  peakDb?: number;
  rmsDb?: number;
  autocorr?: number;
  sampleRate?: number;
  issues: string[];
  dialogueText?: string;
  subtitle?: string;
  voiceSeed?: string;
  usageStatus: SoundUsageStatus;
  references: SoundCodeReference[];
  usageWhere?: string;
  usageIdea?: string;
  source: SoundSourceInfo;
  hasOverride?: boolean;
}

export interface SoundCueGroup {
  id: string;
  cueBase: string;
  folder: string;
  category: SoundItem["category"];
  isLoop: boolean;
  takes: SoundItem[];
  hasIssues: boolean;
  usageStatus: SoundUsageStatus;
  sourceKind: SoundSourceKind;
}

const AUDIO_ROOT_PREFIX = /^assets\/audio\//;

export function audioRelativePath(workspacePath: string): string {
  return workspacePath.replace(AUDIO_ROOT_PREFIX, "");
}

export function soundCategoryOf(relativeAudioPath: string): SoundItem["category"] {
  const lower = relativeAudioPath.toLowerCase();
  const top = lower.split("/")[0] ?? "";
  if (top === "voices" || lower.includes("/voices/")) return "voices";
  if (top === "effort" || lower.includes("/effort/")) return "effort";
  if (top.startsWith("radio") || top === "music" || lower.includes("/music/")) return "radio";
  if (top === "sfx" || lower.includes("/sfx/")) return "sfx";
  return "other";
}

export function soundFolderOf(relativeAudioPath: string): string {
  const parts = relativeAudioPath.split("/");
  if (parts.length <= 1) return ".";
  return parts.slice(0, -1).join("/");
}

export function stripTakeSuffix(stem: string, folder: string): string {
  const unhashed = stem.replace(/\.[0-9a-f]{8}$/i, "");
  // Numbered underscore suffix: footstep_snow_01 -> footstep_snow
  const underscore = unhashed.match(/^(.+)_(\d{1,2})$/);
  if (underscore && underscore[1]) return underscore[1];
  // Effort-style compact digit suffix: out0, in2, grunt1 -> out, in, grunt
  if (folder === "effort" || folder.endsWith("/effort")) {
    const compact = unhashed.match(/^([a-z_]+?)(\d)$/);
    if (compact && compact[1]) return compact[1];
  }
  return unhashed;
}

const CATEGORY_RANK: Record<SoundItem["category"], number> = {
  voices: 0,
  sfx: 1,
  effort: 2,
  radio: 3,
  other: 4,
};

const DEFAULT_SOURCE: SoundSourceInfo = {
  kind: "unknown",
  detectedFrom: "unknown",
};

export function buildSoundItems(
  files: readonly WorkspaceFile[],
  loudness?: LoudnessManifest,
  voices?: Record<string, VoiceManifestEntry>,
  index?: SoundLibraryIndex,
): SoundItem[] {
  const loudnessByRel = new Map<string, LoudnessEntry>();
  for (const entry of loudness?.entries ?? []) {
    if (entry.file) loudnessByRel.set(entry.file, entry);
  }
  const analysisByPath = new Map<string, SoundClipAnalysis>();
  for (const clip of index?.clips ?? []) {
    analysisByPath.set(clip.path, clip);
  }

  const items: SoundItem[] = [];
  for (const file of files) {
    if (file.directory || file.mediaType !== "audio") continue;
    const rel = audioRelativePath(file.path);
    const name = file.path.split("/").at(-1) ?? file.path;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const folder = soundFolderOf(rel);
    const meter = loudnessByRel.get(rel);
    const voice = voices?.[rel];
    const analysis = analysisByPath.get(file.path);

    const fallbackSource: SoundSourceInfo = file.origin === "generated"
      ? { kind: "model", modelOrTool: "AI Audio Generator", ...(file.prompt ? { detail: file.prompt } : {}), detectedFrom: "workspace_meta" }
      : DEFAULT_SOURCE;

    const cueBase = stripTakeSuffix(stem, folder);
    items.push({
      path: file.path,
      relativeAudioPath: rel,
      name,
      stem,
      folder,
      category: soundCategoryOf(rel),
      size: file.size,
      modifiedAt: file.modifiedAt,
      isLoop: cueBase.endsWith("_loop") || cueBase.includes("_loop_"),
      cueBase,
      durationSec: analysis?.durationSec ?? meter?.dur_s,
      peakDb: analysis?.peakDb ?? meter?.peak_db,
      rmsDb: analysis?.rmsDb ?? meter?.rms_db,
      autocorr: analysis?.autocorr ?? meter?.autocorr,
      sampleRate: analysis?.sampleRate ?? meter?.sr,
      issues: analysis?.issues ?? meter?.issues ?? [],
      dialogueText: analysis?.dialogueText ?? voice?.text,
      subtitle: analysis?.subtitle,
      voiceSeed: analysis?.voiceSeed ?? voice?.seed,
      usageStatus: analysis?.usageStatus ?? "unused",
      references: analysis?.references ?? [],
      usageWhere: analysis?.usageWhere,
      usageIdea: analysis?.usageIdea ?? file.prompt,
      source: analysis?.source ?? fallbackSource,
      hasOverride: analysis?.hasOverride,
    });
  }
  return items.sort(
    (a, b) =>
      (a.usageStatus === b.usageStatus ? 0 : a.usageStatus === "in_use" ? -1 : 1) ||
      CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category] ||
      a.folder.localeCompare(b.folder) ||
      a.name.localeCompare(b.name),
  );
}

export function filterSoundItems(
  items: readonly SoundItem[],
  category: SoundCategory,
  folderFilter: string,
  query: string,
  reviews: Readonly<Record<string, SoundReviewRecord>>,
  usageFilter: SoundUsageFilter = "all",
  sourceFilter: SoundSourceFilter = "all",
): SoundItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    const status = reviews[item.path]?.status ?? "unheard";
    if (usageFilter !== "all" && item.usageStatus !== usageFilter) return false;
    if (sourceFilter !== "all" && item.source.kind !== sourceFilter) return false;
    if (category === "loops" && !item.isLoop) return false;
    if (category === "flagged" && item.issues.length === 0) return false;
    if (category === "unheard" && status !== "unheard") return false;
    if (category === "keep" && status !== "keep") return false;
    if (category === "redo" && status !== "redo") return false;
    if ((category === "sfx" || category === "voices" || category === "effort" || category === "radio") && item.category !== category) {
      return false;
    }
    if (folderFilter !== "all" && item.folder !== folderFilter) return false;
    if (q) {
      const refFiles = item.references.map((r) => `${r.file} ${r.whereLabel ?? ""} ${r.context}`).join(" ");
      const sourceText = `${item.source.kind} ${item.source.realLifeType ?? ""} ${item.source.person ?? ""} ${item.source.modelOrTool ?? ""} ${item.source.detail ?? ""} ${item.source.license ?? ""}`;
      const haystack = `${item.path} ${item.folder} ${item.cueBase} ${item.dialogueText ?? ""} ${item.subtitle ?? ""} ${item.voiceSeed ?? ""} ${item.usageIdea ?? ""} ${item.usageWhere ?? ""} ${refFiles} ${sourceText} ${reviews[item.path]?.note ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function groupSoundCues(items: readonly SoundItem[]): SoundCueGroup[] {
  const groups = new Map<string, SoundCueGroup>();
  for (const item of items) {
    const id = `${item.folder}/${item.cueBase}`;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        cueBase: item.cueBase,
        folder: item.folder,
        category: item.category,
        isLoop: item.isLoop,
        takes: [],
        hasIssues: false,
        usageStatus: item.usageStatus,
        sourceKind: item.source.kind,
      };
      groups.set(id, group);
    }
    group.takes.push(item);
    if (item.issues.length > 0) group.hasIssues = true;
    if (item.usageStatus === "in_use") group.usageStatus = "in_use";
  }
  return [...groups.values()];
}

export function pickShuffledTake(takes: readonly SoundItem[], lastPath?: string, random: () => number = Math.random): SoundItem | undefined {
  if (takes.length === 0) return undefined;
  if (takes.length === 1) return takes[0];
  const pool = lastPath ? takes.filter((take) => take.path !== lastPath) : [...takes];
  const list = pool.length > 0 ? pool : takes;
  return list[Math.floor(random() * list.length) % list.length];
}

export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatSourceSummary(source: SoundSourceInfo): string {
  const parts: string[] = [];
  if (source.kind === "real_life") {
    if (source.realLifeType === "person") parts.push(source.person ? `Person: ${source.person}` : "Person");
    else if (source.realLifeType === "archive") parts.push(source.person ? `Archive · ${source.person}` : "Archive recording");
    else if (source.realLifeType === "field_recording") parts.push("Field recording");
    else if (source.realLifeType === "music_recording") parts.push(source.person ? `Recording · ${source.person}` : "Music recording");
    else if (source.person) parts.push(`Person: ${source.person}`);
    if (source.detail && !parts.some((p) => source.detail!.includes(p))) parts.push(source.detail);
    else if (source.detail && parts.length === 0) parts.push(source.detail);
  } else if (source.kind === "model") {
    if (source.modelOrTool) parts.push(source.modelOrTool);
    if (source.person && !source.detail?.includes(source.person)) parts.push(`cloned from ${source.person}`);
    if (source.detail) parts.push(source.detail);
  } else if (source.kind === "synthesized") {
    if (source.modelOrTool) parts.push(source.modelOrTool);
    if (source.detail && source.detail !== source.modelOrTool) parts.push(source.detail);
  } else if (source.detail) {
    parts.push(source.detail);
  }
  if (source.license && !parts.some((p) => p.includes(source.license!))) {
    parts.push(source.license);
  }
  return parts.join(" · ");
}

export function buildSoundFeedbackPrompt(
  items: readonly SoundItem[],
  reviews: Readonly<Record<string, SoundReviewRecord>>,
): string {
  const lines = items.map((item) => {
    const review = reviews[item.path];
    const tag = review?.status && review.status !== "unheard" ? ` [${review.status.toUpperCase()}]` : "";
    const usageTag = item.usageStatus === "in_use" ? " [IN USE]" : " [NOT IN USE]";
    const meta: string[] = [];
    if (item.usageIdea) meta.push(`idea: ${item.usageIdea}`);
    if (item.usageWhere) meta.push(`where: ${item.usageWhere}`);
    const sourceDetail = formatSourceSummary(item.source);
    meta.push(`source: ${item.source.kind}${sourceDetail ? ` (${sourceDetail})` : ""}`);
    if (item.durationSec !== undefined) meta.push(formatDuration(item.durationSec));
    if (item.peakDb !== undefined) meta.push(`peak ${item.peakDb.toFixed(1)} dB`);
    if (item.rmsDb !== undefined) meta.push(`RMS ${item.rmsDb.toFixed(1)} dB`);
    if (item.dialogueText) meta.push(`line: "${item.dialogueText}"`);
    if (item.issues.length) meta.push(`flags: ${item.issues.join(", ")}`);
    const detail = meta.length ? ` (${meta.join(", ")})` : "";
    const note = review?.note?.trim() ? ` — Note: ${review.note.trim()}` : "";
    return `- ${item.path}${usageTag}${tag}${detail}${note}`;
  });
  return `Audio review feedback for these project sounds:\n${lines.join("\n")}\n\nPlease refine, regenerate, or re-master the marked sounds and re-run the audio audit.`;
}
