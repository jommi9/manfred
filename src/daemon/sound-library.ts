import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WorkspaceFile } from "../shared/contracts.js";
import { SOUND_METADATA_FILE as SOUND_METADATA_PATH } from "../shared/project-layout.js";
import type {
  SoundClipAnalysis,
  SoundCodeReference,
  SoundLibraryIndex,
  SoundMetadataOverride,
  SoundRealLifeType,
  SoundSourceInfo,
  SoundSourceKind,
} from "../shared/sound-library.js";
import { listWorkspaceFiles } from "./workspace.js";

const SOUND_METADATA_FILE = path.join(...SOUND_METADATA_PATH.split("/"));
const AUDIO_ROOT_PREFIX = /^assets\/audio\//;
const MAX_TEXT_SCAN_BYTES = 256 * 1024;

const RUNTIME_EXTENSIONS = new Set([
  ".gd", ".tscn", ".tres",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".json", ".html", ".lua", ".cs", ".rs", ".cpp", ".h",
]);

const GENERATOR_SCRIPT_EXTENSIONS = new Set([".py", ".mjs", ".js", ".ts", ".sh"]);

const NON_RUNTIME_PREFIXES = [
  "tools/",
  "tool/",
  "test/",
  "tests/",
  "exports/",
  "export/",
  "dist/",
  "build/",
  "out/",
  "docs/",
  "doc/",
  ".ohmygame/",
  ".summer/",
  "node_modules/",
];

const UNUSED_HINT_FOLDERS = ["audition", "placeholder", "backup", "retired", "unused", "old", "archive_unused", "scratch"];

const GENERIC_SHORT_STEMS = new Set([
  "ad", "in", "out", "go", "ok", "up", "hit", "run", "end", "win", "pop", "tap",
  "ident", "intro", "outro", "loop", "menu", "idle", "wood", "fire", "wind", "door", "step", "rain", "snow", "bell", "click",
]);

interface SoundMetadataStore {
  version: 1;
  clips: Record<string, SoundMetadataOverride>;
}

interface LoudnessEntry {
  file?: string;
  dur_s?: number;
  peak_db?: number;
  rms_db?: number;
  autocorr?: number;
  sr?: number;
  issues?: string[];
}

interface VoiceManifestEntry {
  text?: string;
  seed?: string;
  mode?: string;
  exaggeration?: number;
  cfg_weight?: number;
  model?: string;
  provider?: string;
  person?: string;
  source?: string;
}

interface SidecarLineEntry {
  file?: string;
  fi?: string;
  en?: string;
  text?: string;
  subtitle?: string;
  title?: string;
  seconds?: number;
}

interface CreditRecord {
  title?: string;
  artist?: string;
  year?: string;
  archive?: string;
  license?: string;
  section?: string;
}

interface AudioCandidate {
  file: WorkspaceFile;
  rel: string;
  name: string;
  stem: string;
  folder: string;
  cueBase: string;
  isVoice: boolean;
  isEffort: boolean;
  voiceSpeaker?: string;
  isNonShipFolder: boolean;
}

export function stripAudioTakeSuffix(stem: string, folder: string): string {
  // Strip content hash suffix from built web audio cuts (e.g. effort-heavy_boot_1.2078bc49 -> effort-heavy_boot_1)
  const unhashed = stem.replace(/\.[0-9a-f]{8}$/i, "");
  const underscore = unhashed.match(/^(.+)_(\d{1,2})$/);
  if (underscore && underscore[1]) return underscore[1];
  if (folder === "effort" || folder.endsWith("/effort")) {
    const compact = unhashed.match(/^([a-z_]+?)(\d)$/);
    if (compact && compact[1]) return compact[1];
  }
  return unhashed;
}

function audioRelativePath(workspacePath: string): string {
  return workspacePath.replace(AUDIO_ROOT_PREFIX, "");
}

function soundFolderOf(rel: string): string {
  const parts = rel.split("/");
  return parts.length <= 1 ? "." : parts.slice(0, -1).join("/");
}

function isNonRuntimePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (NON_RUNTIME_PREFIXES.some((prefix) => lower.startsWith(prefix) || lower.includes(`/${prefix}`))) return true;
  if (lower.endsWith(".import") || lower.endsWith(".uid") || lower.endsWith(".audio.json") || lower.endsWith(".summer-asset.json")) return true;
  if (lower.endsWith("loudness_manifest.json") || lower.endsWith("voices/manifest.json") || lower.endsWith("weather.json")) return true;
  if (lower.endsWith("/audio.json") || lower === "audio.json" || (lower.includes("audio") && lower.endsWith("manifest.json"))) return true;
  if (lower.endsWith("catalog.json") || lower.endsWith("audio_catalog.json")) return true;
  if (lower.endsWith("package.json") || lower.endsWith("package-lock.json") || lower.endsWith("tsconfig.json")) return true;
  if (lower.includes(".test.") || lower.includes("_test.")) return true;
  return false;
}

function isGeneratorScriptPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const ext = path.posix.extname(lower);
  if (!GENERATOR_SCRIPT_EXTENSIONS.has(ext)) return false;
  if (lower.startsWith("tools/") || lower.includes("/tools/")) return true;
  const base = path.posix.basename(lower);
  return base.startsWith("make_") || base.startsWith("gen_") || base.startsWith("build_audio") || base.includes("audio_audit");
}

function normalizeOverride(value: unknown): SoundMetadataOverride | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const out: SoundMetadataOverride = {};
  if (typeof raw.usageIdea === "string" && raw.usageIdea.trim()) out.usageIdea = raw.usageIdea.trim();
  if (typeof raw.usageWhere === "string" && raw.usageWhere.trim()) out.usageWhere = raw.usageWhere.trim();
  if (raw.sourceKind === "model" || raw.sourceKind === "real_life" || raw.sourceKind === "synthesized" || raw.sourceKind === "unknown") {
    out.sourceKind = raw.sourceKind;
  }
  if (
    raw.realLifeType === "person" ||
    raw.realLifeType === "field_recording" ||
    raw.realLifeType === "archive" ||
    raw.realLifeType === "music_recording" ||
    raw.realLifeType === "other"
  ) {
    out.realLifeType = raw.realLifeType;
  }
  if (typeof raw.person === "string" && raw.person.trim()) out.person = raw.person.trim();
  if (typeof raw.modelOrTool === "string" && raw.modelOrTool.trim()) out.modelOrTool = raw.modelOrTool.trim();
  if (typeof raw.sourceDetail === "string" && raw.sourceDetail.trim()) out.sourceDetail = raw.sourceDetail.trim();
  if (typeof raw.license === "string" && raw.license.trim()) out.license = raw.license.trim();
  return Object.keys(out).length > 0 ? out : undefined;
}

export async function readSoundMetadata(workspacePath: string): Promise<Record<string, SoundMetadataOverride>> {
  try {
    const raw = await readFile(path.join(workspacePath, SOUND_METADATA_FILE), "utf8");
    const parsed = JSON.parse(raw) as Partial<SoundMetadataStore>;
    if (!parsed || parsed.version !== 1 || !parsed.clips || typeof parsed.clips !== "object") return {};
    const clips: Record<string, SoundMetadataOverride> = {};
    for (const [clipPath, entry] of Object.entries(parsed.clips)) {
      const clean = normalizeOverride(entry);
      if (clean) clips[clipPath] = clean;
    }
    return clips;
  } catch {
    return {};
  }
}

export async function writeSoundMetadata(
  workspacePath: string,
  clipPath: string,
  patch: SoundMetadataOverride,
): Promise<SoundMetadataOverride | undefined> {
  const existing = await readSoundMetadata(workspacePath);
  const current = existing[clipPath] ?? {};
  const merged: SoundMetadataOverride = { ...current };

  const assignOptional = <K extends keyof SoundMetadataOverride>(key: K) => {
    if (!(key in patch)) return;
    const val = patch[key];
    if (val === undefined || val === "") {
      delete merged[key];
    } else {
      merged[key] = val;
    }
  };

  assignOptional("usageIdea");
  assignOptional("usageWhere");
  assignOptional("sourceKind");
  assignOptional("realLifeType");
  assignOptional("person");
  assignOptional("modelOrTool");
  assignOptional("sourceDetail");
  assignOptional("license");

  const clean = normalizeOverride(merged);
  if (clean) existing[clipPath] = clean;
  else delete existing[clipPath];

  const destination = path.join(workspacePath, SOUND_METADATA_FILE);
  const directory = path.dirname(destination);
  try {
    await mkdir(directory, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stats = await lstat(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`Unsafe sound metadata path: ${directory}`);
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  const payload: SoundMetadataStore = { version: 1, clips: existing };
  try {
    await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return clean;
}

async function readTextBounded(absolutePath: string, maxBytes = MAX_TEXT_SCAN_BYTES): Promise<string | undefined> {
  try {
    const buf = await readFile(absolutePath);
    if (buf.length > maxBytes) return buf.subarray(0, maxBytes).toString("utf8");
    return buf.toString("utf8");
  } catch {
    return undefined;
  }
}

function parseCreditsMarkdown(content: string, dirRel: string): Map<string, CreditRecord> {
  const records = new Map<string, CreditRecord>();
  let currentSection = "";
  let sectionLicense: string | undefined;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("#")) {
      currentSection = line.replace(/^#+\s*/, "").trim();
      const lowerSec = currentSection.toLowerCase();
      if (lowerSec.includes("licence") || lowerSec.includes("license")) {
        sectionLicense = currentSection;
      } else if (lowerSec.includes("before") && lowerSec.includes("sold")) {
        sectionLicense = "Rights unchecked";
      } else {
        sectionLicense = undefined;
      }
      continue;
    }
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2) continue;
    const fileMatch = cells[0]?.match(/`?([A-Za-z0-9_./-]+\.(?:wav|mp3|ogg|flac|m4a|opus))`?/i);
    if (!fileMatch || !fileMatch[1]) continue;

    const fname = fileMatch[1];
    const key = fname.includes("/") ? fname : (dirRel && dirRel !== "." ? `${dirRel}/${fname}` : fname);
    const title = cells[1] && !/^[-:]+$/.test(cells[1]) ? cells[1].replace(/\*/g, "").trim() : undefined;
    const artist = cells[2] && !/^[-:]+$/.test(cells[2]) ? cells[2].replace(/\*/g, "").trim() : undefined;
    const year = cells[3] && !/^[-:]+$/.test(cells[3]) ? cells[3].trim() : undefined;
    const archive = cells[4] && !/^[-:]+$/.test(cells[4]) ? cells[4].trim() : undefined;

    let license = sectionLicense;
    const combined = `${artist ?? ""} ${year ?? ""} ${archive ?? ""}`.toLowerCase();
    if (combined.includes("cc0")) license = "CC0";
    else if (combined.includes("cc by")) license = "CC BY 4.0";
    else if (!license && (combined.includes("not checked") || combined.includes("doria.fi"))) license = "Archive rights unchecked";

    records.set(key, { title, artist, year, archive, license, section: currentSection || undefined });
  }
  return records;
}

function classifyCreditRecord(credit: CreditRecord): SoundSourceInfo {
  const artist = credit.artist ?? "";
  const lower = `${artist} ${credit.archive ?? ""} ${credit.section ?? ""}`.toLowerCase();
  const yearNum = credit.year ? Number(credit.year.match(/\b(18\d\d|19\d\d|20\d\d)\b/)?.[1]) : undefined;

  let realLifeType: SoundRealLifeType = "music_recording";
  if (lower.includes("doria.fi") || lower.includes("raita") || lower.includes("archive") || lower.includes("gramophone") || lower.includes("columbia") || lower.includes("victor") || (yearNum !== undefined && yearNum < 1980)) {
    realLifeType = "archive";
  } else if (lower.includes("field") || lower.includes("ylearkisto") || lower.includes("freesound")) {
    realLifeType = "field_recording";
  } else if (lower.includes("performer") || lower.includes("vocal")) {
    realLifeType = "person";
  }

  // Extract person / performer name before parenthetical or comma when present.
  let person: string | undefined;
  if (artist && !/^raita\b/i.test(artist)) {
    const head = artist.split(",")[0]?.replace(/\s*\([^)]*\)\s*/g, "").trim();
    if (head && head.length <= 60 && !/https?:\/\//i.test(head)) {
      person = head;
    }
  }

  const parts: string[] = [];
  if (artist) parts.push(artist);
  if (credit.year) parts.push(credit.year);
  if (credit.archive && !artist.includes(credit.archive)) parts.push(credit.archive);

  return {
    kind: "real_life",
    realLifeType,
    ...(person ? { person } : {}),
    ...(parts.length ? { detail: parts.join(" · ") } : {}),
    ...(credit.license ? { license: credit.license } : {}),
    detectedFrom: "credits",
  };
}

interface GeneratorProvenance {
  byRelPath: Map<string, SoundSourceInfo>;
  byStemPrefix: Array<{ folder: string; prefix: string; source: SoundSourceInfo }>;
  byFolder: Map<string, SoundSourceInfo>;
  voiceModelName?: string;
  voiceCloneBasePerson?: string;
}

function extractOwnerPersonFromText(text: string): string | undefined {
  // Matches patterns like "Jommi's Downloads", "Jommi's own voice", "from Jommi's voice", "REAL human Jommi"
  const m1 = text.match(/\b([A-Z][a-zäöå]{2,20})'s\s+(?:own\s+)?(?:voice|Downloads|recordings|real\s+|exhales|throat|spoken|6\s+morphed)/);
  if (m1?.[1] && !["Mac", "Apple", "Google", "Python", "Godot", "Player", "Character"].includes(m1[1])) return m1[1];
  const m2 = text.match(/\breal\s+human\s+([A-Z][a-zäöå]{2,20})\b/i);
  if (m2?.[1]) return m2[1];
  return undefined;
}

function scanGeneratorScripts(scripts: Array<{ path: string; content: string }>): GeneratorProvenance {
  const byRelPath = new Map<string, SoundSourceInfo>();
  const byStemPrefix: Array<{ folder: string; prefix: string; source: SoundSourceInfo }> = [];
  const byFolder = new Map<string, SoundSourceInfo>();
  let voiceModelName: string | undefined;
  let voiceCloneBasePerson: string | undefined;

  for (const script of scripts) {
    const baseName = path.posix.basename(script.path);
    const content = script.content;
    const lower = content.toLowerCase();

    // Detect Chatterbox / AI voice cloning tool across scripts
    if (lower.includes("chatterbox")) {
      voiceModelName = "Chatterbox TTS";
      const clonedPerson = extractOwnerPersonFromText(content);
      if (clonedPerson) voiceCloneBasePerson = clonedPerson;
    } else if (!voiceModelName && (lower.includes("elevenlabs") || lower.includes("xtts") || lower.includes("kokoro"))) {
      voiceModelName = lower.includes("elevenlabs") ? "ElevenLabs" : lower.includes("xtts") ? "XTTS" : "Kokoro TTS";
    }

    // Collect folder variables in this script: e.g. SFX_OUT = ... / "assets/audio/sfx", out = Path("assets/audio/effort")
    const varToFolder = new Map<string, string>();
    for (const match of content.matchAll(/\b([a-zA-Z][a-zA-Z0-9_]*)\s*=\s*[^\n]*?["']([^"']*assets\/audio\/[a-zA-Z0-9_/-]+)["']/g)) {
      const varName = match[1];
      const rawFolder = match[2];
      if (!varName || !rawFolder) continue;
      varToFolder.set(varName, rawFolder.replace(/^.*assets\/audio\//, "").replace(/\/$/, ""));
    }
    // Also resolve derived subfolder variables: e.g. shared = VOICE_OUT / "shared"
    for (const match of content.matchAll(/\b([a-zA-Z][a-zA-Z0-9_]*)\s*=\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\/\s*["']([a-zA-Z0-9_/-]+)["']/g)) {
      const childVar = match[1];
      const parentVar = match[2];
      const sub = match[3];
      const parentFolder = parentVar ? varToFolder.get(parentVar) : undefined;
      if (childVar && parentFolder && sub && !sub.includes(".")) {
        varToFolder.set(childVar, `${parentFolder}/${sub}`.replace(/\/$/, ""));
      }
    }

    // Check for macOS `say -v` TTS script
    const sayMatch = content.match(/\bsay["']?\s*,\s*["']-v["']|\bsay\s+-v\s+([A-Za-z0-9_-]+)/);
    const voiceConst = content.match(/\bVOICE\s*=\s*["']([^"']+)["']/)?.[1] ?? sayMatch?.[1];
    if (sayMatch) {
      const outFolder = varToFolder.get("OUT") ?? varToFolder.get("out");
      if (outFolder) {
        byFolder.set(outFolder, {
          kind: "model",
          modelOrTool: voiceConst ? `macOS TTS (${voiceConst})` : "macOS TTS (say)",
          detail: `Generated by ${baseName}`,
          detectedFrom: "generator_script",
        });
      }
      continue;
    }

    // Split Python scripts into top-level `def ...():` / `if __name__` blocks to classify per-section provenance
    const lines = content.split(/\r?\n/);
    interface Block {
      header: string;
      lines: string[];
    }
    const blocks: Block[] = [];
    let current: Block = { header: "", lines: [] };
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (/^(?:def\s+[a-zA-Z0-9_]+\s*\(|if\s+__name__\s*==)/.test(line)) {
        if (current.lines.length > 0) blocks.push(current);
        const prevComment = i > 0 && lines[i - 1]!.trim().startsWith("#") ? lines[i - 1]!.trim() : "";
        current = { header: `${prevComment}\n${line}`, lines: [line] };
      } else {
        current.lines.push(line);
      }
    }
    if (current.lines.length > 0) blocks.push(current);

    for (const block of blocks) {
      const blockText = `${block.header}\n${block.lines.join("\n")}`;
      const blockLower = blockText.toLowerCase();
      const person = extractOwnerPersonFromText(blockText);
      const isRealVoiceBlock = Boolean(person) && (
        blockLower.includes("voice notes") ||
        blockLower.includes("own voice") ||
        blockLower.includes("real human") ||
        blockLower.includes("downloads") ||
        blockLower.includes("creative_pack")
      );
      const isRealFieldBlock = !isRealVoiceBlock && (
        blockLower.includes("cc0") ||
        blockLower.includes("cc by") ||
        blockLower.includes("ylearkisto") ||
        blockLower.includes("freesound") ||
        blockLower.includes("field recording") ||
        blockLower.includes("real_sauna_pack")
      );
      const isSynthBlock = !isRealVoiceBlock && !isRealFieldBlock && (
        blockLower.includes("write_wav") ||
        blockLower.includes("save_wav") ||
        blockLower.includes("wave.open") ||
        blockLower.includes("math.sin") ||
        baseName.startsWith("make_")
      );

      if (!isRealVoiceBlock && !isRealFieldBlock && !isSynthBlock) continue;

      // Scan each line for output audio paths
      for (let li = 0; li < block.lines.length; li += 1) {
        const line = block.lines[li]!;
        // Match VAR / "file.wav" or var / f"prefix_0{i}.wav" or "sub/file.wav"
        const pathMatches = [
          ...line.matchAll(/\b([a-zA-Z][a-zA-Z0-9_]*)\s*\/\s*(f)?["']([^"']+\.(?:wav|mp3|ogg))["']/g),
        ];
        if (pathMatches.length === 0) continue;

        // Check nearby comment lines (up to 4 lines above) for specific license/person cues
        const nearby = block.lines.slice(Math.max(0, li - 4), li + 1).join("\n");
        const nearbyLower = nearby.toLowerCase();

        let source: SoundSourceInfo;
        if (isRealVoiceBlock) {
          source = {
            kind: "real_life",
            realLifeType: "person",
            ...(person ? { person } : {}),
            detail: person ? `Recorded by ${person} (processed in ${baseName})` : `Real voice recording (${baseName})`,
            detectedFrom: "generator_script",
          };
        } else if (isRealFieldBlock) {
          const isYle = nearbyLower.includes("yle") || nearbyLower.includes("vihta") || nearbyLower.includes("cc by");
          const isCc0 = nearbyLower.includes("cc0") || nearbyLower.includes("loyly") || nearbyLower.includes("steam");
          const license = isYle ? "CC BY 4.0 (YleArkisto)" : isCc0 ? "CC0" : "Field recording";
          source = {
            kind: "real_life",
            realLifeType: "field_recording",
            detail: `${license} · sliced in ${baseName}`,
            license,
            detectedFrom: "generator_script",
          };
        } else {
          source = {
            kind: "synthesized",
            modelOrTool: baseName,
            detail: `Procedurally synthesized by ${baseName}`,
            detectedFrom: "generator_script",
          };
        }

        for (const m of pathMatches) {
          const varName = m[1]!;
          const isFString = Boolean(m[2]);
          const target = m[3]!;
          const baseFolder = varToFolder.get(varName);
          if (!baseFolder) continue;

          if (!isFString && !target.includes("{")) {
            const rel = `${baseFolder}/${target}`.replace(/^\.\//, "");
            if (!byRelPath.has(rel) || source.kind === "real_life") {
              byRelPath.set(rel, source);
            }
          } else {
            // Template like `footstep_snow_0{take}.wav` or `out{i}.wav` or `shared/no_niin_0{i}.wav`
            const beforeBrace = target.split("{")[0] ?? "";
            if (!beforeBrace) continue;
            const fullBefore = `${baseFolder}/${beforeBrace}`;
            const slash = fullBefore.lastIndexOf("/");
            const folder = slash >= 0 ? fullBefore.slice(0, slash) : ".";
            const prefix = (slash >= 0 ? fullBefore.slice(slash + 1) : fullBefore).replace(/_0?$/, "");
            if (prefix.length >= 2) {
              byStemPrefix.push({ folder, prefix, source });
            }
          }
        }
      }
    }

    // Folder-level fallback for pure synthesis scripts like make_sfx.py / make_humppa.py / make_effort.py
    const outFolder = varToFolder.get("OUT") ?? varToFolder.get("out");
    if (outFolder && !byFolder.has(outFolder) && (lower.includes("math.sin") || lower.includes("from math import") || lower.includes("wave.open") || lower.includes("struct.pack"))) {
      byFolder.set(outFolder, {
        kind: "synthesized",
        modelOrTool: baseName,
        detail: `Procedurally synthesized by ${baseName}`,
        detectedFrom: "generator_script",
      });
    }
  }

  return { byRelPath, byStemPrefix, byFolder, voiceModelName, voiceCloneBasePerson };
}

function humanizeIdentifier(id: string): string {
  return id
    .replace(/^_+|_+$/g, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function detectEnclosingScope(lines: readonly string[], lineIndex: number): string | undefined {
  for (let i = lineIndex; i >= Math.max(0, lineIndex - 35); i -= 1) {
    const trimmed = lines[i]!.trim();
    const constMatch = trimmed.match(/^(?:export\s+)?const\s+([A-Z][A-Z0-9_]{2,})\b/);
    if (constMatch?.[1]) return constMatch[1];
    const funcMatch = trimmed.match(/^(?:func|function|async\s+function)\s+([a-zA-Z0-9_]+)\s*\(/);
    if (funcMatch?.[1]) return funcMatch[1];
    const methodMatch = trimmed.match(/^(?:async\s+)?([a-zA-Z0-9_]+)\s*\([^)]*\)\s*\{/);
    if (methodMatch?.[1] && !["if", "for", "while", "switch", "catch"].includes(methodMatch[1])) return methodMatch[1];
  }
  return undefined;
}

function extractNearbyMetadata(lines: readonly string[], lineIndex: number): { title?: string; subtitle?: string; zone?: string } {
  const selfLine = lines[lineIndex] ?? "";
  let title = selfLine.match(/["']title["']\s*:\s*["']([^"']+)["']/)?.[1];
  let subtitle = selfLine.match(/["']subtitle["']\s*:\s*["']([^"']+)["']/)?.[1];
  const zone = selfLine.match(/["']([a-z_]+)["']\s*:\s*\{\s*["']file["']\s*:/)?.[1];
  // Only check the preceding line when the current line is a continuation inside a multi-line object literal.
  if (!title && !subtitle && !selfLine.includes("{") && lineIndex > 0) {
    const prevLine = lines[lineIndex - 1] ?? "";
    if (!prevLine.includes('"path"') && !prevLine.includes("'path'") && !prevLine.trim().endsWith("},")) {
      title = prevLine.match(/["']title["']\s*:\s*["']([^"']+)["']/)?.[1];
      subtitle = prevLine.match(/["']subtitle["']\s*:\s*["']([^"']+)["']/)?.[1];
    }
  }
  return { title, subtitle, zone };
}

function isAudioCallLine(line: string): boolean {
  return /\b(?:_?play_sfx(?:_at)?|play_3d|play_voice(?:_3d)?|play_sound|playSound|playAudio|_sound|load|preload|Audio|AudioLoader|Howl|ROOM_LOOPS|STOVE_SHOTS|STOVE_LOOPS|ZONE_CUES|VOICE|has_cue|pick_stream|voiceCueFor|stepCue)\b|\.(?:play|voice|gear|kit|water|drink)\s*\(|\b(?:stream|clip|sfx|sound|cue|voice)\s*:?=/i.test(line);
}

/** Parses a cue-based CREDITS.md table (`| `cue_id` | what | from | licence | note |`) by cue ID. */
function parseCueCreditsTable(content: string): Map<string, SoundMetadataOverride> {
  const out = new Map<string, SoundMetadataOverride>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    const cueMatch = cells[0]?.match(/^`([a-z0-9_:/-]+)`$/i);
    if (!cueMatch?.[1]) continue;
    const cueId = cueMatch[1];
    const what = cells[1] ?? "";
    const from = cells[2] ?? "";
    const license = cells[3] ?? "";
    const note = cells[4] ?? "";
    const lowerFrom = `${from} ${license} ${note}`.toLowerCase();
    const sourceKind: SoundMetadataOverride["sourceKind"] =
      lowerFrom.includes("elevenlabs") || lowerFrom.includes("tts") || lowerFrom.includes("generated") ? "model"
        : lowerFrom.includes("cc0") || lowerFrom.includes("cc-by") || lowerFrom.includes("freesound") || lowerFrom.includes("archive") || lowerFrom.includes("bandcamp") || lowerFrom.includes("pixabay") || lowerFrom.includes("recording") ? "real_life"
          : undefined;
    const realLifeType: SoundMetadataOverride["realLifeType"] =
      lowerFrom.includes("freesound") || lowerFrom.includes("sauna recording") || lowerFrom.includes("ylearkisto") ? "field_recording"
        : lowerFrom.includes("archive") || lowerFrom.includes("doria.fi") ? "archive"
          : sourceKind === "real_life" ? "music_recording"
            : undefined;
    const isDescriptiveWhat = what && !/^(sfx|ui|effort|ambience|voice|radio-speech|radio-music)$/i.test(what);
    out.set(cueId, {
      ...(isDescriptiveWhat ? { usageIdea: what } : {}),
      ...(sourceKind ? { sourceKind } : {}),
      ...(realLifeType ? { realLifeType } : {}),
      ...(sourceKind === "model" ? { modelOrTool: from } : from ? { person: from } : {}),
      ...(license ? { license } : {}),
      ...(note ? { sourceDetail: note } : {}),
    });
  }
  return out;
}

/** Maps audition pilot row IDs (e.g. `heavy_boot_0`, `wicker_strain_1`, `can_drop`) to game cue IDs. */
function pilotRowCueId(rowId: string): string {
  const base = rowId.replace(/_\d+$/, "");
  if (base === "wicker_strain") return "effort:wicker";
  if (base === "wood_armful") return "effort:wood";
  if (base === "parka_cloth") return "effort:cloth";
  if (/^(heavy_boot|tired_exhale|smoke_cough|co_choke|cold_shiver|cold_hands|heat_exhale|beer_gulp|can_drop|coffee_sip)$/.test(base)) {
    return `effort:${base}`;
  }
  return base;
}

/** Finds monorepo root two levels up when workspace is a sub-app (e.g. `apps/jam`). */
async function findMonorepoRoot(workspacePath: string): Promise<string | undefined> {
  const candidate = path.resolve(workspacePath, "../..");
  if (candidate === workspacePath) return undefined;
  const raw = await readTextBounded(path.join(candidate, "package.json"), 16 * 1024);
  if (!raw) return undefined;
  try {
    const pkg = JSON.parse(raw) as { workspaces?: unknown };
    return Array.isArray(pkg.workspaces) || (pkg.workspaces && typeof pkg.workspaces === "object") ? candidate : undefined;
  } catch {
    return undefined;
  }
}

async function listDirTsFiles(rootDir: string, relDir: string, out: Array<{ absPath: string; displayPath: string }>): Promise<void> {
  let entries;
  try {
    entries = await readdir(path.join(rootDir, relDir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist" || entry.name === "tests" || entry.name === "test") continue;
    const childRel = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      await listDirTsFiles(rootDir, childRel, out);
    } else if (entry.isFile() && /\.(?:ts|tsx|js|mjs)$/i.test(entry.name) && !entry.name.includes(".test.")) {
      out.push({ absPath: path.join(rootDir, childRel), displayPath: childRel });
    }
  }
}

function formatWhereFromRefs(refs: readonly SoundCodeReference[]): string | undefined {
  if (refs.length === 0) return undefined;
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const label = ref.whereLabel ?? `${path.posix.basename(ref.file)}:${ref.line}`;
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
    if (labels.length >= 3) break;
  }
  const extra = refs.length > labels.length ? ` (+${refs.length - labels.length})` : "";
  return `${labels.join(" · ")}${extra}`;
}

function inferIdeaFromRefs(
  candidate: AudioCandidate,
  refs: readonly SoundCodeReference[],
  extractedTitle?: string,
  extractedSubtitle?: string,
  extractedZone?: string,
  credit?: CreditRecord,
  dialogueText?: string,
  workspacePrompt?: string,
): string | undefined {
  if (extractedTitle) {
    const isRadio = candidate.folder.startsWith("radio") || refs.some((r) => r.whereLabel?.toLowerCase().includes("radio"));
    return isRadio ? `Radio track: ${extractedTitle}` : extractedTitle;
  }
  if (extractedZone) {
    return `Room ambience loop for the ${extractedZone} area`;
  }
  if (extractedSubtitle) {
    if (candidate.folder.includes("weather")) return `Radio weather forecast: ${extractedSubtitle}`;
    if (candidate.folder.includes("ident")) return `Radio station ident: ${extractedSubtitle}`;
    if (candidate.folder.includes("ad")) return `Radio advert: ${extractedSubtitle}`;
    if (candidate.folder.includes("link")) return `Radio link bumper: ${extractedSubtitle}`;
    return extractedSubtitle;
  }
  if (candidate.isNonShipFolder && refs.length === 0) {
    return candidate.folder.includes("audition")
      ? "Audition candidate (not wired into the game)"
      : "Placeholder or retired clip (not wired into the game)";
  }
  if (candidate.isVoice && refs.length > 0) {
    const speaker = candidate.voiceSpeaker && candidate.voiceSpeaker !== "shared"
      ? humanizeIdentifier(candidate.voiceSpeaker)
      : "Shared customer";
    const trigger = humanizeIdentifier(candidate.cueBase);
    return `${speaker} voice cue (${trigger})`;
  }
  if (candidate.isEffort && refs.length > 0) {
    return `First-person player effort sound (${humanizeIdentifier(candidate.cueBase)})`;
  }
  if (credit?.title) {
    return `Archive / music clip: ${credit.title}`;
  }
  if (workspacePrompt) return workspacePrompt;
  if (dialogueText) return `Spoken line: "${dialogueText}"`;
  if (refs.length > 0) {
    const first = refs[0]!;
    if (first.whereLabel) return `Triggered in ${first.whereLabel}`;
  }
  return undefined;
}

export async function indexWorkspaceSounds(workspacePath: string): Promise<SoundLibraryIndex> {
  const files = await listWorkspaceFiles(workspacePath);
  const manualOverrides = await readSoundMetadata(workspacePath);

  const audioFiles = files.filter((file) => !file.directory && file.mediaType === "audio" && !file.path.startsWith("exports/"));
  if (audioFiles.length === 0) {
    return { clips: [], scannedRuntimeFiles: 0 };
  }

  const candidates: AudioCandidate[] = audioFiles.map((file) => {
    const rel = audioRelativePath(file.path);
    const name = file.path.split("/").at(-1) ?? file.path;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const folder = soundFolderOf(rel);
    const lowerRel = rel.toLowerCase();
    const isVoice = lowerRel.startsWith("voices/") || lowerRel.includes("/voices/");
    const isEffort = lowerRel.startsWith("effort/") || lowerRel.includes("/effort/");
    const voiceSpeaker = isVoice ? rel.replace(/^.*voices\//i, "").split("/")[0] : undefined;
    const isNonShipFolder = UNUSED_HINT_FOLDERS.some((hint) => folder.toLowerCase().includes(hint));
    return {
      file,
      rel,
      name,
      stem,
      folder,
      cueBase: stripAudioTakeSuffix(stem, folder),
      isVoice,
      isEffort,
      voiceSpeaker,
      isNonShipFolder,
    };
  });

  // 1. Read manifests, companion metadata, credits, and optional project catalog.
  const loudnessByRel = new Map<string, LoudnessEntry>();
  const voiceByRel = new Map<string, VoiceManifestEntry>();
  const sidecarLinesByRel = new Map<string, SidecarLineEntry>();
  const audioJsonByPath = new Map<string, { request?: Record<string, unknown>; metadata?: Record<string, unknown> }>();
  const summerAssetFolders = new Map<string, { tool?: string; files?: string[] }>();
  const creditsByRel = new Map<string, CreditRecord>();
  const catalogOverrides = new Map<string, SoundMetadataOverride>();
  const cueMetadataById = new Map<string, SoundMetadataOverride>();
  const cutCueIdByPath = new Map<string, string>();
  const cutInUsePaths = new Set<string>();

  const metaFiles = files.filter((f) => {
    if (f.directory) return false;
    const lower = f.path.toLowerCase();
    return (
      lower.endsWith("loudness_manifest.json") ||
      lower.endsWith("voices/manifest.json") ||
      lower.endsWith("/audio.json") ||
      lower === "audio.json" ||
      lower.endsWith(".audio.json") ||
      lower.endsWith(".summer-asset.json") ||
      lower.endsWith("weather.json") ||
      lower.endsWith("catalog.json") ||
      lower.endsWith("audio_catalog.json") ||
      (lower.includes("audio") && lower.endsWith("manifest.json")) ||
      (lower.includes("audio") && (lower.endsWith("credits.md") || lower.endsWith("licenses.md") || lower.includes("licenses_")))
    );
  });

  await Promise.all(metaFiles.map(async (file) => {
    const text = await readTextBounded(path.join(workspacePath, file.path));
    if (!text) return;
    const lower = file.path.toLowerCase();
    if (lower.endsWith(".md")) {
      const dirRel = soundFolderOf(audioRelativePath(file.path));
      for (const [k, rec] of parseCreditsMarkdown(text, dirRel)) {
        creditsByRel.set(k, rec);
      }
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (lower.endsWith("loudness_manifest.json") && parsed && typeof parsed === "object") {
      const entries = (parsed as { entries?: LoudnessEntry[] }).entries ?? [];
      for (const entry of entries) {
        if (entry.file) loudnessByRel.set(entry.file, entry);
      }
    } else if (lower.endsWith("voices/manifest.json") && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [rel, entry] of Object.entries(parsed as Record<string, VoiceManifestEntry>)) {
        voiceByRel.set(rel, entry);
      }
    } else if (lower.endsWith(".audio.json") && parsed && typeof parsed === "object") {
      audioJsonByPath.set(file.path.slice(0, -".audio.json".length), parsed as { request?: Record<string, unknown>; metadata?: Record<string, unknown> });
    } else if (lower.endsWith(".summer-asset.json") && parsed && typeof parsed === "object") {
      const folder = soundFolderOf(audioRelativePath(file.path));
      summerAssetFolders.set(folder, parsed as { tool?: string; files?: string[] });
    } else if (lower.endsWith("weather.json") && Array.isArray(parsed)) {
      const folder = soundFolderOf(audioRelativePath(file.path));
      for (const entry of parsed as SidecarLineEntry[]) {
        if (!entry?.file) continue;
        const key = folder && folder !== "." ? `${folder}/${entry.file}` : entry.file;
        sidecarLinesByRel.set(key, entry);
      }
    } else if ((lower.endsWith("/audio.json") || lower === "audio.json") && parsed && typeof parsed === "object" && "cues" in parsed) {
      // Built web cut manifest (e.g. public/audio/jam/audio.json) mapping hashed takes back to cue metadata.
      const cutDir = path.posix.dirname(file.path);
      const rawEdition = (parsed as { edition?: unknown }).edition;
      const edition = typeof rawEdition === "string" ? rawEdition : undefined;
      const cuesObj = (parsed as { cues?: Record<string, Record<string, unknown>> }).cues ?? {};
      for (const [cueId, cue] of Object.entries(cuesObj)) {
        if (!cue || typeof cue !== "object") continue;
        const bus = typeof cue.bus === "string" ? cue.bus : undefined;
        const category = typeof cue.category === "string" ? cue.category : undefined;
        const title = typeof cue.title === "string" ? cue.title : undefined;
        const textObj = cue.text && typeof cue.text === "object" ? (cue.text as { fi?: string | null; en?: string | null }) : undefined;
        const takes = Array.isArray(cue.takes) ? (cue.takes as Array<{ webm?: string; m4a?: string; durationS?: number }>) : [];
        const cleanCue = cueId.replace(/^[a-z_-]+:/, "").replaceAll("/", " · ");
        const idea = title
          ?? (textObj?.fi && textObj?.en ? `"${textObj.fi}" — ${textObj.en}` : textObj?.fi ?? textObj?.en)
          ?? `${humanizeIdentifier(cleanCue)}${category ? ` (${category})` : ""}`;
        const where = [edition ? `${edition} cut` : undefined, bus ? `${bus} bus` : undefined].filter(Boolean).join(" · ") || undefined;
        for (const take of takes) {
          for (const fname of [take.webm, take.m4a]) {
            if (!fname) continue;
            const full = cutDir && cutDir !== "." ? `${cutDir}/${fname}` : fname;
            cutInUsePaths.add(full);
            cutCueIdByPath.set(full, cueId);
            catalogOverrides.set(full, {
              usageIdea: idea,
              ...(where ? { usageWhere: where } : {}),
            });
            if (textObj?.fi || textObj?.en || typeof take.durationS === "number") {
              sidecarLinesByRel.set(audioRelativePath(full), {
                ...(textObj?.fi ? { fi: textObj.fi } : {}),
                ...(textObj?.en ? { en: textObj.en } : {}),
                ...(title ? { title } : {}),
                ...(typeof take.durationS === "number" ? { seconds: take.durationS } : {}),
              });
            }
          }
        }
      }
    } else if ((lower.endsWith("catalog.json") || lower.endsWith("audio_catalog.json")) && parsed && typeof parsed === "object") {
      if ("cues" in parsed && parsed.cues && typeof parsed.cues === "object") {
        // Master catalogue format ({ cues: { [id]: { files, category, bus, tier, lufs, peakDb, durationS, sampleRate, text, title, source } } })
        const cuesObj = (parsed as { cues: Record<string, Record<string, unknown>> }).cues;
        for (const cue of Object.values(cuesObj)) {
          if (!cue || typeof cue !== "object") continue;
          const filesList = Array.isArray(cue.files) ? (cue.files as string[]) : [];
          const bus = typeof cue.bus === "string" ? cue.bus : undefined;
          const tier = typeof cue.tier === "string" ? cue.tier : undefined;
          const title = typeof cue.title === "string" ? cue.title : undefined;
          const textObj = cue.text && typeof cue.text === "object" ? (cue.text as { fi?: string | null; en?: string | null }) : undefined;
          const src = cue.source && typeof cue.source === "object" ? (cue.source as Record<string, unknown>) : undefined;
          const srcKindRaw = typeof src?.kind === "string" ? src.kind : "";
          const sourceKind: SoundMetadataOverride["sourceKind"] =
            srcKindRaw === "generated-sfx" || srcKindRaw === "tts" || srcKindRaw === "store-asset" ? "model"
              : srcKindRaw === "recording" || srcKindRaw === "field-recording" ? "real_life"
                : srcKindRaw === "synthesized" ? "synthesized"
                  : undefined;
          const realLifeType: SoundMetadataOverride["realLifeType"] =
            srcKindRaw === "field-recording" ? "field_recording"
              : srcKindRaw === "recording" ? "person"
                : undefined;
          const where = [bus ? `${bus} bus` : undefined, tier && tier !== "unused" ? `${tier} tier` : undefined].filter(Boolean).join(" · ") || undefined;
          const idea = title
            ?? (textObj?.fi && textObj?.en ? `"${textObj.fi}" — ${textObj.en}` : textObj?.fi ?? textObj?.en);
          for (const rel of filesList) {
            if (typeof rel !== "string") continue;
            catalogOverrides.set(rel, {
              ...(idea ? { usageIdea: idea } : {}),
              ...(where ? { usageWhere: where } : {}),
              ...(sourceKind ? { sourceKind } : {}),
              ...(realLifeType ? { realLifeType } : {}),
              ...(typeof src?.tool === "string" && src.tool ? { modelOrTool: src.tool } : {}),
              ...(typeof src?.by === "string" && src.by ? { person: src.by } : {}),
              ...(typeof src?.note === "string" && src.note ? { sourceDetail: src.note } : {}),
              ...(typeof src?.license === "string" && src.license ? { license: src.license } : {}),
            });
            if (!loudnessByRel.has(rel) && (typeof cue.lufs === "number" || typeof cue.peakDb === "number" || typeof cue.durationS === "number")) {
              loudnessByRel.set(rel, {
                file: rel,
                ...(typeof cue.durationS === "number" ? { dur_s: cue.durationS } : {}),
                ...(typeof cue.peakDb === "number" ? { peak_db: cue.peakDb } : {}),
                ...(typeof cue.lufs === "number" ? { rms_db: cue.lufs } : {}),
                ...(typeof cue.sampleRate === "number" ? { sr: cue.sampleRate } : {}),
              });
            }
            if (textObj?.fi || textObj?.en || title) {
              sidecarLinesByRel.set(rel, {
                ...(textObj?.fi ? { fi: textObj.fi } : {}),
                ...(textObj?.en ? { en: textObj.en } : {}),
                ...(title ? { title } : {}),
              });
            }
          }
        }
      } else {
        const map = "clips" in (parsed as Record<string, unknown>) && typeof (parsed as { clips?: unknown }).clips === "object"
          ? (parsed as { clips: Record<string, unknown> }).clips
          : (parsed as Record<string, unknown>);
        for (const [key, val] of Object.entries(map)) {
          const clean = normalizeOverride(val);
          if (clean) catalogOverrides.set(key, clean);
        }
      }
    } else if (lower.includes("audio") && lower.endsWith("manifest.json") && parsed && typeof parsed === "object" && Array.isArray((parsed as { rows?: unknown }).rows)) {
      // Audition batch manifest (e.g. perf/audio-pilot/keeper/manifest.json) with human labels, scene groups, and prompts.
      const manifestDir = path.posix.dirname(file.path);
      const pilotRoot = manifestDir.includes("/") ? path.posix.dirname(manifestDir) : manifestDir;
      const rows = (parsed as { rows: Array<Record<string, unknown>> }).rows;
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const masteredRel = typeof row.masteredRel === "string" ? row.masteredRel : undefined;
        if (!masteredRel) continue;
        const resolved = masteredRel.startsWith("keeper/") || masteredRel.startsWith("mastered/") || masteredRel.startsWith("existing/")
          ? `${pilotRoot}/${masteredRel}`
          : `${manifestDir}/${masteredRel}`;
        const label = typeof row.label === "string" ? row.label.trim() : undefined;
        const groupName = typeof row.group === "string" ? row.group.trim() : undefined;
        const prompt = typeof row.prompt === "string" ? row.prompt.trim() : undefined;
        const stats = row.stats && typeof row.stats === "object" ? (row.stats as Record<string, unknown>) : undefined;
        const rowOverride: SoundMetadataOverride = {
          ...(label ? { usageIdea: label.replace(/\s*\(take \d+[^)]*\)\s*$/i, "").trim() } : {}),
          ...(groupName ? { usageWhere: `Audition · ${groupName}` } : {}),
          sourceKind: "model",
          modelOrTool: "ElevenLabs SFX v3",
          ...(prompt ? { sourceDetail: prompt } : {}),
        };
        catalogOverrides.set(resolved, {
          ...rowOverride,
          ...(label ? { usageIdea: label } : {}),
        });
        if (typeof row.id === "string") {
          const cid = pilotRowCueId(row.id);
          if (!cueMetadataById.has(cid)) cueMetadataById.set(cid, rowOverride);
        }
        if (stats) {
          const issues = row.gate === "CHECK" ? ["meter check"] : undefined;
          loudnessByRel.set(audioRelativePath(resolved), {
            file: audioRelativePath(resolved),
            ...(typeof stats.durationS === "number" ? { dur_s: stats.durationS } : {}),
            ...(typeof stats.truePeakDb === "number" ? { peak_db: stats.truePeakDb } : {}),
            ...(typeof stats.lufs === "number" ? { rms_db: stats.lufs } : {}),
            ...(issues ? { issues } : {}),
          });
        }
      }
    }
  }));

  // 1b. If this workspace is a monorepo sub-app (e.g. apps/jam), read shared audio credits,
  // audition manifests, and shared package source files from the monorepo root.
  const monorepoRoot = await findMonorepoRoot(workspacePath);
  const extraRuntimeFiles: Array<{ absPath: string; displayPath: string }> = [];
  if (monorepoRoot) {
    const sharedCredits = await readTextBounded(path.join(monorepoRoot, "packages/assets/public/audio/CREDITS.md"));
    if (sharedCredits) {
      for (const [cid, meta] of parseCueCreditsTable(sharedCredits)) {
        cueMetadataById.set(cid, { ...cueMetadataById.get(cid), ...meta });
      }
    }
    for (const relManifest of [
      "perf/audio-pilot/keeper/manifest.json",
      "perf/audio-pilot/sfx_batch/manifest.json",
      "perf/audio-pilot/manifest.json",
    ]) {
      const rawManifest = await readTextBounded(path.join(monorepoRoot, relManifest));
      if (!rawManifest) continue;
      try {
        const parsed = JSON.parse(rawManifest) as { rows?: Array<Record<string, unknown>>; sfx?: Array<Record<string, unknown>> };
        const rows = Array.isArray(parsed.rows) ? parsed.rows : Array.isArray(parsed.sfx) ? parsed.sfx : [];
        for (const row of rows) {
          if (!row || typeof row !== "object" || typeof row.id !== "string") continue;
          const cid = pilotRowCueId(row.id);
          const label = typeof row.label === "string" ? row.label.replace(/\s*\(take \d+[^)]*\)\s*$/i, "").trim() : undefined;
          const groupName = typeof row.group === "string" ? row.group.trim() : undefined;
          const prompt = typeof row.prompt === "string" ? row.prompt.trim() : undefined;
          const prev = cueMetadataById.get(cid) ?? {};
          cueMetadataById.set(cid, {
            ...prev,
            ...(label ? { usageIdea: groupName ? `${label} (${groupName})` : label } : {}),
            ...(prompt ? { sourceDetail: prompt } : {}),
            sourceKind: prev.sourceKind ?? "model",
            modelOrTool: prev.modelOrTool ?? "ElevenLabs SFX v3",
          });
        }
      } catch {
        // ignore malformed pilot manifest
      }
    }
    for (const pkgDir of ["packages/rules/src", "packages/engine/src", "packages/game-fp/src"]) {
      await listDirTsFiles(monorepoRoot, pkgDir, extraRuntimeFiles);
    }
  }

  // 2. Scan generator scripts (for provenance only — never treated as runtime usage!).
  const generatorFiles = files.filter((f) => !f.directory && isGeneratorScriptPath(f.path));
  const generatorScripts: Array<{ path: string; content: string }> = [];
  await Promise.all(generatorFiles.map(async (file) => {
    const content = await readTextBounded(path.join(workspacePath, file.path));
    if (content) generatorScripts.push({ path: file.path, content });
  }));
  const genProv = scanGeneratorScripts(generatorScripts);

  // 3. Scan runtime code/scene/config files for references.
  const runtimeFiles = files.filter((f) => {
    if (f.directory || f.mediaType) return false;
    if (isNonRuntimePath(f.path)) return false;
    return RUNTIME_EXTENSIONS.has(path.posix.extname(f.path).toLowerCase());
  });

  // Pre-build lookup tables for fast matching across runtime files
  const byExactPath = new Map<string, AudioCandidate[]>();
  const byRelPath = new Map<string, AudioCandidate[]>();
  const byCueKey = new Map<string, AudioCandidate[]>();
  const byVoiceKey = new Map<string, AudioCandidate[]>();
  const byEffortKey = new Map<string, AudioCandidate[]>();

  const addToMap = (map: Map<string, AudioCandidate[]>, key: string, item: AudioCandidate) => {
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };

  for (const c of candidates) {
    addToMap(byExactPath, c.file.path, c);
    addToMap(byRelPath, c.rel, c);
    const cutCueId = cutCueIdByPath.get(c.file.path);
    if (cutCueId) {
      addToMap(byCueKey, cutCueId, c);
      if (cutCueId.startsWith("effort:")) {
        addToMap(byEffortKey, cutCueId.slice("effort:".length), c);
      } else if (cutCueId.startsWith("voice:")) {
        const voiceStem = cutCueId.split("/").pop();
        if (voiceStem) addToMap(byVoiceKey, voiceStem, c);
      }
    }
    if (c.isVoice) {
      if (!c.isNonShipFolder) {
        addToMap(byVoiceKey, c.cueBase, c);
        if (c.stem !== c.cueBase) addToMap(byVoiceKey, c.stem, c);
      }
    } else if (c.isEffort) {
      addToMap(byEffortKey, c.cueBase, c);
      if (c.stem !== c.cueBase) addToMap(byEffortKey, c.stem, c);
    } else {
      addToMap(byCueKey, c.cueBase, c);
      if (c.stem !== c.cueBase) addToMap(byCueKey, c.stem, c);
    }
  }

  const refsByClip = new Map<string, SoundCodeReference[]>();
  const metaFromCodeByClip = new Map<string, { title?: string; subtitle?: string; zone?: string }>();

  const addRef = (clipPath: string, ref: SoundCodeReference, nearby?: { title?: string; subtitle?: string; zone?: string }) => {
    const list = refsByClip.get(clipPath) ?? [];
    if (!list.some((existing) => existing.file === ref.file && existing.line === ref.line)) {
      list.push(ref);
      refsByClip.set(clipPath, list);
    }
    if (nearby && (nearby.title || nearby.subtitle || nearby.zone)) {
      const prev = metaFromCodeByClip.get(clipPath) ?? {};
      metaFromCodeByClip.set(clipPath, {
        title: prev.title ?? nearby.title,
        subtitle: prev.subtitle ?? nearby.subtitle,
        zone: prev.zone ?? nearby.zone,
      });
    }
  };

  const allRuntimeSources: Array<{ absPath: string; displayPath: string }> = [
    ...runtimeFiles.map((file) => ({ absPath: path.join(workspacePath, file.path), displayPath: file.path })),
    ...extraRuntimeFiles,
  ];

  await Promise.all(allRuntimeSources.map(async (file) => {
    const content = await readTextBounded(file.absPath);
    if (!content) return;
    const lowerContent = content.toLowerCase();
    const mentionsVoiceSystem = lowerContent.includes("play_voice") || lowerContent.includes("voices/") || lowerContent.includes("voice_dir") || lowerContent.includes("voicecuefor") || lowerContent.includes("voice:");
    const mentionsEffortSystem = lowerContent.includes("assets/audio/effort") || lowerContent.includes("effort/") || lowerContent.includes("effort:") || file.displayPath.endsWith("/effort.ts");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i]!;
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

      const stringLiterals = [...rawLine.matchAll(/(?:"([^"\n]{1,260})"|'([^'\n]{1,260})')/g)]
        .map((m) => (m[1] ?? m[2] ?? "").trim())
        .filter(Boolean);
      if (stringLiterals.length === 0) continue;

      const audioLine = isAudioCallLine(rawLine);
      let scopeCache: string | undefined | null = null;
      const getWhereLabel = (): string => {
        if (scopeCache === null) scopeCache = detectEnclosingScope(lines, i);
        const base = path.posix.basename(file.displayPath);
        return scopeCache ? `${base} · ${scopeCache}` : base;
      };

      const nearby = extractNearbyMetadata(lines, i);

      for (const lit of stringLiterals) {
        // 1. Exact workspace or audio-relative path match
        const normalizedLit = lit.replace(/^res:\/\//, "").replace(/^\.?\//, "");
        const exactMatches = byExactPath.get(normalizedLit) ?? byRelPath.get(normalizedLit);
        if (exactMatches) {
          for (const c of exactMatches) {
            addRef(c.file.path, {
              file: file.displayPath,
              line: i + 1,
              context: trimmed.slice(0, 140),
              whereLabel: getWhereLabel(),
              matchKind: "exact_path",
            }, nearby);
          }
          continue;
        }

        // Skip strings that look like paths/sentences/URLs for stem matching (keep `effort:` and `voice:` cue IDs)
        const isCueIdLit = /^(?:effort|voice|radio):/.test(lit);
        if ((!isCueIdLit && lit.includes("/")) || lit.includes(" ") || lit.length > 64) continue;

        // 2. Effort keys (only in files referencing effort audio system)
        if (mentionsEffortSystem && audioLine) {
          const effortMatches = byEffortKey.get(lit);
          if (effortMatches) {
            for (const c of effortMatches) {
              addRef(c.file.path, {
                file: file.displayPath,
                line: i + 1,
                context: trimmed.slice(0, 140),
                whereLabel: getWhereLabel(),
                matchKind: "effort_key",
              }, nearby);
            }
          }
        }

        // 3. Voice cue keys (only in files referencing voice playback)
        if (mentionsVoiceSystem && audioLine) {
          const voiceMatches = byVoiceKey.get(lit);
          if (voiceMatches) {
            for (const c of voiceMatches) {
              addRef(c.file.path, {
                file: file.displayPath,
                line: i + 1,
                context: trimmed.slice(0, 140),
                whereLabel: getWhereLabel(),
                matchKind: "voice_key",
              }, nearby);
            }
          }
        }

        // 4. SFX / general cue keys
        const cueMatches = byCueKey.get(lit);
        if (cueMatches) {
          const isShortOrGeneric = lit.length <= 3 || GENERIC_SHORT_STEMS.has(lit.toLowerCase());
          if (!isShortOrGeneric || audioLine) {
            const scope = scopeCache === null ? (scopeCache = detectEnclosingScope(lines, i)) : scopeCache;
            if (scope && /smoke_test|self_test/i.test(scope)) continue;
            for (const c of cueMatches) {
              if (c.isNonShipFolder) continue;
              addRef(c.file.path, {
                file: file.displayPath,
                line: i + 1,
                context: trimmed.slice(0, 140),
                whereLabel: getWhereLabel(),
                matchKind: "cue_key",
              }, nearby);
            }
          }
        }
      }
    }
  }));

  // 4. Assemble SoundClipAnalysis for each audio file
  const clips: SoundClipAnalysis[] = candidates.map((c) => {
    const manual = manualOverrides[c.file.path] ?? manualOverrides[c.rel];
    const cutCueId = cutCueIdByPath.get(c.file.path);
    const cueMeta = cutCueId ? cueMetadataById.get(cutCueId) : undefined;
    const rawCatalog = catalogOverrides.get(c.file.path) ?? catalogOverrides.get(c.rel);
    const catalog: SoundMetadataOverride | undefined =
      rawCatalog || cueMeta
        ? { ...rawCatalog, ...cueMeta, ...(rawCatalog?.usageWhere ? { usageWhere: rawCatalog.usageWhere } : {}) }
        : undefined;
    const override: SoundMetadataOverride | undefined = catalog || manual ? { ...catalog, ...manual } : undefined;

    const meter = loudnessByRel.get(c.rel);
    const voice = voiceByRel.get(c.rel);
    const sidecarLine = sidecarLinesByRel.get(c.rel);
    const audioJson = audioJsonByPath.get(c.file.path) ?? audioJsonByPath.get(c.file.path.replace(/\.[^.]+$/, ""));
    const summerAsset = summerAssetFolders.get(c.folder);
    const credit = creditsByRel.get(c.rel) ?? creditsByRel.get(c.name);
    const refs = (refsByClip.get(c.file.path) ?? []).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    const codeMeta = metaFromCodeByClip.get(c.file.path);

    // Resolve provenance (source) in priority order
    let source = resolveSource(c, override, manual !== undefined, audioJson, summerAsset, voice, credit, genProv);

    const dialogueText = voice?.text ?? sidecarLine?.fi ?? sidecarLine?.text;
    const subtitle = sidecarLine?.en ?? sidecarLine?.subtitle ?? codeMeta?.subtitle;
    const durationSec = meter?.dur_s ?? sidecarLine?.seconds ?? (
      typeof audioJson?.metadata?.durationMs === "number" ? audioJson.metadata.durationMs / 1000 : undefined
    );
    const sampleRate = meter?.sr ?? (typeof audioJson?.metadata?.sampleRate === "number" ? audioJson.metadata.sampleRate : undefined);

    const autoWhere = formatWhereFromRefs(refs);
    const autoIdea = inferIdeaFromRefs(
      c,
      refs,
      codeMeta?.title ?? sidecarLine?.title,
      subtitle,
      codeMeta?.zone,
      credit,
      dialogueText,
      c.file.prompt ?? (typeof audioJson?.request?.prompt === "string" ? audioJson.request.prompt : undefined),
    );

    return {
      path: c.file.path,
      usageStatus: refs.length > 0 || cutInUsePaths.has(c.file.path) ? "in_use" : "unused",
      references: refs,
      usageWhere: manual?.usageWhere ?? autoWhere ?? catalog?.usageWhere,
      usageIdea: manual?.usageIdea ?? catalog?.usageIdea ?? autoIdea,
      source,
      ...(dialogueText ? { dialogueText } : {}),
      ...(subtitle ? { subtitle } : {}),
      ...(voice?.seed ? { voiceSeed: voice.seed } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(meter?.peak_db !== undefined ? { peakDb: meter.peak_db } : {}),
      ...(meter?.rms_db !== undefined ? { rmsDb: meter.rms_db } : {}),
      ...(meter?.autocorr !== undefined ? { autocorr: meter.autocorr } : {}),
      ...(sampleRate !== undefined ? { sampleRate } : {}),
      ...(meter?.issues?.length ? { issues: meter.issues } : {}),
      ...(manual ? { hasOverride: true } : {}),
    };
  });

  return {
    clips,
    scannedRuntimeFiles: runtimeFiles.length,
  };
}

function resolveSource(
  c: AudioCandidate,
  override: SoundMetadataOverride | undefined,
  hasManualOverride: boolean,
  audioJson: { request?: Record<string, unknown>; metadata?: Record<string, unknown> } | undefined,
  summerAsset: { tool?: string; files?: string[] } | undefined,
  voice: VoiceManifestEntry | undefined,
  credit: CreditRecord | undefined,
  genProv: GeneratorProvenance,
): SoundSourceInfo {
  // Base auto-detected source
  let auto: SoundSourceInfo | undefined;

  // 1. Companion .audio.json written by Manfred audio generation
  if (audioJson?.request) {
    const modelObj = audioJson.request.model as { provider?: string; model?: string } | undefined;
    const modelOrTool = [modelObj?.provider, modelObj?.model].filter(Boolean).join(" / ") || "AI Audio Model";
    const voiceId = typeof audioJson.request.voiceId === "string" ? audioJson.request.voiceId : undefined;
    auto = {
      kind: "model",
      modelOrTool,
      ...(voiceId ? { detail: `Voice ID: ${voiceId}` } : {}),
      detectedFrom: "audio_json",
    };
  }

  // 2. .summer-asset.json (generateAudio tool)
  if (!auto && summerAsset?.tool) {
    auto = {
      kind: "model",
      modelOrTool: summerAsset.tool === "generateAudio" ? "AI Audio (generateAudio)" : summerAsset.tool,
      detail: "Generated via audio tool",
      detectedFrom: "summer_asset",
    };
  }

  // 3. Credits markdown table (real-life archives, artists, CC0 / CC BY field recordings)
  if (!auto && credit) {
    auto = classifyCreditRecord(credit);
  }

  // 4. Voice TTS manifest (Chatterbox / voice clone / TTS model)
  if (!auto && voice) {
    const modelOrTool = voice.model ?? voice.provider ?? genProv.voiceModelName ?? "AI Voice Model";
    const clonedFromPerson = voice.person ?? genProv.voiceCloneBasePerson;
    const seedNote = voice.seed ? `seed: ${voice.seed}` : undefined;
    const detailParts: string[] = [];
    if (clonedFromPerson) detailParts.push(`cloned from ${clonedFromPerson}`);
    if (seedNote) detailParts.push(seedNote);
    auto = {
      kind: "model",
      modelOrTool,
      ...(clonedFromPerson ? { person: clonedFromPerson } : {}),
      ...(detailParts.length ? { detail: detailParts.join(" · ") } : {}),
      detectedFrom: "voice_manifest",
    };
  }

  // 5. Generator script provenance (exact path -> stem prefix -> folder)
  if (!auto) {
    auto = genProv.byRelPath.get(c.rel);
  }
  if (!auto) {
    // Prefer real_life matches over synthesized when both exist (e.g. build_audio_packs.py overrides make_sfx.py)
    const prefixMatches = genProv.byStemPrefix.filter((entry) =>
      entry.folder === c.folder && (c.stem.startsWith(entry.prefix) || c.cueBase === entry.prefix),
    );
    auto = prefixMatches.find((m) => m.source.kind === "real_life")?.source ?? prefixMatches[0]?.source;
  }
  if (!auto) {
    auto = genProv.byFolder.get(c.folder);
  }

  // 6. Manfred workspace asset origin metadata (.ohmygame/assets.json)
  if (!auto && c.file.origin === "generated") {
    auto = {
      kind: "model",
      modelOrTool: "AI Audio Generator",
      ...(c.file.prompt ? { detail: c.file.prompt } : {}),
      detectedFrom: "workspace_meta",
    };
  }

  const base: SoundSourceInfo = auto ?? {
    kind: "unknown",
    ...(c.file.origin === "uploaded" ? { detail: "Uploaded file — set whether AI model or real life" } : {}),
    detectedFrom: "unknown",
  };

  if (!override || (!override.sourceKind && !override.realLifeType && !override.person && !override.modelOrTool && !override.sourceDetail && !override.license)) {
    return base;
  }

  const kind: SoundSourceKind = override.sourceKind ?? base.kind;
  return {
    kind,
    ...(override.realLifeType ?? (kind === "real_life" ? base.realLifeType : undefined) ? { realLifeType: override.realLifeType ?? base.realLifeType } : {}),
    ...(override.person ?? base.person ? { person: override.person ?? base.person } : {}),
    ...(override.modelOrTool ?? base.modelOrTool ? { modelOrTool: override.modelOrTool ?? base.modelOrTool } : {}),
    ...(override.sourceDetail ?? base.detail ? { detail: override.sourceDetail ?? base.detail } : {}),
    ...(override.license ?? base.license ? { license: override.license ?? base.license } : {}),
    detectedFrom: hasManualOverride ? "manual" : "catalog",
  };
}
