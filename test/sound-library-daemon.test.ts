import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexWorkspaceSounds, readSoundMetadata, writeSoundMetadata } from "../src/daemon/sound-library.js";

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "manfred-sound-lib-"));
  tempDirs.push(dir);
  return dir;
}

async function touch(root: string, rel: string, content = ""): Promise<void> {
  const full = path.join(root, ...rel.split("/"));
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content, "utf8");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("daemon sound-library scanner", () => {
  it("detects in-use vs unused clips, code locations, usage ideas, and model vs real-life/person sources", async () => {
    const root = await makeTempWorkspace();

    // Audio files
    await touch(root, "assets/audio/sfx/boot_stamp_01.wav", "RIFF");
    await touch(root, "assets/audio/sfx/boot_stamp_02.wav", "RIFF");
    await touch(root, "assets/audio/sfx/unused_honk.wav", "RIFF");
    await touch(root, "assets/audio/sfx/noniin_jommi.wav", "RIFF");
    await touch(root, "assets/audio/radio_archive/lyytin_polkka_1925.mp3", "ID3");
    await touch(root, "assets/audio/voices/tauno/hyvat_loylyt_01.wav", "RIFF");
    await touch(root, "assets/audio/voices/radio_audition/ident_chatterbox.wav", "RIFF");
    await touch(root, "assets/audio/radio_ident/ident.mp3", "ID3");
    await touch(root, "assets/audio/effort/out0.wav", "RIFF");

    // Credits table for archive recording
    await touch(
      root,
      "assets/audio/radio_archive/CREDITS.md",
      `# Archive recordings
| File | Title | Name in the tags | Year | Archive page |
| --- | --- | --- | --- | --- |
| \`lyytin_polkka_1925.mp3\` | Lyytin polkka: Surut pois | Willy Larsen (arr.), Columbia 3018-F | 1925, listed | doria.fi/handle/10024/72331 |
`,
    );

    // Voice manifest (Chatterbox TTS)
    await touch(
      root,
      "assets/audio/voices/manifest.json",
      JSON.stringify({
        "voices/tauno/hyvat_loylyt_01.wav": { text: "Hyvät löylyt.", seed: "tauno", mode: "voice" },
        "voices/radio_audition/ident_chatterbox.wav": { text: "Radio Korpi.", seed: "radio", mode: "radio" },
      }),
    );

    // .summer-asset.json for generateAudio
    await touch(
      root,
      "assets/audio/radio_ident/.summer-asset.json",
      JSON.stringify({ tool: "generateAudio", files: ["res://assets/audio/radio_ident/ident.mp3"] }),
    );

    // Generator scripts (provenance only — should NOT mark clips as in_use!)
    await touch(
      root,
      "tools/build_audio_packs.py",
      `
SFX_OUT = GAME / "assets/audio/sfx"
EFFORT_OUT = GAME / "assets/audio/effort"

# 1. Jommi's Downloads voice notes -> creative pack
def build_jommi_creative_pack():
    write_wav(SFX_OUT / "noniin_jommi.wav", clip)
    write_wav(EFFORT_OUT / f"out{i}.wav", clip)

def build_multitake_and_long_loops():
    write_wav(SFX_OUT / f"boot_stamp_0{take}.wav", clip)
    write_wav(SFX_OUT / "unused_honk.wav", clip)
`,
    );
    await touch(
      root,
      "tools/gen_voices_chatterbox.py",
      `"""Chatterbox TTS cloned from Jommi's own voice seeds."""`,
    );

    // Runtime game scripts
    await touch(
      root,
      "scripts/game.gd",
      `const RADIO_TRACKS := [
  {"title": "Lyytin polkka, 1925", "path": "res://assets/audio/radio_archive/lyytin_polkka_1925.mp3"},
]
func on_enter():
  play_sfx("boot_stamp")
`,
    );
    await touch(
      root,
      "scripts/customer.gd",
      `func _speak_for_bubble(text: String) -> void:
  var clip := "hyvat_loylyt"
  audio.call("play_voice_3d", who, clip, Vector3.ZERO)
`,
    );
    await touch(
      root,
      "scripts/effort_audio.gd",
      `func _sound(key: String) -> void:
  load("res://assets/audio/effort/" + key + ".wav")
func tick() -> void:
  _sound("out")
`,
    );

    const index = await indexWorkspaceSounds(root);
    const byPath = new Map(index.clips.map((c) => [c.path, c]));

    // boot_stamp_01 & 02: in_use via cue_key, synthesized by build_audio_packs.py
    const boot1 = byPath.get("assets/audio/sfx/boot_stamp_01.wav")!;
    expect(boot1.usageStatus).toBe("in_use");
    expect(boot1.references[0]?.file).toBe("scripts/game.gd");
    expect(boot1.source.kind).toBe("synthesized");
    expect(boot1.source.modelOrTool).toBe("build_audio_packs.py");

    // unused_honk: NOT in use even though tools/build_audio_packs.py mentions it!
    const honk = byPath.get("assets/audio/sfx/unused_honk.wav")!;
    expect(honk.usageStatus).toBe("unused");
    expect(honk.references).toHaveLength(0);
    expect(honk.source.kind).toBe("synthesized");

    // noniin_jommi: real_life person Jommi, unused in runtime scripts
    const noniin = byPath.get("assets/audio/sfx/noniin_jommi.wav")!;
    expect(noniin.usageStatus).toBe("unused");
    expect(noniin.source.kind).toBe("real_life");
    expect(noniin.source.realLifeType).toBe("person");
    expect(noniin.source.person).toBe("Jommi");

    // effort/out0: in_use via effort_audio.gd, real_life person Jommi
    const out0 = byPath.get("assets/audio/effort/out0.wav")!;
    expect(out0.usageStatus).toBe("in_use");
    expect(out0.source.kind).toBe("real_life");
    expect(out0.source.person).toBe("Jommi");

    // lyytin_polkka_1925: in_use in RADIO_TRACKS, real_life archive recording by Willy Larsen
    const polkka = byPath.get("assets/audio/radio_archive/lyytin_polkka_1925.mp3")!;
    expect(polkka.usageStatus).toBe("in_use");
    expect(polkka.usageIdea).toBe("Radio track: Lyytin polkka, 1925");
    expect(polkka.source.kind).toBe("real_life");
    expect(polkka.source.realLifeType).toBe("archive");
    expect(polkka.source.person).toBe("Willy Larsen");

    // tauno/hyvat_loylyt_01: in_use via customer.gd, AI model Chatterbox cloned from Jommi
    const tauno = byPath.get("assets/audio/voices/tauno/hyvat_loylyt_01.wav")!;
    expect(tauno.usageStatus).toBe("in_use");
    expect(tauno.source.kind).toBe("model");
    expect(tauno.source.modelOrTool).toBe("Chatterbox TTS");
    expect(tauno.source.person).toBe("Jommi");
    expect(tauno.dialogueText).toBe("Hyvät löylyt.");

    // voices/radio_audition/ident_chatterbox: unused audition clip, AI model Chatterbox
    const audition = byPath.get("assets/audio/voices/radio_audition/ident_chatterbox.wav")!;
    expect(audition.usageStatus).toBe("unused");
    expect(audition.usageIdea).toContain("Audition");
    expect(audition.source.kind).toBe("model");

    // radio_ident/ident.mp3: unused, AI model via .summer-asset.json
    const ident = byPath.get("assets/audio/radio_ident/ident.mp3")!;
    expect(ident.usageStatus).toBe("unused");
    expect(ident.source.kind).toBe("model");
    expect(ident.source.detectedFrom).toBe("summer_asset");
  });

  it("persists manual metadata overrides in .ohmygame/sound-library.json and applies them on re-scan", async () => {
    const root = await makeTempWorkspace();
    await touch(root, "assets/audio/sfx/custom_sigh.wav", "RIFF");

    await writeSoundMetadata(root, "assets/audio/sfx/custom_sigh.wav", {
      usageIdea: "Played when player finishes shoveling snow",
      usageWhere: "Yard snow chore",
      sourceKind: "real_life",
      realLifeType: "person",
      person: "Jommi",
      sourceDetail: "Recorded on iPhone in porch",
      license: "Own recording",
    });

    const saved = await readSoundMetadata(root);
    expect(saved["assets/audio/sfx/custom_sigh.wav"]?.person).toBe("Jommi");

    const index = await indexWorkspaceSounds(root);
    const clip = index.clips[0]!;
    expect(clip.usageStatus).toBe("unused");
    expect(clip.usageIdea).toBe("Played when player finishes shoveling snow");
    expect(clip.usageWhere).toBe("Yard snow chore");
    expect(clip.source.kind).toBe("real_life");
    expect(clip.source.realLifeType).toBe("person");
    expect(clip.source.person).toBe("Jommi");
    expect(clip.source.license).toBe("Own recording");
    expect(clip.source.detectedFrom).toBe("manual");
    expect(clip.hasOverride).toBe(true);
  });

  it("extracts game context from built web audio.json cuts and audition batch manifest.json files", async () => {
    const root = await makeTempWorkspace();
    await touch(root, "public/audio/jam/effort-heavy_boot_1.2078bc49.m4a", "ftyp");
    await touch(root, "public/audio/jam/audio.json", JSON.stringify({
      edition: "jam",
      cues: {
        "effort:heavy_boot": {
          category: "effort",
          bus: "SFX",
          takes: [{ m4a: "effort-heavy_boot_1.2078bc49.m4a", durationS: 0.45 }],
        },
      },
    }));
    await touch(root, "perf/audio-pilot/keeper/mastered/heavy_boot_0.wav", "RIFF");
    await touch(root, "perf/audio-pilot/keeper/manifest.json", JSON.stringify({
      rows: [
        {
          id: "heavy_boot_0",
          group: "Exhaustion & Heavy Load",
          label: "Heavy burdened winter boot step (take 1)",
          prompt: "Single heavy plodding rubber winter boot footstep landing with extra weight",
          masteredRel: "keeper/mastered/heavy_boot_0.wav",
          stats: { durationS: 0.45, lufs: -22.6, truePeakDb: -1.5 },
          gate: "PASS",
        },
      ],
    }));

    const index = await indexWorkspaceSounds(root);
    const byPath = new Map(index.clips.map((c) => [c.path, c]));

    const webTake = byPath.get("public/audio/jam/effort-heavy_boot_1.2078bc49.m4a")!;
    expect(webTake.usageStatus).toBe("in_use");
    expect(webTake.usageWhere).toContain("jam cut");
    expect(webTake.usageIdea).toContain("Heavy burdened winter boot step");
    expect(webTake.durationSec).toBe(0.45);

    const pilotTake = byPath.get("perf/audio-pilot/keeper/mastered/heavy_boot_0.wav")!;
    expect(pilotTake.usageIdea).toBe("Heavy burdened winter boot step (take 1)");
    expect(pilotTake.usageWhere).toBe("Audition · Exhaustion & Heavy Load");
    expect(pilotTake.source.kind).toBe("model");
    expect(pilotTake.source.detail).toContain("heavy plodding rubber winter boot");
    expect(pilotTake.rmsDb).toBe(-22.6);
  });
});
