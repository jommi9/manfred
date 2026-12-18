import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  Code2,
  Columns2,
  Flag,
  Headphones,
  MessageCircle,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Stop,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "./icons.js";
import {
  buildAuditionActionPrompt,
  buildExplainContextPrompt,
  buildShuffleBagSequence,
  computeAuditionProgress,
  computeWaveformPeaks,
  describeSoundContext,
  filterAuditionGroups,
  groupByAuditionFamily,
  groupReviewState,
  nextAuditionGroupId,
  pickAmbientBeds,
  pickDefaultCompareItem,
  placeholderWaveform,
  reviewStatusOf,
  type AuditionFilter,
  type AuditionSubView,
} from "./sound-audition-model.js";
import {
  formatDuration,
  formatSourceSummary,
  type SoundCueGroup,
  type SoundItem,
  type SoundReviewRecord,
  type SoundReviewStatus,
} from "./sound-library-model.js";
import { Button, Empty, Kbd, SearchInput, SegmentedControl } from "./ui/index.js";
import { t } from "./i18n.js";
import "./sound-audition-view.css";

export interface AuditionPlayOptions {
  playbackRate?: number;
  forceRestart?: boolean;
  onEnded?: () => void;
}

interface SoundAuditionViewProps {
  projectId: string;
  items: readonly SoundItem[];
  groups: readonly SoundCueGroup[];
  reviews: Readonly<Record<string, SoundReviewRecord>>;
  playingPath?: string;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  getAudioUrl: (filePath: string) => Promise<string | undefined>;
  onPlayItem: (item: SoundItem, options?: AuditionPlayOptions) => Promise<void>;
  onStopPlayback: () => void;
  onSeek: (seconds: number) => void;
  onUpdateReview: (filePath: string, status: SoundReviewStatus, note?: string) => void;
  onUpdateNote: (filePath: string, note: string) => void;
  onApproveGroup: (group: SoundCueGroup) => void;
  onSaveContext: (filePaths: readonly string[], usageIdea: string, usageWhere: string) => Promise<void>;
  onAskAgent?: (prompt: string) => void;
  onOpenInCode?: (filePath: string) => void;
  onSendRedoBatch: () => void;
}

const AUDITION_FILTERS: readonly AuditionFilter[] = ["all", "unheard", "keep", "redo", "flagged"];
const ROOM_TONE_ID = "__synth_room_tone__";

/**
 * Scrubbable SVG waveform strip. Decoded bars render in sage audio hue; placeholder bars render
 * softly until WebAudio decoding completes.
 */
function WaveformBars({
  bars,
  decoded,
  progress,
  variant = "candidate",
  compact = false,
  onScrub,
}: {
  bars: readonly number[];
  decoded: boolean;
  progress: number;
  variant?: "candidate" | "reference";
  compact?: boolean;
  onScrub?: (ratio: number) => void;
}) {
  const pct = Math.max(0, Math.min(1, progress));
  const width = bars.length * 4;
  const height = compact ? 24 : 52;
  const mid = height / 2;
  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!onScrub) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    onScrub(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
  };

  return (
    <div
      className={`audition-wave is-${variant}${compact ? " is-compact" : ""}${decoded ? " is-decoded" : ""}${onScrub ? " is-scrubbable" : ""}`}
      onClick={handleClick}
    >
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
        {bars.map((amp, index) => {
          const barH = Math.max(2, amp * (height - 4));
          const x = index * 4 + 0.75;
          const y = mid - barH / 2;
          const played = (index + 0.5) / bars.length <= pct;
          return (
            <rect
              key={index}
              x={x}
              y={y}
              width={2.5}
              height={barH}
              rx={1}
              className={played ? "audition-wave-bar is-played" : "audition-wave-bar"}
            />
          );
        })}
      </svg>
      {pct > 0 && pct < 1 ? (
        <span className="audition-wave-playhead" style={{ left: `${pct * 100}%` }} />
      ) : null}
    </div>
  );
}

export function SoundAuditionView({
  projectId,
  items,
  groups,
  reviews,
  playingPath,
  isPlaying,
  currentTime,
  duration,
  getAudioUrl,
  onPlayItem,
  onStopPlayback,
  onSeek,
  onUpdateReview,
  onUpdateNote,
  onApproveGroup,
  onSaveContext,
  onAskAgent,
  onOpenInCode,
  onSendRedoBatch,
}: SoundAuditionViewProps) {
  const [subView, setSubView] = useState<AuditionSubView>("matrix");
  const [filter, setFilter] = useState<AuditionFilter>("all");
  const [query, setQuery] = useState("");
  const [collapsedFamilies, setCollapsedFamilies] = useState<ReadonlySet<string>>(() => new Set());
  const [activeGroupId, setActiveGroupId] = useState<string>();
  const [activeTakePath, setActiveTakePath] = useState<string>();
  const [compareSide, setCompareSide] = useState<"A" | "B">("A");
  const [customComparePath, setCustomComparePath] = useState<string>();
  const [shuffleGroupId, setShuffleGroupId] = useState<string>();
  const [shuffleStepIndex, setShuffleStepIndex] = useState<number>(0);

  // Inline context editor state (allows describing what moment a sound is for right inside Audition)
  const [editingGroupId, setEditingGroupId] = useState<string>();
  const [draftIdea, setDraftIdea] = useState("");
  const [draftWhere, setDraftWhere] = useState("");
  const [savingContext, setSavingContext] = useState(false);

  // Room Bed ambient context state
  const ambientBeds = useMemo(() => pickAmbientBeds(items), [items]);
  const [bedEnabled, setBedEnabled] = useState(false);
  const [bedId, setBedId] = useState<string>(() => ambientBeds[0]?.path ?? ROOM_TONE_ID);
  const [bedVolume, setBedVolume] = useState(0.32);
  const bedAudioRef = useRef<HTMLAudioElement | null>(null);
  const synthBedRef = useRef<{ ctx: AudioContext; gain: GainNode; stop: () => void } | null>(null);

  // Decoded waveforms cache (by workspace file path)
  const [waveforms, setWaveforms] = useState<Record<string, number[]>>({});
  const decodeInFlightRef = useRef<Set<string>>(new Set());
  const decodeCtxRef = useRef<AudioContext | null>(null);

  // Shuffle sequence timer / cancellation ref
  const shuffleTokenRef = useRef(0);
  const shuffleTimerRef = useRef<number | undefined>(undefined);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  const progress = useMemo(() => computeAuditionProgress(items, reviews), [items, reviews]);

  const filteredGroups = useMemo(
    () => filterAuditionGroups(groups, reviews, filter, query),
    [groups, reviews, filter, query],
  );

  const familySections = useMemo(
    () => groupByAuditionFamily(filteredGroups),
    [filteredGroups],
  );

  const filterCounts = useMemo(() => {
    const counts: Record<AuditionFilter, number> = { all: groups.length, unheard: 0, keep: 0, redo: 0, flagged: 0 };
    for (const g of groups) {
      const state = groupReviewState(g, reviews);
      if (state.hasUnheard) counts.unheard += 1;
      if (state.keep > 0) counts.keep += 1;
      if (state.hasRedo) counts.redo += 1;
      if (g.hasIssues) counts.flagged += 1;
    }
    return counts;
  }, [groups, reviews]);

  // Keep selected room bed synced when ambient beds appear
  useEffect(() => {
    if (bedId === ROOM_TONE_ID && ambientBeds.length > 0) {
      setBedId(ambientBeds[0]!.path);
    } else if (bedId !== ROOM_TONE_ID && !ambientBeds.some((b) => b.path === bedId)) {
      setBedId(ambientBeds[0]?.path ?? ROOM_TONE_ID);
    }
  }, [ambientBeds, bedId]);

  // Resolve active cue group & take
  const activeGroup = useMemo(() => {
    if (activeGroupId) {
      const found = filteredGroups.find((g) => g.id === activeGroupId) ?? groups.find((g) => g.id === activeGroupId);
      if (found) return found;
    }
    return filteredGroups[0] ?? groups[0];
  }, [activeGroupId, filteredGroups, groups]);

  const activeTake = useMemo(() => {
    if (!activeGroup) return undefined;
    if (activeTakePath) {
      const found = activeGroup.takes.find((item) => item.path === activeTakePath);
      if (found) return found;
    }
    return activeGroup.takes[0];
  }, [activeGroup, activeTakePath]);

  const activeContext = useMemo(
    () => (activeTake ? describeSoundContext(activeTake, activeGroup) : undefined),
    [activeTake, activeGroup],
  );

  const compareItem = useMemo(() => {
    if (customComparePath) {
      const found = items.find((item) => item.path === customComparePath);
      if (found && found.path !== activeTake?.path) return found;
    }
    return pickDefaultCompareItem(activeTake, activeGroup, items);
  }, [customComparePath, items, activeTake, activeGroup]);

  // Reset custom compare override and inline context editor when switching cue group
  useEffect(() => {
    setCustomComparePath(undefined);
    setCompareSide("A");
    setEditingGroupId(undefined);
  }, [activeGroup?.id]);

  // Reset waveform cache on project change
  useEffect(() => {
    setWaveforms({});
    decodeInFlightRef.current.clear();
  }, [projectId]);

  const ensureWaveform = useCallback(async (filePath: string) => {
    if (waveforms[filePath] || decodeInFlightRef.current.has(filePath)) return;
    if (typeof AudioContext === "undefined") return;
    decodeInFlightRef.current.add(filePath);
    try {
      const url = await getAudioUrl(filePath);
      if (!url) return;
      const response = await fetch(url);
      const buffer = await response.arrayBuffer();
      if (!decodeCtxRef.current) decodeCtxRef.current = new AudioContext();
      const decoded = await decodeCtxRef.current.decodeAudioData(buffer.slice(0));
      const channel = decoded.getChannelData(0);
      const bars = computeWaveformPeaks(channel, 48);
      setWaveforms((prev) => (prev[filePath] ? prev : { ...prev, [filePath]: bars }));
    } catch {
      // Keep deterministic placeholder bars if browser cannot decode format
    } finally {
      decodeInFlightRef.current.delete(filePath);
    }
  }, [waveforms, getAudioUrl]);

  useEffect(() => {
    if (activeTake) void ensureWaveform(activeTake.path);
    if (compareItem) void ensureWaveform(compareItem.path);
    if (activeGroup) {
      for (const take of activeGroup.takes.slice(0, 6)) {
        void ensureWaveform(take.path);
      }
    }
    if (subView === "matrix") {
      for (const group of filteredGroups.slice(0, 12)) {
        for (const take of group.takes.slice(0, 2)) {
          void ensureWaveform(take.path);
        }
      }
    }
  }, [activeTake, compareItem, activeGroup, subView, filteredGroups, ensureWaveform]);

  useEffect(() => {
    if (playingPath) void ensureWaveform(playingPath);
  }, [playingPath, ensureWaveform]);

  useEffect(() => {
    return () => {
      if (shuffleTimerRef.current !== undefined) window.clearTimeout(shuffleTimerRef.current);
      if (decodeCtxRef.current) {
        void decodeCtxRef.current.close().catch(() => undefined);
        decodeCtxRef.current = null;
      }
    };
  }, []);

  // Room Bed ambient playback lifecycle
  const stopRoomBed = useCallback(() => {
    if (bedAudioRef.current) {
      bedAudioRef.current.pause();
      bedAudioRef.current.removeAttribute("src");
    }
    if (synthBedRef.current) {
      synthBedRef.current.stop();
      synthBedRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!bedEnabled) {
      stopRoomBed();
      return;
    }
    let cancelled = false;
    const startBed = async () => {
      stopRoomBed();
      if (bedId === ROOM_TONE_ID) {
        if (typeof AudioContext === "undefined") return;
        const ctx = new AudioContext();
        const len = ctx.sampleRate * 3;
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        let brown = 0;
        for (let i = 0; i < len; i += 1) {
          brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
          data[i] = brown * 0.6;
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 220;
        const gain = ctx.createGain();
        gain.gain.value = bedVolume * 0.45;
        src.connect(filter).connect(gain).connect(ctx.destination);
        src.start();
        if (cancelled) {
          src.stop();
          void ctx.close().catch(() => undefined);
          return;
        }
        synthBedRef.current = {
          ctx,
          gain,
          stop: () => {
            try { src.stop(); } catch { /* ignore */ }
            void ctx.close().catch(() => undefined);
          },
        };
        return;
      }

      const url = await getAudioUrl(bedId);
      if (cancelled || !url) return;
      let el = bedAudioRef.current;
      if (!el) {
        el = new Audio();
        bedAudioRef.current = el;
      }
      el.src = url;
      el.loop = true;
      el.volume = bedVolume;
      await el.play().catch(() => undefined);
    };
    void startBed();
    return () => {
      cancelled = true;
      stopRoomBed();
    };
  }, [bedEnabled, bedId, getAudioUrl, stopRoomBed]);

  useEffect(() => {
    if (bedAudioRef.current) bedAudioRef.current.volume = bedVolume;
    if (synthBedRef.current) synthBedRef.current.gain.gain.value = bedVolume * 0.45;
  }, [bedVolume]);

  const stopShuffle = useCallback(() => {
    shuffleTokenRef.current += 1;
    if (shuffleTimerRef.current !== undefined) {
      window.clearTimeout(shuffleTimerRef.current);
      shuffleTimerRef.current = undefined;
    }
    setShuffleGroupId(undefined);
    setShuffleStepIndex(0);
  }, []);

  const runShuffleBag = useCallback((group: SoundCueGroup) => {
    if (shuffleGroupId === group.id) {
      stopShuffle();
      onStopPlayback();
      return;
    }
    stopShuffle();
    const token = shuffleTokenRef.current;
    const sequence = buildShuffleBagSequence(group.takes, Math.min(4, Math.max(2, group.takes.length)));
    if (sequence.length === 0) return;

    setShuffleGroupId(group.id);
    setActiveGroupId(group.id);

    const playStep = (index: number) => {
      if (shuffleTokenRef.current !== token) return;
      const step = sequence[index];
      if (!step) {
        setShuffleGroupId(undefined);
        setShuffleStepIndex(0);
        return;
      }
      setShuffleStepIndex(index + 1);
      setActiveTakePath(step.take.path);
      void onPlayItem(step.take, {
        playbackRate: step.playbackRate,
        forceRestart: true,
        onEnded: () => {
          if (shuffleTokenRef.current !== token) return;
          if (index + 1 >= sequence.length) {
            setShuffleGroupId(undefined);
            setShuffleStepIndex(0);
            return;
          }
          shuffleTimerRef.current = window.setTimeout(() => playStep(index + 1), 180);
        },
      });
    };
    playStep(0);
  }, [shuffleGroupId, stopShuffle, onStopPlayback, onPlayItem]);

  const openInDeck = useCallback((group: SoundCueGroup, take?: SoundItem) => {
    stopShuffle();
    setActiveGroupId(group.id);
    setActiveTakePath((take ?? group.takes[0])?.path);
    setCompareSide("A");
    setSubView("deck");
  }, [stopShuffle]);

  const playSide = useCallback((side: "A" | "B", forceRestart = false) => {
    stopShuffle();
    setCompareSide(side);
    const target = side === "A" ? activeTake : compareItem;
    if (target) void onPlayItem(target, { forceRestart });
  }, [stopShuffle, activeTake, compareItem, onPlayItem]);

  const keepAndAdvance = useCallback(() => {
    if (!activeTake || !activeGroup) return;
    if (reviewStatusOf(activeTake.path, reviews) !== "keep") {
      onUpdateReview(activeTake.path, "keep");
    }
    const nextId = nextAuditionGroupId(filteredGroups, activeGroup.id, {
      ...reviews,
      [activeTake.path]: { ...reviews[activeTake.path], status: "keep" },
    });
    if (nextId && nextId !== activeGroup.id) {
      const nextGroup = filteredGroups.find((g) => g.id === nextId);
      setActiveGroupId(nextId);
      setActiveTakePath(nextGroup?.takes[0]?.path);
      setCompareSide("A");
    }
  }, [activeTake, activeGroup, reviews, onUpdateReview, filteredGroups]);

  // Keyboard shortcuts for fast A/B Triage Deck review
  useEffect(() => {
    if (subView !== "deck") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.code === "Space") {
        event.preventDefault();
        playSide(compareSide, false);
      } else if (event.code === "Tab") {
        event.preventDefault();
        const nextSide = compareSide === "A" ? "B" : "A";
        playSide(nextSide, true);
      } else if (event.code === "Enter" || event.key.toLowerCase() === "k") {
        event.preventDefault();
        keepAndAdvance();
      } else if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (activeTake) {
          if (reviewStatusOf(activeTake.path, reviews) !== "redo") onUpdateReview(activeTake.path, "redo");
          noteInputRef.current?.focus();
        }
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (activeGroup) runShuffleBag(activeGroup);
      } else if (event.key >= "1" && event.key <= "9") {
        const idx = Number(event.key) - 1;
        const take = activeGroup?.takes[idx];
        if (take) {
          event.preventDefault();
          stopShuffle();
          setActiveTakePath(take.path);
          setCompareSide("A");
          void onPlayItem(take, { forceRestart: true });
        }
      } else if (event.code === "ArrowDown" || event.key.toLowerCase() === "j") {
        if (!filteredGroups.length) return;
        event.preventDefault();
        const idx = filteredGroups.findIndex((g) => g.id === activeGroup?.id);
        const next = filteredGroups[(idx + 1) % filteredGroups.length];
        if (next) {
          stopShuffle();
          setActiveGroupId(next.id);
          setActiveTakePath(next.takes[0]?.path);
        }
      } else if (event.code === "ArrowUp") {
        if (!filteredGroups.length) return;
        event.preventDefault();
        const idx = Math.max(0, filteredGroups.findIndex((g) => g.id === activeGroup?.id));
        const prev = filteredGroups[(idx - 1 + filteredGroups.length) % filteredGroups.length];
        if (prev) {
          stopShuffle();
          setActiveGroupId(prev.id);
          setActiveTakePath(prev.takes[0]?.path);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [subView, compareSide, playSide, keepAndAdvance, activeTake, activeGroup, reviews, onUpdateReview, runShuffleBag, stopShuffle, onPlayItem, filteredGroups]);

  const progressOf = (item: SoundItem | undefined): number => {
    if (!item || playingPath !== item.path) return 0;
    const totalDur = duration || item.durationSec || 0;
    return totalDur > 0 ? Math.min(1, currentTime / totalDur) : 0;
  };

  const barsOf = (item: SoundItem, compact: boolean): { bars: number[]; decoded: boolean } => {
    const cached = waveforms[item.path];
    if (cached) return { bars: cached, decoded: true };
    return { bars: placeholderWaveform(item.path, compact ? 28 : 48), decoded: false };
  };

  const toggleFamily = (id: string) => {
    setCollapsedFamilies((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleScrubItem = (item: SoundItem, ratio: number) => {
    const totalDur = (playingPath === item.path ? duration : undefined) || item.durationSec || 0;
    if (playingPath === item.path && totalDur > 0) {
      onSeek(ratio * totalDur);
    } else {
      void onPlayItem(item, { forceRestart: true });
    }
  };

  const openContextEditor = (group: SoundCueGroup, lead: SoundItem) => {
    if (editingGroupId === group.id) {
      setEditingGroupId(undefined);
      return;
    }
    setEditingGroupId(group.id);
    setDraftIdea(lead.usageIdea ?? "");
    setDraftWhere(lead.usageWhere ?? "");
  };

  const saveContextEditor = async (group: SoundCueGroup) => {
    setSavingContext(true);
    try {
      await onSaveContext(
        group.takes.map((take) => take.path),
        draftIdea.trim(),
        draftWhere.trim(),
      );
      setEditingGroupId(undefined);
    } finally {
      setSavingContext(false);
    }
  };

  const renderContextEditor = (group: SoundCueGroup) => (
    <div className="audition-context-editor">
      <label className="audition-context-field">
        <span>{t("soundLibrary.audition.contextMomentLabel")}</span>
        <input
          type="text"
          className="sound-note-input"
          value={draftIdea}
          placeholder={t("soundLibrary.audition.contextMomentPlaceholder")}
          onChange={(event) => setDraftIdea(event.target.value)}
        />
      </label>
      <label className="audition-context-field">
        <span>{t("soundLibrary.audition.contextWhereLabel")}</span>
        <input
          type="text"
          className="sound-note-input"
          value={draftWhere}
          placeholder={t("soundLibrary.audition.contextWherePlaceholder")}
          onChange={(event) => setDraftWhere(event.target.value)}
        />
      </label>
      <div className="audition-context-editor-actions">
        <Button size="sm" variant="primary" disabled={savingContext} onClick={() => void saveContextEditor(group)}>
          {t("common.save")}
        </Button>
        <Button size="sm" variant="ghost" disabled={savingContext} onClick={() => setEditingGroupId(undefined)}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );

  return (
    <div className="sound-audition">
      {/* Audition Sub-Toolbar: Sub-view switch + Filters + Room Bed Context */}
      <div className="audition-toolbar">
        <div className="audition-toolbar-row">
          <SegmentedControl<AuditionSubView>
            size="sm"
            label={t("soundLibrary.audition.viewMode")}
            value={subView}
            onChange={(next) => {
              stopShuffle();
              setSubView(next);
            }}
            options={[
              { value: "matrix", label: t("soundLibrary.audition.matrixView") },
              { value: "deck", label: t("soundLibrary.audition.deckView") },
            ]}
          />

          <div className="audition-search">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder={t("soundLibrary.audition.searchPlaceholder")}
            />
          </div>

          <div className={`audition-bed-control${bedEnabled ? " is-active" : ""}`}>
            <button
              type="button"
              className={`audition-bed-toggle${bedEnabled ? " is-on" : ""}`}
              onClick={() => setBedEnabled((value) => !value)}
              title={t("soundLibrary.audition.roomBedHint")}
            >
              {bedEnabled ? <Volume2 size="xs" /> : <VolumeX size="xs" />}
              <span>{t("soundLibrary.audition.roomBed")}</span>
            </button>
            <select
              className="sound-library-select audition-bed-select"
              aria-label={t("soundLibrary.audition.roomBedSelect")}
              value={bedId}
              onChange={(event) => setBedId(event.target.value)}
            >
              {ambientBeds.map((bed) => (
                <option key={bed.path} value={bed.path}>
                  {bed.cueBase}
                </option>
              ))}
              <option value={ROOM_TONE_ID}>{t("soundLibrary.audition.softRoomTone")}</option>
            </select>
            {bedEnabled ? (
              <input
                type="range"
                className="audition-bed-slider"
                min={0.05}
                max={0.85}
                step={0.02}
                value={bedVolume}
                aria-label={t("soundLibrary.audition.roomBedVolume")}
                onChange={(event) => setBedVolume(Number(event.target.value))}
              />
            ) : null}
          </div>
        </div>

        <div className="audition-filter-row">
          <div className="sound-library-pills" role="tablist" aria-label={t("soundLibrary.audition.filterQueue")}>
            {AUDITION_FILTERS.map((entry) => (
              <button
                key={entry}
                type="button"
                role="tab"
                aria-selected={filter === entry}
                className={`sound-library-pill${filter === entry ? " is-active" : ""}`}
                onClick={() => setFilter(entry)}
              >
                <span>{t(`soundLibrary.audition.filter.${entry}`)}</span>
                <span className="sound-library-pill-count">{filterCounts[entry]}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Content Area */}
      {filteredGroups.length === 0 ? (
        <div className="audition-empty">
          <Empty
            icon={<Headphones size="lg" />}
            title={items.length === 0 ? t("soundLibrary.emptyTitle") : t("soundLibrary.noMatchTitle")}
            description={items.length === 0 ? t("soundLibrary.emptyDescription") : t("soundLibrary.noMatchDescription")}
          />
        </div>
      ) : subView === "matrix" ? (
        /* CONTEXT-FIRST MOMENT CARDS + TAKE-BAG MATRIX */
        <div className="audition-matrix-body">
          {familySections.map((section) => {
            const collapsed = collapsedFamilies.has(section.id);
            return (
              <section key={section.id} className="audition-family">
                <div className="audition-family-header">
                  <button
                    type="button"
                    className="audition-family-toggle"
                    onClick={() => toggleFamily(section.id)}
                  >
                    {collapsed ? <ChevronRight size="xs" /> : <ChevronDown size="xs" />}
                    <span className="audition-family-title">{section.label}</span>
                    <span className="audition-family-count">
                      {t("soundLibrary.audition.cuesCount", { count: section.groups.length })}
                    </span>
                  </button>
                </div>

                {!collapsed ? (
                  <div className="audition-family-rows">
                    {section.groups.map((group) => {
                      const lead = group.takes[0]!;
                      const ctx = describeSoundContext(lead, group);
                      const isShuffling = shuffleGroupId === group.id;
                      const isSelectedGroup = activeGroup?.id === group.id;
                      const gState = groupReviewState(group, reviews);
                      const inspectTake = isSelectedGroup ? activeTake : undefined;
                      const inspectStatus = inspectTake ? reviewStatusOf(inspectTake.path, reviews) : "unheard";
                      const inspectNote = inspectTake ? (reviews[inspectTake.path]?.note ?? "") : "";
                      const inspectCompare = inspectTake ? pickDefaultCompareItem(inspectTake, group, items) : undefined;
                      const isEditingContext = editingGroupId === group.id;

                      return (
                        <div
                          key={group.id}
                          className={`audition-cue-row${isSelectedGroup ? " is-selected" : ""}${isShuffling ? " is-shuffling" : ""}`}
                        >
                          {/* TOP BLOCK: Game Context FIRST (What this sound is for, where it triggers, origin) */}
                          <div className="audition-moment-header">
                            <div className="audition-moment-title-block">
                              <div className="audition-cue-title-line">
                                <span
                                  className={`audition-status-dot is-${gState.hasRedo ? "redo" : gState.allKeep ? "keep" : group.hasIssues ? "flagged" : "unheard"}`}
                                />
                                <span className="audition-moment-headline">{ctx.headline}</span>
                                <span className="audition-chip is-mono">{ctx.cueId}</span>
                                <span className={`audition-chip is-usage-${group.usageStatus}`}>
                                  {t(`soundLibrary.usage.${group.usageStatus}`)}
                                </span>
                              </div>

                              <div className="audition-moment-context-line">
                                {ctx.where ? (
                                  onOpenInCode && ctx.triggerRef ? (
                                    <button
                                      type="button"
                                      className="audition-where-link"
                                      title={ctx.triggerRef.context}
                                      onClick={() => onOpenInCode(ctx.triggerRef!.file)}
                                    >
                                      <Code2 size="xs" />
                                      <span>{ctx.where}</span>
                                    </button>
                                  ) : (
                                    <span className="audition-where-tag">{ctx.where}</span>
                                  )
                                ) : null}

                                {ctx.subtitle ? (
                                  <span className="audition-moment-detail">“{ctx.subtitle}”</span>
                                ) : ctx.triggerRef?.context ? (
                                  <code className="audition-trigger-code" title={ctx.triggerRef.context}>
                                    {ctx.triggerRef.context}
                                  </code>
                                ) : ctx.promptOrDetail ? (
                                  <span className="audition-moment-detail">{ctx.promptOrDetail}</span>
                                ) : !ctx.hasContext ? (
                                  <span className="audition-missing-context">
                                    <CircleHelp size="xs" />
                                    <span>{t("soundLibrary.audition.noContextYet")}</span>
                                  </span>
                                ) : null}

                                {ctx.sourceSummary ? (
                                  <span className="audition-source-pill">{ctx.sourceSummary}</span>
                                ) : null}
                              </div>
                            </div>

                            <div className="audition-cue-actions">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => openContextEditor(group, lead)}
                                title={t("soundLibrary.audition.editContext")}
                              >
                                <Pencil size="xs" />
                                {!ctx.hasContext ? <span>{t("soundLibrary.audition.describeAction")}</span> : null}
                              </Button>
                              {!ctx.hasContext && onAskAgent ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => onAskAgent(buildExplainContextPrompt(lead, group))}
                                  title={t("soundLibrary.audition.askAgentExplain")}
                                >
                                  <MessageCircle size="xs" />
                                  <span>{t("soundLibrary.audition.explainAction")}</span>
                                </Button>
                              ) : null}
                              {group.takes.length > 1 ? (
                                <Button
                                  size="sm"
                                  variant={isShuffling ? "primary" : "secondary"}
                                  onClick={() => runShuffleBag(group)}
                                  title={t("soundLibrary.audition.shuffleHint")}
                                >
                                  {isShuffling ? <Stop size="xs" /> : <RotateCcw size="xs" />}
                                  <span>
                                    {isShuffling
                                      ? t("soundLibrary.audition.shufflingStep", { step: shuffleStepIndex })
                                      : t("soundLibrary.audition.shuffleBag")}
                                  </span>
                                </Button>
                              ) : null}
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => openInDeck(group, isSelectedGroup ? activeTake : lead)}
                                title={t("soundLibrary.audition.openAbDeck")}
                              >
                                <Columns2 size="xs" />
                                <span>{t("soundLibrary.audition.abShort")}</span>
                              </Button>
                            </div>
                          </div>

                          {isEditingContext ? renderContextEditor(group) : null}

                          {/* BOTTOM STRIP: Multi-take waveform tiles */}
                          <div className="audition-take-strip-wrap">
                            <div className="audition-take-strip">
                              {group.takes.map((take, index) => {
                                const status = reviewStatusOf(take.path, reviews);
                                const isPlayingTake = playingPath === take.path && isPlaying;
                                const isSelectedTake = isSelectedGroup && activeTake?.path === take.path;
                                const { bars, decoded } = barsOf(take, true);
                                return (
                                  <div
                                    key={take.path}
                                    className={`audition-take-tile is-${status}${isPlayingTake ? " is-playing" : ""}${isSelectedTake ? " is-selected" : ""}${take.issues.length > 0 ? " has-issues" : ""}`}
                                    onClick={() => {
                                      setActiveGroupId(group.id);
                                      setActiveTakePath(take.path);
                                    }}
                                  >
                                    <div className="audition-take-top">
                                      <button
                                        type="button"
                                        className="audition-mini-play"
                                        aria-label={isPlayingTake ? t("soundLibrary.pause", { name: take.name }) : t("soundLibrary.play", { name: take.name })}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          stopShuffle();
                                          setActiveGroupId(group.id);
                                          setActiveTakePath(take.path);
                                          void onPlayItem(take);
                                        }}
                                      >
                                        {isPlayingTake ? <Pause size="xs" /> : <Play size="xs" />}
                                      </button>
                                      <span className="audition-take-label">T{index + 1}</span>
                                      <span className="audition-take-dur">{formatDuration(take.durationSec)}</span>
                                      <span className="audition-take-spacer" />
                                      {take.rmsDb !== undefined ? (
                                        <span className="audition-take-meter">{take.rmsDb.toFixed(0)} dB</span>
                                      ) : null}
                                      <button
                                        type="button"
                                        className={`audition-tile-check is-${status}`}
                                        title={status === "keep" ? t("soundLibrary.markRedo") : t("soundLibrary.markKeep")}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          onUpdateReview(take.path, status === "keep" ? "redo" : "keep");
                                        }}
                                      >
                                        {status === "redo" ? <Flag size="xs" /> : <Check size="xs" />}
                                      </button>
                                    </div>
                                    <WaveformBars
                                      bars={bars}
                                      decoded={decoded}
                                      progress={progressOf(take)}
                                      compact
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          </div>

                          {/* Expandable inline quick-inspect drawer when a take in this row is selected */}
                          {isSelectedGroup && inspectTake ? (
                            <div className="audition-inline-drawer">
                              <div className="audition-inline-wave">
                                <button
                                  type="button"
                                  className={`sound-play-btn${playingPath === inspectTake.path && isPlaying ? " is-playing" : ""}`}
                                  aria-label={t("soundLibrary.play", { name: inspectTake.name })}
                                  onClick={() => {
                                    stopShuffle();
                                    void onPlayItem(inspectTake);
                                  }}
                                >
                                  {playingPath === inspectTake.path && isPlaying ? <Pause size="sm" /> : <Play size="sm" />}
                                </button>
                                <WaveformBars
                                  {...barsOf(inspectTake, false)}
                                  progress={progressOf(inspectTake)}
                                  onScrub={(ratio) => handleScrubItem(inspectTake, ratio)}
                                />
                              </div>

                              <div className="audition-inline-info">
                                <div className="audition-inline-metrics">
                                  <span className="audition-mono">{inspectTake.relativeAudioPath}</span>
                                  <span>{formatDuration(inspectTake.durationSec)}</span>
                                  {inspectTake.rmsDb !== undefined ? <span>RMS {inspectTake.rmsDb.toFixed(1)} dB</span> : null}
                                  {inspectTake.peakDb !== undefined ? <span>Peak {inspectTake.peakDb.toFixed(1)} dB</span> : null}
                                  {inspectTake.issues.length === 0 ? (
                                    <span className="audition-gate is-pass">{t("soundLibrary.audition.gatePass")}</span>
                                  ) : (
                                    <span className="audition-gate is-check">
                                      <TriangleAlert size="xs" />
                                      {inspectTake.issues.join(", ")}
                                    </span>
                                  )}
                                </div>
                                <div className="audition-inline-controls">
                                  <input
                                    type="text"
                                    className="sound-note-input"
                                    value={inspectNote}
                                    placeholder={t("soundLibrary.audition.notePlaceholder")}
                                    onChange={(event) => onUpdateNote(inspectTake.path, event.target.value)}
                                  />
                                  <Button
                                    size="sm"
                                    variant={inspectStatus === "keep" ? "primary" : "secondary"}
                                    onClick={() => onUpdateReview(inspectTake.path, "keep")}
                                  >
                                    <CircleCheck size="xs" />
                                    {t("soundLibrary.status.keep")}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant={inspectStatus === "redo" ? "danger" : "secondary"}
                                    onClick={() => onUpdateReview(inspectTake.path, "redo")}
                                  >
                                    <Flag size="xs" />
                                    {t("soundLibrary.status.redo")}
                                  </Button>
                                  {group.takes.length > 1 ? (
                                    <Button size="sm" variant="ghost" onClick={() => onApproveGroup(group)}>
                                      {t("soundLibrary.audition.approveAll", { count: group.takes.length })}
                                    </Button>
                                  ) : null}
                                  {inspectCompare ? (
                                    <Button size="sm" variant="ghost" onClick={() => openInDeck(group, inspectTake)}>
                                      {t("soundLibrary.audition.compareAb")}
                                    </Button>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : (
        /* CONTEXT-FIRST A/B TRIAGE DECK */
        <div className="audition-deck-layout">
          <aside className="audition-queue" aria-label={t("soundLibrary.audition.queueLabel")}>
            {familySections.map((section) => (
              <div key={section.id} className="audition-queue-group">
                <div className="audition-queue-group-title">{section.label}</div>
                {section.groups.map((group) => {
                  const gState = groupReviewState(group, reviews);
                  const ctx = describeSoundContext(group.takes[0]!, group);
                  const isCurrent = activeGroup?.id === group.id;
                  return (
                    <button
                      key={group.id}
                      type="button"
                      className={`audition-queue-item${isCurrent ? " is-active" : ""}`}
                      onClick={() => {
                        stopShuffle();
                        setActiveGroupId(group.id);
                        setActiveTakePath(group.takes[0]?.path);
                      }}
                    >
                      <span
                        className={`audition-status-dot is-${gState.hasRedo ? "redo" : gState.allKeep ? "keep" : group.hasIssues ? "flagged" : "unheard"}`}
                      />
                      <span className="audition-queue-text">
                        <span className="audition-queue-name" title={ctx.headline}>{ctx.headline}</span>
                        <span className="audition-queue-sub">
                          {group.cueBase} · {t("soundLibrary.takesCount", { count: group.takes.length })}
                        </span>
                      </span>
                      {group.hasIssues ? (
                        <span className="audition-gate is-check">{t("soundLibrary.audition.gateCheck")}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </aside>

          {activeGroup && activeTake && activeContext ? (
            <div className="audition-stage">
              {/* DIRECTOR'S CONTEXT BRIEF CARD — FIRST THING YOU SEE BEFORE WAVEFORMS */}
              <div className="audition-brief-card">
                <div className="audition-brief-top">
                  <div className="audition-stage-title-row">
                    <h3 className="audition-stage-title">{activeContext.headline}</h3>
                    <span className="audition-chip is-mono">{activeContext.cueId}</span>
                    <span className={`audition-chip is-usage-${activeGroup.usageStatus}`}>
                      {t(`soundLibrary.usage.${activeGroup.usageStatus}`)}
                    </span>
                    <span className={`audition-chip is-status-${reviewStatusOf(activeTake.path, reviews)}`}>
                      {t(`soundLibrary.status.${reviewStatusOf(activeTake.path, reviews)}`)}
                    </span>
                  </div>
                  <div className="audition-brief-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openContextEditor(activeGroup, activeTake)}
                    >
                      <Pencil size="xs" />
                      {t("soundLibrary.audition.editContext")}
                    </Button>
                    {onAskAgent ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onAskAgent(buildExplainContextPrompt(activeTake, activeGroup))}
                      >
                        <CircleHelp size="xs" />
                        {t("soundLibrary.audition.explainAction")}
                      </Button>
                    ) : null}
                  </div>
                </div>

                {editingGroupId === activeGroup.id ? (
                  renderContextEditor(activeGroup)
                ) : (
                  <div className="audition-brief-grid">
                    {activeContext.subtitle ? (
                      <div className="audition-brief-row">
                        <span className="audition-brief-label">{t("soundLibrary.audition.briefTranslation")}</span>
                        <span className="audition-brief-value">“{activeContext.subtitle}”</span>
                      </div>
                    ) : null}

                    <div className="audition-brief-row">
                      <span className="audition-brief-label">{t("soundLibrary.audition.briefWhenWhere")}</span>
                      <div className="audition-brief-value">
                        {activeTake.references.length > 0 ? (
                          <div className="audition-ref-list">
                            {activeTake.references.slice(0, 3).map((ref, i) => (
                              <div key={`${ref.file}:${ref.line}:${i}`} className="audition-ref-item">
                                {onOpenInCode ? (
                                  <button
                                    type="button"
                                    className="audition-where-link"
                                    onClick={() => onOpenInCode(ref.file)}
                                  >
                                    <Code2 size="xs" />
                                    <span>{ref.whereLabel ?? `${ref.file}:${ref.line}`}</span>
                                  </button>
                                ) : (
                                  <span className="audition-where-tag">{ref.whereLabel ?? `${ref.file}:${ref.line}`}</span>
                                )}
                                <code className="audition-trigger-code">{ref.context}</code>
                              </div>
                            ))}
                          </div>
                        ) : activeContext.where ? (
                          <span className="audition-where-tag">{activeContext.where}</span>
                        ) : (
                          <span className="audition-missing-context">{t("soundLibrary.audition.noTriggerFound")}</span>
                        )}
                      </div>
                    </div>

                    <div className="audition-brief-row">
                      <span className="audition-brief-label">{t("soundLibrary.audition.briefOrigin")}</span>
                      <span className="audition-brief-value">
                        {activeContext.sourceSummary || t(`soundLibrary.source.${activeTake.source.kind}`)}
                      </span>
                    </div>
                  </div>
                )}

                <div className="audition-stage-takes-row">
                  <div className="audition-take-tabs" role="tablist">
                    {activeGroup.takes.map((take, idx) => {
                      const status = reviewStatusOf(take.path, reviews);
                      const isSel = take.path === activeTake.path;
                      return (
                        <button
                          key={take.path}
                          type="button"
                          role="tab"
                          aria-selected={isSel}
                          className={`audition-take-tab${isSel ? " is-active" : ""} is-${status}`}
                          onClick={() => {
                            stopShuffle();
                            setActiveTakePath(take.path);
                            setCompareSide("A");
                          }}
                        >
                          <span>{t("soundLibrary.audition.takeTab", { index: idx + 1 })}</span>
                          <span className={`audition-status-dot is-${status}`} />
                        </button>
                      );
                    })}
                  </div>

                  {activeGroup.takes.length > 1 ? (
                    <Button
                      size="sm"
                      variant={shuffleGroupId === activeGroup.id ? "primary" : "secondary"}
                      onClick={() => runShuffleBag(activeGroup)}
                    >
                      {shuffleGroupId === activeGroup.id ? <Stop size="xs" /> : <RotateCcw size="xs" />}
                      {shuffleGroupId === activeGroup.id
                        ? t("soundLibrary.audition.shufflingStep", { step: shuffleStepIndex })
                        : t("soundLibrary.audition.playShuffleBag")}
                    </Button>
                  ) : null}
                </div>
              </div>

              {/* Card A: Candidate Take */}
              <div className={`audition-ab-card is-candidate${compareSide === "A" ? " is-focused" : ""}`}>
                <div className="audition-ab-header">
                  <button
                    type="button"
                    className={`audition-ab-badge is-a${compareSide === "A" ? " is-active" : ""}`}
                    onClick={() => playSide("A", true)}
                  >
                    {t("soundLibrary.audition.sideA")}
                  </button>
                  <span className="audition-mono">{activeTake.relativeAudioPath}</span>
                  <span className="audition-source-pill">
                    {formatSourceSummary(activeTake.source) || t(`soundLibrary.source.${activeTake.source.kind}`)}
                  </span>
                  <span className="audition-take-spacer" />
                  <span className="audition-metric-chip">{formatDuration(activeTake.durationSec)}</span>
                  {activeTake.rmsDb !== undefined ? (
                    <span className="audition-metric-chip">RMS {activeTake.rmsDb.toFixed(1)} dB</span>
                  ) : null}
                  {activeTake.peakDb !== undefined ? (
                    <span className="audition-metric-chip">Peak {activeTake.peakDb.toFixed(1)} dB</span>
                  ) : null}
                  {activeTake.issues.length === 0 ? (
                    <span className="audition-gate is-pass">{t("soundLibrary.audition.gatePass")}</span>
                  ) : (
                    <span className="audition-gate is-check">{activeTake.issues.join(", ")}</span>
                  )}
                </div>
                <div className="audition-ab-body">
                  <button
                    type="button"
                    className={`sound-play-btn${playingPath === activeTake.path && isPlaying ? " is-playing" : ""}`}
                    aria-label={t("soundLibrary.play", { name: activeTake.name })}
                    onClick={() => playSide("A", false)}
                  >
                    {playingPath === activeTake.path && isPlaying ? <Pause size="sm" /> : <Play size="sm" />}
                  </button>
                  <WaveformBars
                    {...barsOf(activeTake, false)}
                    progress={progressOf(activeTake)}
                    variant="candidate"
                    onScrub={(ratio) => handleScrubItem(activeTake, ratio)}
                  />
                </div>
              </div>

              {/* Card B: Reference / Compare Clip */}
              <div className={`audition-ab-card is-reference${compareSide === "B" ? " is-focused" : ""}`}>
                <div className="audition-ab-header">
                  <button
                    type="button"
                    className={`audition-ab-badge is-b${compareSide === "B" ? " is-active" : ""}`}
                    disabled={!compareItem}
                    onClick={() => playSide("B", true)}
                  >
                    {t("soundLibrary.audition.sideB")}
                  </button>
                  <select
                    className="sound-library-select audition-compare-select"
                    aria-label={t("soundLibrary.audition.compareSelect")}
                    value={compareItem?.path ?? ""}
                    onChange={(event) => setCustomComparePath(event.target.value || undefined)}
                  >
                    <option value="">{t("soundLibrary.audition.noCompare")}</option>
                    {items
                      .filter((item) => item.path !== activeTake.path)
                      .map((item) => (
                        <option key={item.path} value={item.path}>
                          {item.relativeAudioPath}
                        </option>
                      ))}
                  </select>
                  {compareItem ? (
                    <span className="audition-source-pill">
                      {formatSourceSummary(compareItem.source) || t(`soundLibrary.source.${compareItem.source.kind}`)}
                    </span>
                  ) : null}
                  <span className="audition-take-spacer" />
                  {compareItem ? (
                    <>
                      <span className="audition-metric-chip">{formatDuration(compareItem.durationSec)}</span>
                      {compareItem.rmsDb !== undefined ? (
                        <span className="audition-metric-chip">RMS {compareItem.rmsDb.toFixed(1)} dB</span>
                      ) : null}
                      {compareItem.peakDb !== undefined ? (
                        <span className="audition-metric-chip">Peak {compareItem.peakDb.toFixed(1)} dB</span>
                      ) : null}
                    </>
                  ) : null}
                </div>
                {compareItem ? (
                  <div className="audition-ab-body">
                    <button
                      type="button"
                      className={`sound-play-btn${playingPath === compareItem.path && isPlaying ? " is-playing" : ""}`}
                      aria-label={t("soundLibrary.play", { name: compareItem.name })}
                      onClick={() => playSide("B", false)}
                    >
                      {playingPath === compareItem.path && isPlaying ? <Pause size="sm" /> : <Play size="sm" />}
                    </button>
                    <WaveformBars
                      {...barsOf(compareItem, false)}
                      progress={progressOf(compareItem)}
                      variant="reference"
                      onScrub={(ratio) => handleScrubItem(compareItem, ratio)}
                    />
                  </div>
                ) : (
                  <div className="audition-ab-empty">{t("soundLibrary.audition.noCompareHint")}</div>
                )}
              </div>

              {/* Ear-Review Note + Agent Iteration */}
              <div className="audition-notes-card">
                <div className="audition-note-row">
                  <input
                    ref={noteInputRef}
                    type="text"
                    className="sound-note-input"
                    value={reviews[activeTake.path]?.note ?? ""}
                    placeholder={t("soundLibrary.audition.notePlaceholder")}
                    onChange={(event) => onUpdateNote(activeTake.path, event.target.value)}
                  />
                  {onAskAgent ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        onAskAgent(
                          buildAuditionActionPrompt(
                            activeTake,
                            reviews[activeTake.path]?.note ?? "",
                            compareItem,
                          ),
                        )
                      }
                    >
                      <MessageCircle size="xs" />
                      {t("soundLibrary.audition.regenerateWithAgent")}
                    </Button>
                  ) : null}
                </div>
              </div>

              {/* Keyboard Triage Action Bar */}
              <div className="audition-triage-bar">
                <div className="audition-shortcuts">
                  <span><Kbd>Space</Kbd> {t("soundLibrary.audition.keyPlay")}</span>
                  <span><Kbd>Tab</Kbd> {t("soundLibrary.audition.keyAb")}</span>
                  <span><Kbd>1–9</Kbd> {t("soundLibrary.audition.keyTake")}</span>
                  <span><Kbd>S</Kbd> {t("soundLibrary.audition.keyShuffle")}</span>
                </div>
                <div className="audition-triage-actions">
                  <Button
                    size="sm"
                    variant={reviewStatusOf(activeTake.path, reviews) === "redo" ? "danger" : "secondary"}
                    onClick={() => {
                      onUpdateReview(activeTake.path, "redo");
                      noteInputRef.current?.focus();
                    }}
                  >
                    <Flag size="xs" />
                    {t("soundLibrary.audition.redoAction")}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const nextId = nextAuditionGroupId(filteredGroups, activeGroup.id, reviews);
                      if (nextId) {
                        const nextGroup = filteredGroups.find((g) => g.id === nextId);
                        setActiveGroupId(nextId);
                        setActiveTakePath(nextGroup?.takes[0]?.path);
                      }
                    }}
                  >
                    <span>{t("soundLibrary.audition.nextUnheard")}</span>
                    <ArrowRight size="xs" />
                  </Button>
                  <Button size="sm" variant="primary" onClick={keepAndAdvance}>
                    <CircleCheck size="xs" />
                    {t("soundLibrary.audition.keepAndNext")}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* Sticky Bottom Batch Sign-Off Footer */}
      <footer className="audition-footer">
        <div className="audition-progress-wrap">
          <div className="audition-progress-track" role="progressbar" aria-valuenow={Math.round(progress.ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
            <span className="audition-progress-fill" style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
          </div>
          <span className="audition-progress-label">
            {t("soundLibrary.audition.progressSummary", {
              heard: progress.heard,
              total: progress.total,
              keep: progress.keep,
              redo: progress.redo,
            })}
          </span>
        </div>

        <div className="audition-footer-actions">
          {onAskAgent && progress.redo > 0 ? (
            <Button size="sm" variant="primary" onClick={onSendRedoBatch}>
              <MessageCircle size="xs" />
              {t("soundLibrary.sendRedoBatch", { count: progress.redo })}
            </Button>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
