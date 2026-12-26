import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { nextLinearIndex } from "../../core/book";
import type { Book } from "../../core/types";
import {
  clampTtsRate,
  mimeForAudioFormat,
  nextTtsRatePreset,
} from "../../core/tts/preferences";
import { findSentenceIndexAtOffset, segmentChapterText } from "../../core/tts/segmenter";
import type {
  SaveTtsOnlineConfigInput,
  TtsBackendKind,
  TtsNativeStatus,
  TtsOnlineConfig,
  TtsPlaybackStatus,
  TtsPreferences,
  TtsSentence,
  TtsSleepTimerChoice,
} from "../../core/tts/types";
import {
  cancelOnlineTtsRequest,
  clearOnlineTtsApiKey,
  EMPTY_ONLINE_TTS_CONFIG,
  getOnlineTtsConfig,
  probeNativeTtsStatus,
  readTtsPreferences,
  saveOnlineTtsConfig,
  speakNativeTtsUtterance,
  stopNativeTts,
  synthesizeNativeTtsWav,
  synthesizeOnlineTtsAudio,
  writeTtsPreferences,
} from "../../platform/tts";
import type { ReaderHandle } from "../../ui/ReaderView";

export interface UseTtsControllerOptions {
  readonly open: boolean;
  readonly book: Book;
  readonly bookKey: string;
  readonly spineIndex: number;
  readonly readerDisplayReady: boolean;
  readonly readerRef: MutableRefObject<ReaderHandle | null>;
  readonly onAdvanceChapter: (nextSpineIndex: number) => void;
}

interface PrefetchedAudio {
  readonly chapterPath: string;
  readonly sentenceIndex: number;
  readonly requestId: string;
  readonly promise: Promise<{ url: string; mime: string }>;
  resolvedUrl?: string;
}

function errorCodeFrom(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return raw.trim() || "generic";
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function useTtsController({
  open,
  book,
  bookKey,
  spineIndex,
  readerDisplayReady,
  readerRef,
  onAdvanceChapter,
}: UseTtsControllerOptions) {
  const [preferences, setPreferences] = useState<TtsPreferences>(() => readTtsPreferences());
  const [nativeStatus, setNativeStatus] = useState<TtsNativeStatus | null>(null);
  const [probingNative, setProbingNative] = useState(false);
  const [onlineConfig, setOnlineConfig] = useState<TtsOnlineConfig>(EMPTY_ONLINE_TTS_CONFIG);

  const [status, setStatus] = useState<TtsPlaybackStatus>("idle");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [infoKey, setInfoKey] = useState<"emptyChapter" | "bookEnd" | "sleepEnded" | null>(null);
  const [sentences, setSentences] = useState<readonly TtsSentence[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [sleepChoice, setSleepChoice] = useState<TtsSleepTimerChoice>(0);
  const [sleepRemainingSec, setSleepRemainingSec] = useState<number | null>(null);

  const prefsRef = useRef(preferences);
  prefsRef.current = preferences;
  const nativeStatusRef = useRef(nativeStatus);
  nativeStatusRef.current = nativeStatus;
  const onlineConfigRef = useRef(onlineConfig);
  onlineConfigRef.current = onlineConfig;
  const bookRef = useRef(book);
  bookRef.current = book;
  const spineRef = useRef(spineIndex);
  spineRef.current = spineIndex;
  const onAdvanceRef = useRef(onAdvanceChapter);
  onAdvanceRef.current = onAdvanceChapter;
  const sleepChoiceRef = useRef(sleepChoice);
  sleepChoiceRef.current = sleepChoice;

  const chapterPathRef = useRef<string | null>(null);
  const chapterSpineRef = useRef<number | null>(null);
  const sentencesRef = useRef<readonly TtsSentence[]>([]);
  const currentIndexRef = useRef(0);
  const sessionTokenRef = useRef(0);
  const requestSeqRef = useRef(0);
  const activeOnlineReqRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const prefetchRef = useRef<PrefetchedAudio | null>(null);
  const pendingAdvanceSpineRef = useRef<number | null>(null);
  const sleepDeadlineRef = useRef<number | null>(null);

  const nextRequestId = () => {
    requestSeqRef.current += 1;
    return `tts-${Date.now().toString(36)}-${requestSeqRef.current}`;
  };

  const disposePrefetch = useCallback(() => {
    const current = prefetchRef.current;
    prefetchRef.current = null;
    if (!current) return;
    if (current.requestId) void cancelOnlineTtsRequest(current.requestId);
    if (current.resolvedUrl) {
      URL.revokeObjectURL(current.resolvedUrl);
    } else {
      void current.promise.then((res) => URL.revokeObjectURL(res.url)).catch(() => {
        // Ignored: cancelled prefetch cleanup.
      });
    }
  }, []);

  const stopAudioElement = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  const cancelInFlight = useCallback(() => {
    sessionTokenRef.current += 1;
    pendingAdvanceSpineRef.current = null;
    if (activeOnlineReqRef.current) {
      const id = activeOnlineReqRef.current;
      activeOnlineReqRef.current = null;
      void cancelOnlineTtsRequest(id);
    }
    disposePrefetch();
    stopAudioElement();
    void stopNativeTts().catch(() => {
      // Best-effort OS speech cancellation.
    });
  }, [disposePrefetch, stopAudioElement]);

  const stopAll = useCallback(
    (options?: { keepPosition?: boolean; clearHighlight?: boolean }) => {
      cancelInFlight();
      if (options?.clearHighlight !== false) {
        readerRef.current?.clearTtsHighlight?.();
      }
      if (!options?.keepPosition) {
        chapterPathRef.current = null;
        chapterSpineRef.current = null;
        sentencesRef.current = [];
        currentIndexRef.current = 0;
        setSentences([]);
        setCurrentIndex(0);
      }
      setStatus("idle");
    },
    [cancelInFlight, readerRef],
  );

  const refreshNativeStatus = useCallback(async () => {
    setProbingNative(true);
    try {
      const result = await probeNativeTtsStatus();
      setNativeStatus(result);
      nativeStatusRef.current = result;
      return result;
    } catch {
      const fallback: TtsNativeStatus = {
        available: false,
        mode: "speak",
        engineName: null,
        reason: "no-engine",
        voices: [],
      };
      setNativeStatus(fallback);
      nativeStatusRef.current = fallback;
      return fallback;
    } finally {
      setProbingNative(false);
    }
  }, []);

  const refreshOnlineConfig = useCallback(async () => {
    try {
      const cfg = await getOnlineTtsConfig();
      setOnlineConfig(cfg);
      onlineConfigRef.current = cfg;
      return cfg;
    } catch {
      return onlineConfigRef.current;
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshNativeStatus();
    void refreshOnlineConfig();
  }, [open, refreshNativeStatus, refreshOnlineConfig]);

  const updatePreferences = useCallback((patch: Partial<TtsPreferences>) => {
    setPreferences((prev) => {
      const next: TtsPreferences = {
        ...prev,
        ...patch,
        rate: patch.rate !== undefined ? clampTtsRate(patch.rate) : prev.rate,
      };
      prefsRef.current = next;
      writeTtsPreferences(next);
      return next;
    });
  }, []);

  const fetchAudioBlob = useCallback(
    async (
      backend: TtsBackendKind,
      text: string,
      requestId: string,
    ): Promise<{ url: string; mime: string }> => {
      const prefs = prefsRef.current;
      if (backend === "native") {
        const buffer = await synthesizeNativeTtsWav(text, prefs.nativeVoiceId || undefined, prefs.rate);
        const blob = new Blob([buffer], { type: "audio/wav" });
        return { url: URL.createObjectURL(blob), mime: "audio/wav" };
      }
      const cfg = onlineConfigRef.current;
      const buffer = await synthesizeOnlineTtsAudio(requestId, text, {
        voice: cfg.voice,
        speed: prefs.rate,
      });
      const mime = mimeForAudioFormat(cfg.responseFormat);
      const blob = new Blob([buffer], { type: mime });
      return { url: URL.createObjectURL(blob), mime };
    },
    [],
  );

  const schedulePrefetch = useCallback(
    (chapterPath: string, list: readonly TtsSentence[], nextIdx: number, backend: TtsBackendKind) => {
      disposePrefetch();
      if (nextIdx >= list.length) return;
      const usesStream =
        backend === "online" || nativeStatusRef.current?.mode === "synthesize";
      if (!usesStream) return;
      const reqId = backend === "online" ? nextRequestId() : "";
      const entry: PrefetchedAudio = {
        chapterPath,
        sentenceIndex: nextIdx,
        requestId: reqId,
        promise: fetchAudioBlob(backend, list[nextIdx].text, reqId).then((res) => {
          entry.resolvedUrl = res.url;
          return res;
        }),
      };
      prefetchRef.current = entry;
    },
    [disposePrefetch, fetchAudioBlob],
  );

  const playBlobUrl = useCallback(
    (url: string, token: number): Promise<"done" | "stopped"> =>
      new Promise((resolve, reject) => {
        if (sessionTokenRef.current !== token) {
          URL.revokeObjectURL(url);
          resolve("stopped");
          return;
        }
        stopAudioElement();
        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        activeBlobUrlRef.current = url;
        audio.src = url;
        audio.playbackRate = 1.0;
        let settled = false;
        const done = (outcome: "done" | "stopped") => {
          if (settled) return;
          settled = true;
          audio.onended = null;
          audio.onerror = null;
          resolve(outcome);
        };
        audio.onended = () => done("done");
        audio.onerror = () => {
          if (settled) return;
          settled = true;
          audio.onended = null;
          audio.onerror = null;
          if (sessionTokenRef.current !== token) {
            resolve("stopped");
          } else {
            reject(new Error("generic"));
          }
        };
        void audio.play().catch((err) => {
          if (settled) return;
          settled = true;
          if (sessionTokenRef.current !== token) {
            resolve("stopped");
          } else {
            reject(err);
          }
        });
      }),
    [stopAudioElement],
  );

  const playFromIndexRef = useRef<(idx: number) => Promise<void>>(async () => {});

  const playFromIndex = useCallback(
    async (startIdx: number) => {
      const list = sentencesRef.current;
      const chapterPath = chapterPathRef.current;
      if (!chapterPath || list.length === 0) {
        setInfoKey("emptyChapter");
        setStatus("idle");
        return;
      }

      cancelInFlight();
      const token = sessionTokenRef.current;
      setErrorCode(null);
      setInfoKey(null);

      let backend = prefsRef.current.backend;
      if (backend === "native") {
        let probed = nativeStatusRef.current;
        if (!probed) probed = await refreshNativeStatus();
        if (sessionTokenRef.current !== token) return;
        if (!probed.available) {
          setErrorCode(probed.reason || "no-engine");
          setStatus("error");
          return;
        }
      } else {
        let cfg = onlineConfigRef.current;
        if (!cfg.baseUrl) cfg = await refreshOnlineConfig();
        if (sessionTokenRef.current !== token) return;
        if (!cfg.baseUrl.trim()) {
          setErrorCode("not-configured");
          setStatus("error");
          return;
        }
      }

      const clampedStart = Math.max(0, Math.min(list.length - 1, startIdx));
      for (let i = clampedStart; i < list.length; i += 1) {
        if (sessionTokenRef.current !== token) return;
        const sentence = list[i];
        currentIndexRef.current = i;
        setCurrentIndex(i);

        if (prefsRef.current.followHighlight) {
          readerRef.current?.setTtsHighlight?.(
            chapterPath,
            sentence.startOffset,
            sentence.endOffset,
            { reveal: true },
          );
        } else {
          readerRef.current?.clearTtsHighlight?.();
        }

        backend = prefsRef.current.backend;
        const usesStream =
          backend === "online" || nativeStatusRef.current?.mode === "synthesize";

        try {
          if (usesStream) {
            let audioAsset: { url: string; mime: string };
            const cached = prefetchRef.current;
            if (
              cached &&
              cached.chapterPath === chapterPath &&
              cached.sentenceIndex === i
            ) {
              prefetchRef.current = null;
              setStatus("loading");
              audioAsset = await cached.promise;
            } else {
              disposePrefetch();
              setStatus("loading");
              const reqId = backend === "online" ? nextRequestId() : "";
              if (reqId) activeOnlineReqRef.current = reqId;
              try {
                audioAsset = await fetchAudioBlob(backend, sentence.text, reqId);
              } finally {
                if (activeOnlineReqRef.current === reqId) activeOnlineReqRef.current = null;
              }
            }

            if (sessionTokenRef.current !== token) {
              URL.revokeObjectURL(audioAsset.url);
              return;
            }
            schedulePrefetch(chapterPath, list, i + 1, backend);
            setStatus("playing");
            const outcome = await playBlobUrl(audioAsset.url, token);
            if (sessionTokenRef.current !== token || outcome !== "done") return;
          } else {
            setStatus("playing");
            const uttId = nextRequestId();
            const outcome = await speakNativeTtsUtterance(
              uttId,
              sentence.text,
              prefsRef.current.nativeVoiceId || undefined,
              prefsRef.current.rate,
            );
            if (sessionTokenRef.current !== token || outcome !== "done") return;
          }
        } catch (error) {
          if (sessionTokenRef.current !== token) return;
          const code = errorCodeFrom(error);
          if (code === "cancelled") return;
          setErrorCode(code);
          setStatus("error");
          return;
        }
      }

      if (sessionTokenRef.current !== token) return;
      disposePrefetch();
      readerRef.current?.clearTtsHighlight?.();

      if (sleepChoiceRef.current === -1) {
        setSleepChoice(0);
        setSleepRemainingSec(null);
        sleepDeadlineRef.current = null;
        setInfoKey("sleepEnded");
        setStatus("idle");
        return;
      }

      if (prefsRef.current.autoAdvanceChapter) {
        const nextSpine = nextLinearIndex(bookRef.current, spineRef.current, 1);
        if (nextSpine >= 0) {
          pendingAdvanceSpineRef.current = nextSpine;
          setStatus("loading");
          onAdvanceRef.current(nextSpine);
          return;
        }
      }

      setInfoKey("bookEnd");
      setStatus("idle");
    },
    [
      cancelInFlight,
      disposePrefetch,
      fetchAudioBlob,
      playBlobUrl,
      readerRef,
      refreshNativeStatus,
      refreshOnlineConfig,
      schedulePrefetch,
    ],
  );
  playFromIndexRef.current = playFromIndex;

  const loadCurrentChapterAndPlay = useCallback(
    (options?: { fromStart?: boolean }) => {
      const data = readerRef.current?.readTtsChapterText?.();
      if (!data) {
        setInfoKey("emptyChapter");
        setStatus("idle");
        return;
      }
      const parsed = segmentChapterText(data.text, data.lang);
      chapterPathRef.current = data.chapterPath;
      chapterSpineRef.current = data.spineIndex;
      sentencesRef.current = parsed;
      setSentences(parsed);
      if (parsed.length === 0) {
        setCurrentIndex(0);
        setInfoKey("emptyChapter");
        setStatus("idle");
        return;
      }
      const startIdx = options?.fromStart
        ? 0
        : findSentenceIndexAtOffset(parsed, data.visibleStartOffset);
      currentIndexRef.current = startIdx;
      setCurrentIndex(startIdx);
      void playFromIndexRef.current(startIdx);
    },
    [readerRef],
  );

  // Resume automatically after TTS triggered a chapter advance and the new chapter finished layout.
  useEffect(() => {
    const target = pendingAdvanceSpineRef.current;
    if (target !== null) {
      if (!open || !readerDisplayReady || spineIndex !== target) return;
      pendingAdvanceSpineRef.current = null;
      loadCurrentChapterAndPlay({ fromStart: true });
      return;
    }
    // User manually jumped to a different chapter: stop stale chapter playback cleanly.
    if (open && chapterSpineRef.current !== null && spineIndex !== chapterSpineRef.current) {
      stopAll({ keepPosition: false, clearHighlight: true });
    }
  }, [open, readerDisplayReady, spineIndex, loadCurrentChapterAndPlay, stopAll]);

  // Countdown tick for timed sleep timer.
  useEffect(() => {
    if (sleepChoice <= 0 || (status !== "playing" && status !== "loading")) {
      return;
    }
    if (!sleepDeadlineRef.current) {
      sleepDeadlineRef.current = Date.now() + sleepChoice * 60_000;
    }
    const tick = () => {
      const deadline = sleepDeadlineRef.current;
      if (!deadline) return;
      const leftSec = Math.ceil((deadline - Date.now()) / 1000);
      if (leftSec <= 0) {
        sleepDeadlineRef.current = null;
        setSleepChoice(0);
        setSleepRemainingSec(null);
        stopAll({ keepPosition: true, clearHighlight: false });
        setStatus("paused");
        setInfoKey("sleepEnded");
      } else {
        setSleepRemainingSec(leftSec);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [sleepChoice, status, stopAll]);

  // Stop & clear when switching books or closing the TTS bar.
  useEffect(() => {
    if (!open) {
      stopAll({ keepPosition: false, clearHighlight: true });
      setErrorCode(null);
      setInfoKey(null);
      setSleepChoice(0);
      setSleepRemainingSec(null);
      sleepDeadlineRef.current = null;
    }
  }, [open, stopAll]);

  useEffect(() => {
    stopAll({ keepPosition: false, clearHighlight: true });
    setErrorCode(null);
    setInfoKey(null);
  }, [bookKey, stopAll]);

  const clearHighlight = useCallback(() => {
    readerRef.current?.clearTtsHighlight?.();
  }, [readerRef]);

  useEffect(() => {
    const onPageHide = () => {
      cancelInFlight();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      cancelInFlight();
      clearHighlight();
    };
  }, [cancelInFlight, clearHighlight]);

  const togglePlayPause = useCallback(() => {
    if (status === "playing") {
      const audio = audioRef.current;
      const usesStream =
        prefsRef.current.backend === "online" || nativeStatusRef.current?.mode === "synthesize";
      if (usesStream && audio && !audio.paused && activeBlobUrlRef.current) {
        audio.pause();
        setStatus("paused");
      } else {
        cancelInFlight();
        setStatus("paused");
      }
      return;
    }
    if (status === "loading") {
      cancelInFlight();
      setStatus("paused");
      return;
    }
    if (status === "paused") {
      const audio = audioRef.current;
      const usesStream =
        prefsRef.current.backend === "online" || nativeStatusRef.current?.mode === "synthesize";
      if (usesStream && audio && audio.paused && activeBlobUrlRef.current) {
        setStatus("playing");
        void audio.play().catch(() => {
          void playFromIndexRef.current(currentIndexRef.current);
        });
      } else if (sentencesRef.current.length > 0 && chapterPathRef.current) {
        void playFromIndexRef.current(currentIndexRef.current);
      } else {
        loadCurrentChapterAndPlay();
      }
      return;
    }
    loadCurrentChapterAndPlay();
  }, [status, cancelInFlight, loadCurrentChapterAndPlay]);

  const stepSentence = useCallback(
    (delta: -1 | 1) => {
      if (sentencesRef.current.length === 0) {
        loadCurrentChapterAndPlay();
        return;
      }
      const nextIdx = currentIndexRef.current + delta;
      if (nextIdx < 0) {
        void playFromIndexRef.current(0);
        return;
      }
      if (nextIdx >= sentencesRef.current.length) {
        const nextSpine = nextLinearIndex(bookRef.current, spineRef.current, 1);
        if (nextSpine >= 0) {
          cancelInFlight();
          pendingAdvanceSpineRef.current = nextSpine;
          setStatus("loading");
          onAdvanceRef.current(nextSpine);
        }
        return;
      }
      void playFromIndexRef.current(nextIdx);
    },
    [cancelInFlight, loadCurrentChapterAndPlay],
  );

  const applyPlaybackSettingChange = useCallback(
    (shouldRestartIfActive: boolean) => {
      disposePrefetch();
      if (shouldRestartIfActive && (status === "playing" || status === "loading")) {
        void playFromIndexRef.current(currentIndexRef.current);
      } else if (status === "paused") {
        stopAudioElement();
      }
    },
    [disposePrefetch, status, stopAudioElement],
  );

  const cycleRate = useCallback(() => {
    const next = nextTtsRatePreset(prefsRef.current.rate);
    updatePreferences({ rate: next });
    applyPlaybackSettingChange(true);
  }, [applyPlaybackSettingChange, updatePreferences]);

  const setRate = useCallback(
    (rate: number) => {
      updatePreferences({ rate });
      applyPlaybackSettingChange(true);
    },
    [applyPlaybackSettingChange, updatePreferences],
  );

  const setBackend = useCallback(
    (backend: TtsBackendKind) => {
      updatePreferences({ backend });
      setErrorCode(null);
      applyPlaybackSettingChange(true);
    },
    [applyPlaybackSettingChange, updatePreferences],
  );

  const setNativeVoiceId = useCallback(
    (nativeVoiceId: string) => {
      updatePreferences({ nativeVoiceId });
      applyPlaybackSettingChange(prefsRef.current.backend === "native");
    },
    [applyPlaybackSettingChange, updatePreferences],
  );

  const selectSleepChoice = useCallback((choice: TtsSleepTimerChoice) => {
    setSleepChoice(choice);
    if (choice > 0) {
      sleepDeadlineRef.current = Date.now() + choice * 60_000;
      setSleepRemainingSec(choice * 60);
    } else {
      sleepDeadlineRef.current = null;
      setSleepRemainingSec(null);
    }
  }, []);

  const saveOnlineSettings = useCallback(async (input: SaveTtsOnlineConfigInput) => {
    const saved = await saveOnlineTtsConfig(input);
    setOnlineConfig(saved);
    onlineConfigRef.current = saved;
    setErrorCode(null);
    return saved;
  }, []);

  const clearOnlineKey = useCallback(async () => {
    const saved = await clearOnlineTtsApiKey();
    setOnlineConfig(saved);
    onlineConfigRef.current = saved;
    return saved;
  }, []);

  const runOnlineTest = useCallback(async (sampleText: string) => {
    const playReqId = nextRequestId();
    const audioAsset = await fetchAudioBlob("online", sampleText, playReqId);
    const testAudio = new Audio(audioAsset.url);
    testAudio.onended = () => URL.revokeObjectURL(audioAsset.url);
    testAudio.onerror = () => URL.revokeObjectURL(audioAsset.url);
    void testAudio.play().catch(() => {
      URL.revokeObjectURL(audioAsset.url);
    });
    return 1;
  }, [fetchAudioBlob]);

  const currentSentence = sentences[currentIndex] ?? null;

  return {
    preferences,
    nativeStatus,
    probingNative,
    onlineConfig,
    status,
    errorCode,
    infoKey,
    sentences,
    currentIndex,
    currentSentence,
    sleepChoice,
    sleepRemainingLabel: sleepRemainingSec !== null ? formatClock(sleepRemainingSec) : null,
    togglePlayPause,
    stepSentence,
    cycleRate,
    setRate,
    setBackend,
    setNativeVoiceId,
    setAutoAdvance: (autoAdvanceChapter: boolean) => updatePreferences({ autoAdvanceChapter }),
    setFollowHighlight: (followHighlight: boolean) => {
      updatePreferences({ followHighlight });
      if (!followHighlight) readerRef.current?.clearTtsHighlight?.();
    },
    selectSleepChoice,
    refreshNativeStatus,
    saveOnlineSettings,
    clearOnlineKey,
    runOnlineTest,
    stopAll,
  };
}
