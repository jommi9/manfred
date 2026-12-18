import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getProjectSoundLibrary,
  getWorkspaceAsset,
  getWorkspaceFile,
  listWorkspaceFiles,
  saveProjectAssetToLibrary,
  updateProjectSoundMetadata,
} from "./api.js";
import { fileSize } from "./asset-browser.js";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  Code2,
  Cpu,
  Flag,
  Headphones,
  Layers3,
  MessageCircle,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Stop,
  TriangleAlert,
  User,
  Volume2,
  VolumeX,
} from "./icons.js";
import {
  buildSoundFeedbackPrompt,
  buildSoundItems,
  filterSoundItems,
  formatDuration,
  formatSourceSummary,
  groupSoundCues,
  pickShuffledTake,
  type LoudnessManifest,
  type SoundCategory,
  type SoundCueGroup,
  type SoundItem,
  type SoundRealLifeType,
  type SoundReviewRecord,
  type SoundReviewStatus,
  type SoundSourceFilter,
  type SoundSourceKind,
  type SoundUsageFilter,
  type VoiceManifestEntry,
} from "./sound-library-model.js";
import type { SoundMetadataOverride } from "../shared/sound-library.js";
import { Button, Empty, Loading, SearchInput, SegmentedControl, useToast } from "./ui/index.js";
import type { SoundPaneMode } from "./sound-audition-model.js";
import { SoundAuditionView, type AuditionPlayOptions } from "./sound-audition-view.js";
import { t } from "./i18n.js";
import "./sound-library-panel.css";

interface SoundLibraryPanelProps {
  projectId: string;
  revision: number;
  visible: boolean;
  onOpenInCode?: (filePath: string) => void;
  onAskAgent?: (prompt: string) => void;
}

interface MetadataDraft {
  usageIdea: string;
  usageWhere: string;
  sourceKind: SoundSourceKind;
  realLifeType: SoundRealLifeType;
  person: string;
  modelOrTool: string;
  sourceDetail: string;
  license: string;
}

const REVIEW_STORAGE_PREFIX = "manfred:sound-reviews:";
const USAGE_ORDER: readonly SoundUsageFilter[] = ["all", "in_use", "unused"];
const SOURCE_ORDER: readonly SoundSourceFilter[] = ["all", "real_life", "model", "synthesized", "unknown"];
const CATEGORY_ORDER: readonly SoundCategory[] = ["all", "sfx", "voices", "effort", "radio", "loops", "flagged", "unheard", "keep", "redo"];
const REAL_LIFE_TYPES: readonly SoundRealLifeType[] = ["person", "field_recording", "archive", "music_recording", "other"];

function readReviews(projectId: string): Record<string, SoundReviewRecord> {
  try {
    const raw = localStorage.getItem(`${REVIEW_STORAGE_PREFIX}${projectId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SoundReviewRecord>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveReviews(projectId: string, reviews: Record<string, SoundReviewRecord>): void {
  try {
    localStorage.setItem(`${REVIEW_STORAGE_PREFIX}${projectId}`, JSON.stringify(reviews));
  } catch {
    // Ignore storage quota errors in restricted contexts.
  }
}

function draftFromItem(item: SoundItem): MetadataDraft {
  return {
    usageIdea: item.usageIdea ?? "",
    usageWhere: item.usageWhere ?? "",
    sourceKind: item.source.kind,
    realLifeType: item.source.realLifeType ?? "person",
    person: item.source.person ?? "",
    modelOrTool: item.source.modelOrTool ?? "",
    sourceDetail: item.source.detail ?? "",
    license: item.source.license ?? "",
  };
}

export function SoundLibraryPanel({ projectId, revision, visible, onOpenInCode, onAskAgent }: SoundLibraryPanelProps) {
  const toast = useToast();
  const [items, setItems] = useState<SoundItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [paneMode, setPaneMode] = useState<SoundPaneMode>("library");
  const [usageFilter, setUsageFilter] = useState<SoundUsageFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<SoundSourceFilter>("all");
  const [category, setCategory] = useState<SoundCategory>("all");
  const [folder, setFolder] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [groupTakes, setGroupTakes] = useState(true);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [reviews, setReviews] = useState<Record<string, SoundReviewRecord>>(() => readReviews(projectId));
  const [selectedPath, setSelectedPath] = useState<string>();
  const [editingPath, setEditingPath] = useState<string>();
  const [editDraft, setEditDraft] = useState<MetadataDraft>();
  const [savingEdit, setSavingEdit] = useState(false);

  // Playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlCacheRef = useRef<Map<string, string>>(new Map());
  const lastShuffleRef = useRef<Map<string, string>>(new Map());
  const onEndedCallbackRef = useRef<(() => void) | undefined>(undefined);
  const [playingPath, setPlayingPath] = useState<string>();
  const [isPlaying, setIsPlaying] = useState(false);
  const [looping, setLooping] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    setReviews(readReviews(projectId));
    setEditingPath(undefined);
    setEditDraft(undefined);
  }, [projectId]);

  const loadSounds = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [files, soundIndex] = await Promise.all([
        listWorkspaceFiles(projectId),
        getProjectSoundLibrary(projectId).catch(() => undefined),
      ]);
      // Fall back to direct manifest reads if the daemon index endpoint isn't available.
      let loudness: LoudnessManifest | undefined;
      let voices: Record<string, VoiceManifestEntry> | undefined;
      if (!soundIndex) {
        const hasLoudness = files.some((file) => !file.directory && file.path === "assets/audio/loudness_manifest.json");
        const hasVoices = files.some((file) => !file.directory && file.path === "assets/audio/voices/manifest.json");
        const [loudnessFile, voicesFile] = await Promise.all([
          hasLoudness ? getWorkspaceFile(projectId, "assets/audio/loudness_manifest.json").catch(() => undefined) : Promise.resolve(undefined),
          hasVoices ? getWorkspaceFile(projectId, "assets/audio/voices/manifest.json").catch(() => undefined) : Promise.resolve(undefined),
        ]);
        loudness = loudnessFile?.content ? (JSON.parse(loudnessFile.content) as LoudnessManifest) : undefined;
        voices = voicesFile?.content ? (JSON.parse(voicesFile.content) as Record<string, VoiceManifestEntry>) : undefined;
      }
      setItems(buildSoundItems(files, loudness, voices, soundIndex));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!visible) return;
    void loadSounds();
  }, [visible, revision, loadSounds]);

  // Clean up audio element & blob URLs on unmount or project change.
  useEffect(() => {
    const urls = urlCacheRef.current;
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
        audioRef.current = null;
      }
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, [projectId]);

  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.loop = looping;
    audioRef.current.muted = muted;
    audioRef.current.volume = volume;
  }, [looping, muted, volume]);

  const getAudioUrl = useCallback(async (filePath: string): Promise<string | undefined> => {
    const cached = urlCacheRef.current.get(filePath);
    if (cached) return cached;
    try {
      const blob = await getWorkspaceAsset(projectId, filePath);
      const url = URL.createObjectURL(blob);
      urlCacheRef.current.set(filePath, url);
      return url;
    } catch (cause) {
      toast({ tone: "danger", title: cause instanceof Error ? cause.message : String(cause) });
      return undefined;
    }
  }, [projectId, toast]);

  const stopPlayback = useCallback(() => {
    onEndedCallbackRef.current = undefined;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setIsPlaying(false);
    setCurrentTime(0);
  }, []);

  const seekPlayback = useCallback((seconds: number) => {
    setCurrentTime(seconds);
    if (audioRef.current) audioRef.current.currentTime = seconds;
  }, []);

  const playItem = useCallback(async (item: SoundItem, options?: AuditionPlayOptions) => {
    setSelectedPath(item.path);
    let el = audioRef.current;
    if (!el) {
      el = new Audio();
      el.addEventListener("timeupdate", () => setCurrentTime(el!.currentTime));
      el.addEventListener("loadedmetadata", () => setDuration(el!.duration || 0));
      el.addEventListener("ended", () => {
        setIsPlaying(false);
        const cb = onEndedCallbackRef.current;
        onEndedCallbackRef.current = undefined;
        cb?.();
      });
      el.addEventListener("pause", () => setIsPlaying(false));
      el.addEventListener("play", () => setIsPlaying(true));
      audioRef.current = el;
    }

    onEndedCallbackRef.current = options?.onEnded;
    const rate = options?.playbackRate ?? 1;

    if (!options?.forceRestart && playingPath === item.path && el.src) {
      el.playbackRate = rate;
      if (el.paused) {
        el.loop = options?.onEnded ? false : (looping || item.isLoop);
        setLooping(el.loop);
        await el.play().catch(() => undefined);
      } else {
        el.pause();
      }
      return;
    }

    const url = await getAudioUrl(item.path);
    if (!url) return;

    el.pause();
    el.src = url;
    el.currentTime = 0;
    el.playbackRate = rate;
    const autoLoop = options?.onEnded ? false : item.isLoop;
    el.loop = autoLoop;
    setLooping(autoLoop);
    el.muted = muted;
    el.volume = volume;
    setPlayingPath(item.path);
    setCurrentTime(0);
    setDuration(item.durationSec ?? 0);
    await el.play().catch(() => undefined);
  }, [playingPath, looping, muted, volume, getAudioUrl]);

  const updateReview = useCallback((filePath: string, status: SoundReviewStatus, note?: string) => {
    setReviews((prev) => {
      const current = prev[filePath];
      const nextStatus: SoundReviewStatus = current?.status === status && note === undefined ? "unheard" : status;
      const next: Record<string, SoundReviewRecord> = {
        ...prev,
        [filePath]: { status: nextStatus, note: note ?? current?.note },
      };
      saveReviews(projectId, next);
      return next;
    });
  }, [projectId]);

  const updateNote = useCallback((filePath: string, note: string) => {
    setReviews((prev) => {
      const current = prev[filePath] ?? { status: "unheard" as const };
      const next: Record<string, SoundReviewRecord> = {
        ...prev,
        [filePath]: { ...current, note },
      };
      saveReviews(projectId, next);
      return next;
    });
  }, [projectId]);

  const approveGroup = useCallback((group: SoundCueGroup) => {
    setReviews((prev) => {
      const next: Record<string, SoundReviewRecord> = { ...prev };
      for (const take of group.takes) {
        next[take.path] = { ...next[take.path], status: "keep" };
      }
      saveReviews(projectId, next);
      return next;
    });
  }, [projectId]);

  const saveAuditionContext = useCallback(async (filePaths: readonly string[], usageIdea: string, usageWhere: string) => {
    try {
      await Promise.all(
        filePaths.map((filePath) =>
          updateProjectSoundMetadata(projectId, filePath, { usageIdea, usageWhere }),
        ),
      );
      toast({ tone: "success", title: t("soundLibrary.audition.contextSaved") });
      await loadSounds();
    } catch (cause) {
      toast({ tone: "danger", title: cause instanceof Error ? cause.message : String(cause) });
    }
  }, [projectId, toast, loadSounds]);

  const openEditor = useCallback((item: SoundItem) => {
    if (editingPath === item.path) {
      setEditingPath(undefined);
      setEditDraft(undefined);
      return;
    }
    setSelectedPath(item.path);
    setEditingPath(item.path);
    setEditDraft(draftFromItem(item));
  }, [editingPath]);

  const saveMetadataEdit = useCallback(async (item: SoundItem) => {
    if (!editDraft) return;
    setSavingEdit(true);
    try {
      const payload: SoundMetadataOverride = {
        usageIdea: editDraft.usageIdea.trim(),
        usageWhere: editDraft.usageWhere.trim(),
        sourceKind: editDraft.sourceKind,
        realLifeType: editDraft.sourceKind === "real_life" ? editDraft.realLifeType : ("" as unknown as SoundRealLifeType),
        person: editDraft.person.trim(),
        modelOrTool: editDraft.sourceKind === "model" || editDraft.sourceKind === "synthesized" ? editDraft.modelOrTool.trim() : "",
        sourceDetail: editDraft.sourceDetail.trim(),
        license: editDraft.license.trim(),
      };
      await updateProjectSoundMetadata(projectId, item.path, payload);
      setEditingPath(undefined);
      setEditDraft(undefined);
      toast({ tone: "success", title: t("soundLibrary.metadataSaved", { name: item.name }) });
      await loadSounds();
    } catch (cause) {
      toast({ tone: "danger", title: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setSavingEdit(false);
    }
  }, [editDraft, projectId, toast, loadSounds]);

  const folders = useMemo(() => [...new Set(items.map((item) => item.folder))].sort(), [items]);

  const usageCounts = useMemo(() => {
    const counts: Record<SoundUsageFilter, number> = { all: items.length, in_use: 0, unused: 0 };
    for (const item of items) counts[item.usageStatus] += 1;
    return counts;
  }, [items]);

  const sourceCounts = useMemo(() => {
    const counts: Record<SoundSourceFilter, number> = { all: items.length, real_life: 0, model: 0, synthesized: 0, unknown: 0 };
    for (const item of items) counts[item.source.kind] += 1;
    return counts;
  }, [items]);

  const categoryCounts = useMemo(() => {
    const counts: Record<SoundCategory, number> = {
      all: items.length,
      sfx: 0,
      voices: 0,
      effort: 0,
      radio: 0,
      loops: 0,
      flagged: 0,
      unheard: 0,
      keep: 0,
      redo: 0,
    };
    for (const item of items) {
      if (item.category === "sfx" || item.category === "voices" || item.category === "effort" || item.category === "radio") {
        counts[item.category] += 1;
      }
      if (item.isLoop) counts.loops += 1;
      if (item.issues.length > 0) counts.flagged += 1;
      const status = reviews[item.path]?.status ?? "unheard";
      counts[status] += 1;
    }
    return counts;
  }, [items, reviews]);

  const filtered = useMemo(
    () => filterSoundItems(items, category, folder, query, reviews, usageFilter, sourceFilter),
    [items, category, folder, query, reviews, usageFilter, sourceFilter],
  );

  const groups = useMemo(() => groupSoundCues(filtered), [filtered]);
  const allGroups = useMemo(() => groupSoundCues(items), [items]);
  const playingItem = useMemo(() => items.find((item) => item.path === playingPath), [items, playingPath]);
  const redoItems = useMemo(() => items.filter((item) => reviews[item.path]?.status === "redo"), [items, reviews]);

  const toggleGroupExpand = (id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const playRandomFromGroup = (group: SoundCueGroup) => {
    const last = lastShuffleRef.current.get(group.id);
    const pick = pickShuffledTake(group.takes, last);
    if (!pick) return;
    lastShuffleRef.current.set(group.id, pick.path);
    void playItem(pick);
  };

  const handleSaveToLibrary = async (item: SoundItem) => {
    try {
      await saveProjectAssetToLibrary(projectId, item.path);
      toast({ tone: "success", title: t("soundLibrary.savedToLibrary", { name: item.name }) });
    } catch (cause) {
      toast({ tone: "danger", title: cause instanceof Error ? cause.message : String(cause) });
    }
  };

  const handleSendToChat = (targetItems: readonly SoundItem[]) => {
    if (!onAskAgent || targetItems.length === 0) return;
    onAskAgent(buildSoundFeedbackPrompt(targetItems, reviews));
  };

  const renderSourceBadge = (item: SoundItem) => {
    const { source } = item;
    if (source.kind === "real_life") {
      const personTag = source.realLifeType === "person" && source.person
        ? t("soundLibrary.sourceBadge.realLifePerson", { person: source.person })
        : source.realLifeType === "archive"
          ? t("soundLibrary.sourceBadge.realLifeArchive")
          : source.realLifeType === "field_recording"
            ? t("soundLibrary.sourceBadge.realLifeField")
            : t("soundLibrary.sourceBadge.realLife");
      return (
        <span className="sound-badge is-source-real" title={formatSourceSummary(source) || personTag}>
          {source.realLifeType === "person" ? <User size="xs" /> : <Headphones size="xs" />}
          {personTag}
        </span>
      );
    }
    if (source.kind === "model") {
      const label = source.modelOrTool
        ? t("soundLibrary.sourceBadge.modelNamed", { model: source.modelOrTool })
        : t("soundLibrary.sourceBadge.model");
      return (
        <span className="sound-badge is-source-model" title={formatSourceSummary(source) || label}>
          <Bot size="xs" />
          {label}
        </span>
      );
    }
    if (source.kind === "synthesized") {
      return (
        <span className="sound-badge is-source-synth" title={formatSourceSummary(source) || t("soundLibrary.sourceBadge.synthesized")}>
          <Cpu size="xs" />
          {t("soundLibrary.sourceBadge.synthesized")}
        </span>
      );
    }
    return (
      <span className="sound-badge is-source-unknown" title={t("soundLibrary.sourceBadge.unknownHint")}>
        <CircleHelp size="xs" />
        {t("soundLibrary.sourceBadge.unknown")}
      </span>
    );
  };

  const renderRow = (item: SoundItem, isSubtake = false, group?: SoundCueGroup) => {
    const review = reviews[item.path];
    const status: SoundReviewStatus = review?.status ?? "unheard";
    const active = playingPath === item.path && isPlaying;
    const selected = selectedPath === item.path;
    const editing = editingPath === item.path && editDraft;
    const multiTake = group && group.takes.length > 1 && !isSubtake;
    const expanded = group ? expandedGroups.has(group.id) : false;
    const usageStatus = multiTake ? group.usageStatus : item.usageStatus;
    const sourceDetailText = formatSourceSummary(item.source);
    const uniqueRefFiles = Array.from(new Map(item.references.map((r) => [`${r.file}:${r.line}`, r])).values()).slice(0, 3);

    return (
      <div key={item.path} className={`sound-row${isSubtake ? " is-subtake" : ""}${selected ? " is-selected" : ""}${usageStatus === "unused" ? " is-unused" : ""}`}>
        <button
          type="button"
          className={`sound-play-btn${active ? " is-playing" : ""}`}
          aria-label={active ? t("soundLibrary.pause", { name: item.name }) : t("soundLibrary.play", { name: item.name })}
          onClick={() => (multiTake ? playRandomFromGroup(group) : void playItem(item))}
        >
          {active ? <Pause size="sm" /> : <Play size="sm" />}
        </button>

        <div className="sound-main" onClick={() => setSelectedPath(item.path)}>
          <div className="sound-title-line">
            {multiTake ? (
              <button
                type="button"
                className="sound-icon-btn"
                onClick={(event) => { event.stopPropagation(); toggleGroupExpand(group.id); }}
                aria-label={expanded ? t("soundLibrary.collapseTakes") : t("soundLibrary.expandTakes")}
              >
                {expanded ? <ChevronDown size="xs" /> : <ChevronRight size="xs" />}
                <span>{t("soundLibrary.takesCount", { count: group.takes.length })}</span>
              </button>
            ) : null}
            <span className="sound-name" title={item.path}>
              {multiTake ? `${item.folder}/${item.cueBase}` : item.relativeAudioPath}
            </span>
            <span className={`sound-badge ${usageStatus === "in_use" ? "is-in-use" : "is-unused"}`}>
              {usageStatus === "in_use" ? t("soundLibrary.usage.in_use") : t("soundLibrary.usage.unused")}
            </span>
            {renderSourceBadge(item)}
            {item.isLoop ? <span className="sound-badge is-audio">{t("soundLibrary.loopBadge")}</span> : null}
            {status === "keep" ? <span className="sound-badge is-keep">{t("soundLibrary.status.keep")}</span> : null}
            {status === "redo" ? <span className="sound-badge is-redo">{t("soundLibrary.status.redo")}</span> : null}
            {item.issues.length > 0 ? (
              <span className="sound-badge is-flag">
                <TriangleAlert size="xs" />
                {item.issues.join(", ")}
              </span>
            ) : null}
          </div>

          <div className="sound-context">
            <div className="sound-context-row">
              <span className="sound-context-label">{t("soundLibrary.fields.idea")}</span>
              <span className={`sound-context-value${!item.usageIdea ? " is-muted" : ""}`}>
                {item.usageIdea || t("soundLibrary.noIdeaYet")}
              </span>
            </div>

            <div className="sound-context-row">
              <span className="sound-context-label">{t("soundLibrary.fields.where")}</span>
              <span className="sound-context-value">
                {item.usageWhere ? (
                  <span className="sound-where-text">{item.usageWhere}</span>
                ) : usageStatus === "unused" ? (
                  <span className="is-muted">{t("soundLibrary.notReferencedInCode")}</span>
                ) : null}
                {uniqueRefFiles.length > 0 ? (
                  <span className="sound-ref-chips">
                    {uniqueRefFiles.map((ref) => (
                      onOpenInCode ? (
                        <button
                          key={`${ref.file}:${ref.line}`}
                          type="button"
                          className="sound-ref-chip"
                          title={ref.context}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenInCode(ref.file);
                          }}
                        >
                          {ref.file}:{ref.line}
                        </button>
                      ) : (
                        <span key={`${ref.file}:${ref.line}`} className="sound-ref-chip" title={ref.context}>
                          {ref.file}:{ref.line}
                        </span>
                      )
                    ))}
                    {item.references.length > uniqueRefFiles.length ? (
                      <span className="sound-ref-more">+{item.references.length - uniqueRefFiles.length}</span>
                    ) : null}
                  </span>
                ) : null}
              </span>
            </div>

            <div className="sound-context-row">
              <span className="sound-context-label">{t("soundLibrary.fields.source")}</span>
              <span className={`sound-context-value${!sourceDetailText && item.source.kind === "unknown" ? " is-muted" : ""}`}>
                {t(`soundLibrary.source.${item.source.kind}`)}
                {sourceDetailText ? ` · ${sourceDetailText}` : ""}
              </span>
            </div>
          </div>

          {item.dialogueText ? (
            <div className="sound-dialogue">
              “{item.dialogueText}”
              {item.subtitle && item.subtitle !== item.dialogueText ? <span className="sound-subtitle"> — {item.subtitle}</span> : null}
            </div>
          ) : null}

          <div className="sound-meta">
            <span>{formatDuration(item.durationSec)}</span>
            {item.rmsDb !== undefined ? <span>RMS {item.rmsDb.toFixed(1)} dB</span> : null}
            {item.peakDb !== undefined ? <span>Peak {item.peakDb.toFixed(1)} dB</span> : null}
            {item.autocorr !== undefined ? <span>AC {item.autocorr}</span> : null}
            {item.voiceSeed ? <span>{t("soundLibrary.seedLabel", { seed: item.voiceSeed })}</span> : null}
            <span>{fileSize(item.size)}</span>
          </div>

          {editing ? (
            <div className="sound-editor" onClick={(event) => event.stopPropagation()}>
              <div className="sound-editor-grid">
                <label className="sound-editor-field">
                  <span>{t("soundLibrary.editor.usageIdea")}</span>
                  <input
                    type="text"
                    value={editDraft.usageIdea}
                    placeholder={t("soundLibrary.editor.usageIdeaPlaceholder")}
                    onChange={(event) => setEditDraft({ ...editDraft, usageIdea: event.target.value })}
                  />
                </label>
                <label className="sound-editor-field">
                  <span>{t("soundLibrary.editor.usageWhere")}</span>
                  <input
                    type="text"
                    value={editDraft.usageWhere}
                    placeholder={t("soundLibrary.editor.usageWherePlaceholder")}
                    onChange={(event) => setEditDraft({ ...editDraft, usageWhere: event.target.value })}
                  />
                </label>
                <label className="sound-editor-field">
                  <span>{t("soundLibrary.editor.sourceKind")}</span>
                  <select
                    value={editDraft.sourceKind}
                    onChange={(event) => setEditDraft({ ...editDraft, sourceKind: event.target.value as SoundSourceKind })}
                  >
                    <option value="real_life">{t("soundLibrary.source.real_life")}</option>
                    <option value="model">{t("soundLibrary.source.model")}</option>
                    <option value="synthesized">{t("soundLibrary.source.synthesized")}</option>
                    <option value="unknown">{t("soundLibrary.source.unknown")}</option>
                  </select>
                </label>

                {editDraft.sourceKind === "real_life" ? (
                  <>
                    <label className="sound-editor-field">
                      <span>{t("soundLibrary.editor.realLifeType")}</span>
                      <select
                        value={editDraft.realLifeType}
                        onChange={(event) => setEditDraft({ ...editDraft, realLifeType: event.target.value as SoundRealLifeType })}
                      >
                        {REAL_LIFE_TYPES.map((rlType) => (
                          <option key={rlType} value={rlType}>{t(`soundLibrary.realLifeType.${rlType}`)}</option>
                        ))}
                      </select>
                    </label>
                    <label className="sound-editor-field">
                      <span>{t("soundLibrary.editor.person")}</span>
                      <input
                        type="text"
                        value={editDraft.person}
                        placeholder={t("soundLibrary.editor.personPlaceholder")}
                        onChange={(event) => setEditDraft({ ...editDraft, person: event.target.value })}
                      />
                    </label>
                  </>
                ) : null}

                {editDraft.sourceKind === "model" || editDraft.sourceKind === "synthesized" ? (
                  <>
                    <label className="sound-editor-field">
                      <span>{t("soundLibrary.editor.modelOrTool")}</span>
                      <input
                        type="text"
                        value={editDraft.modelOrTool}
                        placeholder={t("soundLibrary.editor.modelOrToolPlaceholder")}
                        onChange={(event) => setEditDraft({ ...editDraft, modelOrTool: event.target.value })}
                      />
                    </label>
                    {editDraft.sourceKind === "model" ? (
                      <label className="sound-editor-field">
                        <span>{t("soundLibrary.editor.clonedPerson")}</span>
                        <input
                          type="text"
                          value={editDraft.person}
                          placeholder={t("soundLibrary.editor.clonedPersonPlaceholder")}
                          onChange={(event) => setEditDraft({ ...editDraft, person: event.target.value })}
                        />
                      </label>
                    ) : null}
                  </>
                ) : null}

                <label className="sound-editor-field">
                  <span>{t("soundLibrary.editor.sourceDetail")}</span>
                  <input
                    type="text"
                    value={editDraft.sourceDetail}
                    placeholder={t("soundLibrary.editor.sourceDetailPlaceholder")}
                    onChange={(event) => setEditDraft({ ...editDraft, sourceDetail: event.target.value })}
                  />
                </label>
                <label className="sound-editor-field">
                  <span>{t("soundLibrary.editor.license")}</span>
                  <input
                    type="text"
                    value={editDraft.license}
                    placeholder={t("soundLibrary.editor.licensePlaceholder")}
                    onChange={(event) => setEditDraft({ ...editDraft, license: event.target.value })}
                  />
                </label>
              </div>
              <div className="sound-editor-actions">
                <Button size="sm" variant="primary" disabled={savingEdit} onClick={() => void saveMetadataEdit(item)}>
                  {t("common.save")}
                </Button>
                <Button size="sm" variant="ghost" disabled={savingEdit} onClick={() => { setEditingPath(undefined); setEditDraft(undefined); }}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : null}

          {!editing && (selected || status === "redo" || review?.note) ? (
            <input
              type="text"
              className="sound-note-input"
              value={review?.note ?? ""}
              placeholder={t("soundLibrary.notePlaceholder")}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => updateNote(item.path, event.target.value)}
            />
          ) : null}
        </div>

        <div className="sound-actions">
          <button
            type="button"
            className={`sound-icon-btn${editing ? " is-active" : ""}`}
            title={t("soundLibrary.editDetails")}
            onClick={() => openEditor(item)}
          >
            <Pencil size="sm" />
          </button>
          <button
            type="button"
            className={`sound-icon-btn${status === "keep" ? " is-keep" : ""}`}
            title={t("soundLibrary.markKeep")}
            onClick={() => updateReview(item.path, "keep")}
          >
            <CircleCheck size="sm" />
          </button>
          <button
            type="button"
            className={`sound-icon-btn${status === "redo" ? " is-redo" : ""}`}
            title={t("soundLibrary.markRedo")}
            onClick={() => updateReview(item.path, "redo")}
          >
            <Flag size="sm" />
          </button>
          {onAskAgent ? (
            <button
              type="button"
              className="sound-icon-btn"
              title={t("soundLibrary.sendToChat")}
              onClick={() => handleSendToChat([item])}
            >
              <MessageCircle size="sm" />
            </button>
          ) : null}
          <button
            type="button"
            className="sound-icon-btn"
            title={t("workspace.saveToLibrary")}
            onClick={() => void handleSaveToLibrary(item)}
          >
            <Layers3 size="sm" />
          </button>
          {onOpenInCode ? (
            <button
              type="button"
              className="sound-icon-btn"
              title={t("assets.showInCode")}
              onClick={() => onOpenInCode(item.path)}
            >
              <Code2 size="sm" />
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <section className="sound-library" aria-label={t("panels.sounds")}>
      <header className="sound-library-header">
        <div className="sound-library-top-row">
          <SegmentedControl<SoundPaneMode>
            size="sm"
            label={t("soundLibrary.audition.modeSwitch")}
            value={paneMode}
            onChange={setPaneMode}
            options={[
              { value: "library", label: t("soundLibrary.audition.libraryTab") },
              {
                value: "audition",
                label: categoryCounts.unheard > 0
                  ? t("soundLibrary.audition.auditionTabCount", { count: categoryCounts.unheard })
                  : t("soundLibrary.audition.auditionTab"),
              },
            ]}
          />
          {paneMode === "library" ? (
            <div className="sound-library-search">
              <SearchInput
                value={query}
                onChange={setQuery}
                placeholder={t("soundLibrary.searchPlaceholder")}
              />
            </div>
          ) : null}
          <div className="sound-library-stats">
            <span>{t("soundLibrary.summary", {
              total: items.length,
              inUse: usageCounts.in_use,
              unused: usageCounts.unused,
              redo: categoryCounts.redo,
            })}</span>
          </div>
          {paneMode === "library" && onAskAgent && redoItems.length > 0 ? (
            <Button size="sm" variant="secondary" onClick={() => handleSendToChat(redoItems)}>
              <MessageCircle size="sm" />
              {t("soundLibrary.sendRedoBatch", { count: redoItems.length })}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => void loadSounds()} title={t("soundLibrary.refresh")}>
            <RefreshCw size="sm" />
          </Button>
        </div>

        {paneMode === "library" ? (
          <>
            <div className="sound-library-filter-bar">
              <div className="sound-library-pills" role="tablist" aria-label={t("soundLibrary.filterByUsage")}>
                {USAGE_ORDER.map((usage) => (
                  <button
                    key={usage}
                    type="button"
                    role="tab"
                    aria-selected={usageFilter === usage}
                    className={`sound-library-pill is-usage-${usage}${usageFilter === usage ? " is-active" : ""}`}
                    onClick={() => setUsageFilter(usage)}
                  >
                    <span>{t(`soundLibrary.usageFilter.${usage}`)}</span>
                    <span className="sound-library-pill-count">{usageCounts[usage]}</span>
                  </button>
                ))}
              </div>

              <div className="sound-library-pills" role="tablist" aria-label={t("soundLibrary.filterBySource")}>
                {SOURCE_ORDER.map((src) => (
                  <button
                    key={src}
                    type="button"
                    role="tab"
                    aria-selected={sourceFilter === src}
                    className={`sound-library-pill${sourceFilter === src ? " is-active" : ""}`}
                    onClick={() => setSourceFilter(src)}
                  >
                    <span>{t(`soundLibrary.sourceFilter.${src}`)}</span>
                    <span className="sound-library-pill-count">{sourceCounts[src]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="sound-library-pills" role="tablist" aria-label={t("soundLibrary.filterByCategory")}>
              {CATEGORY_ORDER.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={category === cat}
                  className={`sound-library-pill${category === cat ? " is-active" : ""}`}
                  onClick={() => setCategory(cat)}
                >
                  <span>{t(`soundLibrary.category.${cat}`)}</span>
                  <span className="sound-library-pill-count">{categoryCounts[cat]}</span>
                </button>
              ))}
            </div>

            <div className="sound-library-folders">
              <select
                className="sound-library-select"
                aria-label={t("soundLibrary.filterByFolder")}
                value={folder}
                onChange={(event) => setFolder(event.target.value)}
              >
                <option value="all">{t("soundLibrary.allFolders", { count: folders.length })}</option>
                {folders.map((entry) => (
                  <option key={entry} value={entry}>{entry}</option>
                ))}
              </select>

              <label className="sound-library-toggle">
                <input
                  type="checkbox"
                  checked={groupTakes}
                  onChange={(event) => setGroupTakes(event.target.checked)}
                />
                <span>{t("soundLibrary.groupTakes")}</span>
              </label>
            </div>
          </>
        ) : null}
      </header>

      {paneMode === "audition" ? (
        loading && items.length === 0 ? (
          <div className="sound-library-body"><Loading /></div>
        ) : error ? (
          <div className="sound-library-body">
            <Empty title={t("soundLibrary.loadFailed")} description={error} action={<Button onClick={() => void loadSounds()}>{t("soundLibrary.refresh")}</Button>} />
          </div>
        ) : (
          <SoundAuditionView
            projectId={projectId}
            items={items}
            groups={allGroups}
            reviews={reviews}
            playingPath={playingPath}
            isPlaying={isPlaying}
            currentTime={currentTime}
            duration={duration}
            getAudioUrl={getAudioUrl}
            onPlayItem={playItem}
            onStopPlayback={stopPlayback}
            onSeek={seekPlayback}
            onUpdateReview={updateReview}
            onUpdateNote={updateNote}
            onApproveGroup={approveGroup}
            onSaveContext={saveAuditionContext}
            onAskAgent={onAskAgent}
            onOpenInCode={onOpenInCode}
            onSendRedoBatch={() => handleSendToChat(redoItems)}
          />
        )
      ) : (
        <div className="sound-library-body">
          {loading && items.length === 0 ? (
            <Loading />
          ) : error ? (
            <Empty title={t("soundLibrary.loadFailed")} description={error} action={<Button onClick={() => void loadSounds()}>{t("soundLibrary.refresh")}</Button>} />
          ) : filtered.length === 0 ? (
            <Empty
              icon={<Headphones size="lg" />}
              title={items.length === 0 ? t("soundLibrary.emptyTitle") : t("soundLibrary.noMatchTitle")}
              description={items.length === 0 ? t("soundLibrary.emptyDescription") : t("soundLibrary.noMatchDescription")}
            />
          ) : groupTakes ? (
            <div className="sound-library-list">
              {groups.map((group) => {
                const groupPlaying = group.takes.some((take) => take.path === playingPath && isPlaying);
                const lead = group.takes.find((take) => take.path === playingPath) ?? group.takes[0]!;
                const expanded = expandedGroups.has(group.id);
                return (
                  <div key={group.id} className={`sound-group${groupPlaying ? " is-playing" : ""}`}>
                    {renderRow(lead, false, group)}
                    {expanded && group.takes.length > 1 ? group.takes.map((take) => renderRow(take, true)) : null}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="sound-library-list">
              {filtered.map((item) => (
                <div key={item.path} className={`sound-group${playingPath === item.path && isPlaying ? " is-playing" : ""}`}>
                  {renderRow(item, false)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {playingItem ? (
        <footer className="sound-transport">
          <button
            type="button"
            className={`sound-play-btn${isPlaying ? " is-playing" : ""}`}
            aria-label={isPlaying ? t("soundLibrary.pause", { name: playingItem.name }) : t("soundLibrary.play", { name: playingItem.name })}
            onClick={() => void playItem(playingItem)}
          >
            {isPlaying ? <Pause size="sm" /> : <Play size="sm" />}
          </button>
          <button type="button" className="sound-icon-btn" aria-label={t("soundLibrary.stop")} onClick={stopPlayback}>
            <Stop size="sm" />
          </button>
          <button
            type="button"
            className={`sound-icon-btn${looping ? " is-keep" : ""}`}
            aria-label={t("soundLibrary.toggleLoop")}
            onClick={() => setLooping((value) => !value)}
          >
            <RotateCcw size="sm" />
          </button>
          <div className="sound-transport-info">
            <span className="sound-transport-title" title={playingItem.path}>{playingItem.relativeAudioPath}</span>
            <span className="sound-transport-time">
              {formatDuration(currentTime)} / {formatDuration(duration || playingItem.durationSec)}
            </span>
          </div>
          <input
            type="range"
            className="sound-scrubber"
            min={0}
            max={duration || playingItem.durationSec || 1}
            step={0.01}
            value={Math.min(currentTime, duration || playingItem.durationSec || 1)}
            aria-label={t("soundLibrary.seek")}
            onChange={(event) => {
              const next = Number(event.target.value);
              setCurrentTime(next);
              if (audioRef.current) audioRef.current.currentTime = next;
            }}
          />
          <button type="button" className="sound-icon-btn" aria-label={muted ? t("soundLibrary.unmute") : t("soundLibrary.mute")} onClick={() => setMuted((value) => !value)}>
            {muted ? <VolumeX size="sm" /> : <Volume2 size="sm" />}
          </button>
          <input
            type="range"
            className="sound-volume"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : volume}
            aria-label={t("soundLibrary.volume")}
            onChange={(event) => {
              const next = Number(event.target.value);
              setVolume(next);
              if (next > 0 && muted) setMuted(false);
            }}
          />
        </footer>
      ) : null}
    </section>
  );
}
