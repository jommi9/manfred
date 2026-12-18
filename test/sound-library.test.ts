import { describe, expect, it } from "vitest";
import type { WorkspaceFile } from "../src/shared/contracts.js";
import type { SoundLibraryIndex } from "../src/shared/sound-library.js";
import {
  buildSoundFeedbackPrompt,
  buildSoundItems,
  filterSoundItems,
  formatSourceSummary,
  groupSoundCues,
  pickShuffledTake,
  stripTakeSuffix,
} from "../src/renderer/sound-library-model.js";
import {
  buildAuditionActionPrompt,
  buildExplainContextPrompt,
  buildShuffleBagSequence,
  computeAuditionProgress,
  computeWaveformPeaks,
  describeSoundContext,
  filterAuditionGroups,
  groupByAuditionFamily,
  nextAuditionGroupId,
  pickAmbientBeds,
  pickDefaultCompareItem,
  placeholderWaveform,
} from "../src/renderer/sound-audition-model.js";

const SAMPLE_FILES: WorkspaceFile[] = [
  { path: "assets/audio/sfx/footstep_snow_01.wav", size: 14000, mediaType: "audio" },
  { path: "assets/audio/sfx/footstep_snow_02.wav", size: 14500, mediaType: "audio" },
  { path: "assets/audio/sfx/amb_steam_loop.wav", size: 1200000, mediaType: "audio" },
  { path: "assets/audio/voices/tauno/hyvat_loylyt_01.wav", size: 88000, mediaType: "audio" },
  { path: "assets/audio/voices/radio_audition/ident_chatterbox.wav", size: 95000, mediaType: "audio" },
  { path: "assets/audio/effort/out0.wav", size: 32000, mediaType: "audio" },
  { path: "assets/audio/effort/out1.wav", size: 33000, mediaType: "audio" },
  { path: "scripts/game.gd", size: 22000 },
];

const SAMPLE_INDEX: SoundLibraryIndex = {
  scannedRuntimeFiles: 5,
  clips: [
    {
      path: "assets/audio/sfx/amb_steam_loop.wav",
      usageStatus: "in_use",
      references: [{ file: "scripts/audio_manager.gd", line: 22, context: '"steam": {"file": "amb_steam_loop"}', whereLabel: "audio_manager.gd · ROOM_LOOPS", matchKind: "cue_key" }],
      usageWhere: "audio_manager.gd · ROOM_LOOPS",
      usageIdea: "Room ambience loop for the steam area",
      source: { kind: "real_life", realLifeType: "field_recording", detail: "CC0 sauna steam", license: "CC0", detectedFrom: "generator_script" },
      durationSec: 28.0,
      peakDb: -12.0,
      rmsDb: -28.0,
      autocorr: 0.12,
    },
    {
      path: "assets/audio/voices/tauno/hyvat_loylyt_01.wav",
      usageStatus: "in_use",
      references: [{ file: "scripts/customer.gd", line: 268, context: 'clip = "hyvat_loylyt"', whereLabel: "customer.gd · _speak_for_bubble", matchKind: "voice_key" }],
      usageWhere: "customer.gd · _speak_for_bubble",
      usageIdea: "Tauno voice cue (Hyvat Loylyt)",
      dialogueText: "Hyvät löylyt.",
      voiceSeed: "tauno",
      source: { kind: "model", modelOrTool: "Chatterbox TTS", person: "Jommi", detail: "cloned from Jommi · seed: tauno", detectedFrom: "voice_manifest" },
      durationSec: 1.4,
      peakDb: -1.5,
      rmsDb: -18.0,
    },
    {
      path: "assets/audio/voices/radio_audition/ident_chatterbox.wav",
      usageStatus: "unused",
      references: [],
      usageIdea: "Audition candidate (not wired into the game)",
      dialogueText: "Radio Korpi.",
      source: { kind: "model", modelOrTool: "Chatterbox TTS", person: "Jommi", detail: "cloned from Jommi · seed: radio", detectedFrom: "voice_manifest" },
    },
    {
      path: "assets/audio/effort/out0.wav",
      usageStatus: "in_use",
      references: [{ file: "scripts/effort_audio.gd", line: 85, context: '_sound("in" if _inhale else "out", ...)', whereLabel: "effort_audio.gd · tick", matchKind: "effort_key" }],
      usageWhere: "effort_audio.gd · tick",
      usageIdea: "First-person player effort sound (Out)",
      source: { kind: "real_life", realLifeType: "person", person: "Jommi", detail: "Recorded by Jommi", detectedFrom: "generator_script" },
    },
  ],
};

describe("sound-library-model", () => {
  it("extracts audio files, merges daemon usage/source analysis, and detects loops", () => {
    const items = buildSoundItems(SAMPLE_FILES, undefined, undefined, SAMPLE_INDEX);

    expect(items).toHaveLength(7);
    const loop = items.find((item) => item.name === "amb_steam_loop.wav");
    expect(loop?.isLoop).toBe(true);
    expect(loop?.usageStatus).toBe("in_use");
    expect(loop?.usageIdea).toBe("Room ambience loop for the steam area");
    expect(loop?.source.kind).toBe("real_life");
    expect(loop?.source.realLifeType).toBe("field_recording");
    expect(loop?.durationSec).toBe(28.0);
    expect(loop?.autocorr).toBe(0.12);

    const tauno = items.find((item) => item.name === "hyvat_loylyt_01.wav");
    expect(tauno?.category).toBe("voices");
    expect(tauno?.usageStatus).toBe("in_use");
    expect(tauno?.source.kind).toBe("model");
    expect(tauno?.source.person).toBe("Jommi");
    expect(tauno?.dialogueText).toBe("Hyvät löylyt.");
    expect(tauno?.voiceSeed).toBe("tauno");

    const audition = items.find((item) => item.name === "ident_chatterbox.wav");
    expect(audition?.usageStatus).toBe("unused");
    expect(audition?.usageIdea).toContain("Audition");

    const exhale = items.find((item) => item.name === "out0.wav");
    expect(exhale?.source.kind).toBe("real_life");
    expect(exhale?.source.realLifeType).toBe("person");
    expect(exhale?.source.person).toBe("Jommi");
    expect(formatSourceSummary(exhale!.source)).toContain("Person: Jommi");
  });

  it("groups multi-take SFX and effort bags and avoids repeating the previous take on shuffle", () => {
    expect(stripTakeSuffix("footstep_snow_03", "sfx")).toBe("footstep_snow");
    expect(stripTakeSuffix("out2", "effort")).toBe("out");

    const items = buildSoundItems(SAMPLE_FILES, undefined, undefined, SAMPLE_INDEX);
    const groups = groupSoundCues(items);
    const snowGroup = groups.find((group) => group.cueBase === "footstep_snow");
    const effortGroup = groups.find((group) => group.cueBase === "out");

    expect(snowGroup?.takes).toHaveLength(2);
    expect(effortGroup?.takes).toHaveLength(2);
    expect(effortGroup?.usageStatus).toBe("in_use");

    const picked = pickShuffledTake(snowGroup!.takes, snowGroup!.takes[0]!.path, () => 0);
    expect(picked?.path).toBe(snowGroup!.takes[1]!.path);
  });

  it("filters by usage status, source kind, category, review status, and search query, and includes usage/source in feedback prompts", () => {
    const items = buildSoundItems(SAMPLE_FILES, undefined, undefined, SAMPLE_INDEX);
    const reviews = {
      "assets/audio/voices/tauno/hyvat_loylyt_01.wav": { status: "redo" as const, note: "Make it grumpier" },
    };

    expect(filterSoundItems(items, "all", "all", "", reviews, "in_use", "all")).toHaveLength(3);
    expect(filterSoundItems(items, "all", "all", "", reviews, "unused", "all")).toHaveLength(4);
    expect(filterSoundItems(items, "all", "all", "", reviews, "all", "real_life")).toHaveLength(2);
    expect(filterSoundItems(items, "all", "all", "", reviews, "all", "model")).toHaveLength(2);
    expect(filterSoundItems(items, "all", "all", "Jommi", reviews)).toHaveLength(3);
    expect(filterSoundItems(items, "redo", "all", "", reviews)).toHaveLength(1);
    expect(filterSoundItems(items, "all", "all", "löylyt", reviews)).toHaveLength(1);
    expect(filterSoundItems(items, "loops", "all", "", reviews)).toHaveLength(1);

    const prompt = buildSoundFeedbackPrompt([items.find((i) => i.name === "hyvat_loylyt_01.wav")!], reviews);
    expect(prompt).toContain("assets/audio/voices/tauno/hyvat_loylyt_01.wav");
    expect(prompt).toContain("[IN USE]");
    expect(prompt).toContain("[REDO]");
    expect(prompt).toContain("source: model");
    expect(prompt).toContain("Make it grumpier");
  });
});

describe("sound-audition-model", () => {
  it("tracks audition progress, filters cue groups, and groups cues by family", () => {
    const items = buildSoundItems(SAMPLE_FILES, undefined, undefined, SAMPLE_INDEX);
    const groups = groupSoundCues(items);
    const reviews = {
      "assets/audio/effort/out0.wav": { status: "keep" as const },
      "assets/audio/effort/out1.wav": { status: "keep" as const },
      "assets/audio/voices/tauno/hyvat_loylyt_01.wav": { status: "redo" as const, note: "drier tone" },
    };

    const progress = computeAuditionProgress(items, reviews);
    expect(progress.total).toBe(7);
    expect(progress.keep).toBe(2);
    expect(progress.redo).toBe(1);
    expect(progress.heard).toBe(3);
    expect(progress.unheard).toBe(4);

    expect(filterAuditionGroups(groups, reviews, "redo", "")).toHaveLength(1);
    expect(filterAuditionGroups(groups, reviews, "keep", "")).toHaveLength(1);
    expect(filterAuditionGroups(groups, reviews, "unheard", "").every((g) => g.cueBase !== "out")).toBe(true);
    expect(filterAuditionGroups(groups, reviews, "all", "drier")).toHaveLength(1);

    const families = groupByAuditionFamily(groups);
    expect(families.some((section) => section.id === "effort")).toBe(true);
    expect(families.some((section) => section.id === "sfx")).toBe(true);
  });

  it("matches backup/reference clips first for A/B compare, detects ambient beds, and builds non-repeating shuffle sequences", () => {
    const files: WorkspaceFile[] = [
      ...SAMPLE_FILES,
      { path: "perf/audio-pilot/backup_old_sfx/effort/out0.wav", size: 12000, mediaType: "audio" },
    ];
    const items = buildSoundItems(files, undefined, undefined, SAMPLE_INDEX);
    const groups = groupSoundCues(items);
    const outGroup = groups.find((g) => g.id === "effort/out")!;
    const outTake = outGroup.takes[0]!;

    const refMatch = pickDefaultCompareItem(outTake, outGroup, items);
    expect(refMatch?.path).toBe("perf/audio-pilot/backup_old_sfx/effort/out0.wav");

    const snowGroup = groups.find((g) => g.cueBase === "footstep_snow")!;
    const siblingMatch = pickDefaultCompareItem(snowGroup.takes[0]!, snowGroup, items);
    expect(siblingMatch?.path).toBe(snowGroup.takes[1]!.path);

    const beds = pickAmbientBeds(items);
    expect(beds.map((b) => b.name)).toEqual(["amb_steam_loop.wav"]);

    const seq = buildShuffleBagSequence(snowGroup.takes, 4, () => 0.25);
    expect(seq).toHaveLength(4);
    for (let i = 1; i < seq.length; i += 1) {
      expect(seq[i]!.take.path).not.toBe(seq[i - 1]!.take.path);
    }
    for (const step of seq) {
      expect(step.playbackRate).toBeGreaterThanOrEqual(0.95);
      expect(step.playbackRate).toBeLessThanOrEqual(1.05);
    }

    const nextId = nextAuditionGroupId(groups, outGroup.id, {
      "assets/audio/effort/out0.wav": { status: "keep" },
      "assets/audio/effort/out1.wav": { status: "keep" },
    });
    expect(nextId).toBeDefined();
    expect(nextId).not.toBe(outGroup.id);
  });

  it("normalizes PCM waveform peaks, produces deterministic placeholders, and builds agent redo prompts", () => {
    const samples = new Float32Array(128);
    samples[16] = 0.5;
    samples[64] = 1.0;
    const peaks = computeWaveformPeaks(samples, 8);
    expect(peaks).toHaveLength(8);
    expect(Math.max(...peaks)).toBe(1);
    expect(Math.min(...peaks)).toBeGreaterThanOrEqual(0.08);

    expect(placeholderWaveform("effort/out0.wav", 16)).toEqual(placeholderWaveform("effort/out0.wav", 16));

    const items = buildSoundItems(SAMPLE_FILES, undefined, undefined, SAMPLE_INDEX);
    const tauno = items.find((i) => i.name === "hyvat_loylyt_01.wav")!;
    const prompt = buildAuditionActionPrompt(tauno, "less reverb, drier close mic");
    expect(prompt).toContain("assets/audio/voices/tauno/hyvat_loylyt_01.wav");
    expect(prompt).toContain("less reverb, drier close mic");

    const taunoBrief = describeSoundContext(tauno);
    expect(taunoBrief.headline).toContain("Hyvät löylyt.");
    expect(taunoBrief.where).toContain("customer.gd");
    expect(taunoBrief.triggerRef?.context).toContain("hyvat_loylyt");
    expect(taunoBrief.hasContext).toBe(true);

    const snow = items.find((i) => i.name === "footstep_snow_01.wav")!;
    const snowBrief = describeSoundContext(snow);
    expect(snowBrief.headline).toBe("Footstep snow");
    expect(snowBrief.hasContext).toBe(false);
    expect(buildExplainContextPrompt(snow)).toContain("footstep_snow_01.wav");
  });
});
