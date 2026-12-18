export type SoundUsageStatus = "in_use" | "unused";

export type SoundSourceKind = "model" | "real_life" | "synthesized" | "unknown";

export type SoundRealLifeType =
  | "person"
  | "field_recording"
  | "archive"
  | "music_recording"
  | "other";

export interface SoundCodeReference {
  /** Workspace-relative path of the script/scene/config referencing this sound. */
  file: string;
  /** 1-based line number in `file`. */
  line: number;
  /** Short trimmed snippet of the referencing line. */
  context: string;
  /** Readable label for the place/system where it is referenced (e.g. "audio_manager.gd", "Radio Korpi"). */
  whereLabel?: string;
  /** How the reference matched the clip. */
  matchKind: "exact_path" | "cue_key" | "voice_key" | "effort_key";
}

export interface SoundSourceInfo {
  /** High-level provenance: AI model, real-life recording, procedural synth, or unknown. */
  kind: SoundSourceKind;
  /** More specific kind when `kind === "real_life"` (e.g. a real person, field recording, archive). */
  realLifeType?: SoundRealLifeType;
  /** Person's name if recorded by/of a real person or voice-cloned from a real person. */
  person?: string;
  /** AI model, voice engine, or generator tool name (e.g. "Chatterbox TTS", "ElevenLabs", "make_sfx.py"). */
  modelOrTool?: string;
  /** Short readable detail (e.g. "Cloned from Jommi", "Willy Larsen, Columbia 1925 (Raita archive)"). */
  detail?: string;
  /** License / rights note if present (e.g. "CC0", "CC BY 4.0", "Rights unchecked"). */
  license?: string;
  /** Where this source classification came from. */
  detectedFrom: "manual" | "catalog" | "audio_json" | "summer_asset" | "voice_manifest" | "credits" | "workspace_meta" | "generator_script" | "unknown";
}

export interface SoundMetadataOverride {
  /** Current idea for how this clip is (or will be) used in the game. */
  usageIdea?: string;
  /** Where in the game this clip is used or planned to be used. */
  usageWhere?: string;
  /** Manual source classification override. */
  sourceKind?: SoundSourceKind;
  realLifeType?: SoundRealLifeType;
  person?: string;
  modelOrTool?: string;
  sourceDetail?: string;
  license?: string;
}

export interface SoundClipAnalysis {
  /** Workspace-relative path (e.g. "assets/audio/sfx/footstep_snow_01.wav"). */
  path: string;
  /** Whether runtime game code/scenes currently reference this clip or its take bag. */
  usageStatus: SoundUsageStatus;
  /** Exact runtime code/scene references found for this clip. */
  references: SoundCodeReference[];
  /** Readable summary of where the clip is used or planned to be used. */
  usageWhere?: string;
  /** Current idea / role for this clip in the game. */
  usageIdea?: string;
  /** Provenance: AI model, real life (person / archive / field recording), synthesized, or unknown. */
  source: SoundSourceInfo;
  /** Optional subtitle or spoken line found from manifests/code. */
  dialogueText?: string;
  /** Optional English translation or subtitle alongside dialogue. */
  subtitle?: string;
  /** Optional voice seed / speaker tag. */
  voiceSeed?: string;
  /** Loudness / metering info when present in a loudness manifest. */
  durationSec?: number;
  peakDb?: number;
  rmsDb?: number;
  autocorr?: number;
  sampleRate?: number;
  issues?: string[];
  /** Whether the user/project saved manual overrides for this clip. */
  hasOverride?: boolean;
}

export interface SoundLibraryIndex {
  clips: SoundClipAnalysis[];
  scannedRuntimeFiles: number;
}
