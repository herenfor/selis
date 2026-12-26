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
  TtsRubyMode,
  TtsSentence,
  TtsSleepTimerChoice,
} from "../../core/tts/types";
import {
  cancelOnlineTtsRequest,
  clearOnlineTtsApiKey,
  controlNativeTtsQueue,
  EMPTY_ONLINE_TTS_CONFIG,
  getOnlineTtsConfig,
  probeNativeTtsStatus,
  readTtsPreferences,
  saveOnlineTtsConfig,
  speakNativeTtsUtterance,
  startNativeTtsQueue,
  stopNativeTts,
  synthesizeNativeTtsWav,
  synthesizeOnlineTtsAudio,
  waitNativeTtsQueueState,
  writeTtsPreferences,
} from "../../platform/tts";
import type { ReaderHandle } from "../../ui/ReaderView";

export interface UseTtsControllerOptions {
  readonly open: boolean;
  readonly book: Book;
  readonly bookKey: string;
  readonly chapterTitle: string;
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

const MAX_CONSECUTIVE_EMPTY_CHAPTERS = 24;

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
  chapterTitle,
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
  const [infoKey, setInfoKey] = useState<"emptyChapter" | "skippingEmpty" | "bookEnd" | "sleepEnded" | null>(null);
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
  const chapterTitleRef = useRef(chapterTitle);
  chapterTitleRef.current = chapterTitle;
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
  const activeQueueSessionRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const prefetchRef = useRef<PrefetchedAudio | null>(null);
  const pendingAdvanceSpineRef = useRef<number | null>(null);
  const emptySkipCountRef = useRef(0);
  const sleepDeadlineRef = useRef<number | null>(null);

  const nextRequestId = () => {
    requestSeqRef.current += 1;
    return `tts-${Date.now().toString(36)}-${requestSeqRef.current}`;
  };

  const usesNativeQueue = () =>
    prefsRef.current.backend === "native" && nativeStatusRef.current?.mode === "queue";

  const usesAudioStream = () =>
    prefsRef.current.backend === "online" || nativeStatusRef.current?.mode === "synthesize";

  const applySentenceHighlight = useCallback(
    (chapterPath: string, sentence: TtsSentence | undefined) => {
      if (!sentence || !prefsRef.current.followHighlight) {
        readerRef.current?.clearTtsHighlight?.();
        return;
      }
      readerRef.current?.setTtsHighlight?.(
        chapterPath,
        sentence.startOffset,
        sentence.endOffset,
        { reveal: true },
      );
    },
    [readerRef],
  );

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
    activeQueueSessionRef.current = null;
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
      emptySkipCountRef.current = 0;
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
      spokenText: string,
      requestId: string,
    ): Promise<{ url: string; mime: string }> => {
      const prefs = prefsRef.current;
      if (backend === "native") {
        const buffer = await synthesizeNativeTtsWav(spokenText, prefs.nativeVoiceId || undefined, prefs.rate);
        const blob = new Blob([buffer], { type: "audio/wav" });
        return { url: URL.createObjectURL(blob), mime: "audio/wav" };
      }
      const cfg = onlineConfigRef.current;
      const buffer = await synthesizeOnlineTtsAudio(requestId, spokenText, {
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
      const isStream = backend === "online" || nativeStatusRef.current?.mode === "synthesize";
      if (!isStream) return;
      const reqId = backend === "online" ? nextRequestId() : "";
      const entry: PrefetchedAudio = {
        chapterPath,
        sentenceIndex: nextIdx,
        requestId: reqId,
        promise: fetchAudioBlob(backend, list[nextIdx].spokenText, reqId).then((res) => {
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
          if (sessionTokenRef.current !== token) resolve("stopped");
          else reject(new Error("generic"));
        };
        void audio.play().catch((err) => {
          if (settled) return;
          settled = true;
          if (sessionTokenRef.current !== token) resolve("stopped");
          else reject(err);
        });
      }),
    [stopAudioElement],
  );

  const finishChapter = useCallback(
    (token: number) => {
      if (sessionTokenRef.current !== token) return;
      disposePrefetch();
      readerRef.current?.clearTtsHighlight?.();

      if (sleepChoiceRef.current === -1) {
        setSleepChoice(0);
        setSleepRemainingSec(null);
        sleepDeadlineRef.current = null;
        activeQueueSessionRef.current = null;
        void stopNativeTts().catch(() => {
          // Best-effort cleanup.
        });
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

      activeQueueSessionRef.current = null;
      void stopNativeTts().catch(() => {
        // Best-effort cleanup.
      });
      setInfoKey("bookEnd");
      setStatus("idle");
    },
    [disposePrefetch, readerRef],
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

      // Android native background chapter queue (ForegroundService + MediaSession).
      if (backend === "native" && nativeStatusRef.current?.mode === "queue") {
        const queueSessionId = nextRequestId();
        activeQueueSessionRef.current = queueSessionId;
        currentIndexRef.current = clampedStart;
        setCurrentIndex(clampedStart);
        applySentenceHighlight(chapterPath, list[clampedStart]);
        setStatus("playing");

        try {
          let snap = await startNativeTtsQueue({
            sessionId: queueSessionId,
            bookTitle: bookRef.current.metadata.title || "SeLis",
            chapterTitle: chapterTitleRef.current || "",
            sentences: list.map((item) => item.spokenText),
            startIndex: clampedStart,
            voiceId: prefsRef.current.nativeVoiceId || null,
            rate: prefsRef.current.rate,
          });
          while (sessionTokenRef.current === token && activeQueueSessionRef.current === queueSessionId) {
            if (snap.sessionId === queueSessionId) {
              if (snap.index >= 0 && snap.index < list.length && snap.index !== currentIndexRef.current) {
                currentIndexRef.current = snap.index;
                setCurrentIndex(snap.index);
                applySentenceHighlight(chapterPath, list[snap.index]);
              }
              if (snap.status === "playing") {
                setStatus("playing");
              } else if (snap.status === "paused") {
                setStatus("paused");
              } else if (snap.status === "chapter-done") {
                finishChapter(token);
                return;
              } else if (snap.status === "stopped" || snap.status === "idle") {
                activeQueueSessionRef.current = null;
                readerRef.current?.clearTtsHighlight?.();
                setStatus("idle");
                return;
              } else if (snap.status === "error") {
                activeQueueSessionRef.current = null;
                setErrorCode(snap.error || "native-tts-failed");
                setStatus("error");
                return;
              }
            }
            snap = await waitNativeTtsQueueState(snap.seq, 15_000);
          }
        } catch (error) {
          if (sessionTokenRef.current !== token) return;
          activeQueueSessionRef.current = null;
          setErrorCode(errorCodeFrom(error));
          setStatus("error");
        }
        return;
      }

      // Stream mode (Windows WinRT WAV / Online API) or single-utterance speak mode (Linux / Web).
      for (let i = clampedStart; i < list.length; i += 1) {
        if (sessionTokenRef.current !== token) return;
        const sentence = list[i];
        currentIndexRef.current = i;
        setCurrentIndex(i);
        applySentenceHighlight(chapterPath, sentence);

        backend = prefsRef.current.backend;
        const isStream = backend === "online" || nativeStatusRef.current?.mode === "synthesize";

        try {
          if (isStream) {
            let audioAsset: { url: string; mime: string };
            const cached = prefetchRef.current;
            if (cached && cached.chapterPath === chapterPath && cached.sentenceIndex === i) {
              prefetchRef.current = null;
              setStatus("loading");
              audioAsset = await cached.promise;
            } else {
              disposePrefetch();
              setStatus("loading");
              const reqId = backend === "online" ? nextRequestId() : "";
              if (reqId) activeOnlineReqRef.current = reqId;
              try {
                audioAsset = await fetchAudioBlob(backend, sentence.spokenText, reqId);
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
              sentence.spokenText,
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

      finishChapter(token);
    },
    [
      applySentenceHighlight,
      cancelInFlight,
      disposePrefetch,
      fetchAudioBlob,
      finishChapter,
      playBlobUrl,
      readerRef,
      refreshNativeStatus,
      refreshOnlineConfig,
      schedulePrefetch,
    ],
  );
  playFromIndexRef.current = playFromIndex;

  const loadCurrentChapterAndPlay = useCallback(
    (options?: { fromStart?: boolean; preserveOffset?: number }) => {
      const prefs = prefsRef.current;
      const data = readerRef.current?.readTtsChapterText?.({
        skipFootnotes: prefs.skipFootnotes,
        rubyMode: prefs.rubyMode,
      });
      const parsed = data ? segmentChapterText(data.text, data.lang, data.replacements) : [];

      if (!data || parsed.length === 0) {
        // Auto-skip illustration/cover/blank chapters during continuous listening.
        if (prefs.autoAdvanceChapter && emptySkipCountRef.current < MAX_CONSECUTIVE_EMPTY_CHAPTERS) {
          const nextSpine = nextLinearIndex(bookRef.current, spineRef.current, 1);
          if (nextSpine >= 0) {
            emptySkipCountRef.current += 1;
            pendingAdvanceSpineRef.current = nextSpine;
            setInfoKey("skippingEmpty");
            setStatus("loading");
            onAdvanceRef.current(nextSpine);
            return;
          }
        }
        emptySkipCountRef.current = 0;
        setSentences([]);
        setCurrentIndex(0);
        setInfoKey(emptySkipCountRef.current > 0 ? "bookEnd" : "emptyChapter");
        setStatus("idle");
        return;
      }

      emptySkipCountRef.current = 0;
      chapterPathRef.current = data.chapterPath;
      chapterSpineRef.current = data.spineIndex;
      sentencesRef.current = parsed;
      setSentences(parsed);

      const startIdx = options?.fromStart
        ? 0
        : findSentenceIndexAtOffset(
            parsed,
            options?.preserveOffset !== undefined ? options.preserveOffset : data.visibleStartOffset,
          );
      currentIndexRef.current = startIdx;
      setCurrentIndex(startIdx);
      void playFromIndexRef.current(startIdx);
    },
    [readerRef],
  );

  // Resume automatically after TTS triggered a chapter advance (or empty-chapter skip).
  useEffect(() => {
    const target = pendingAdvanceSpineRef.current;
    if (target !== null) {
      if (!open || !readerDisplayReady || spineIndex !== target) return;
      pendingAdvanceSpineRef.current = null;
      loadCurrentChapterAndPlay({ fromStart: true });
      return;
    }
    if (open && chapterSpineRef.current !== null && spineIndex !== chapterSpineRef.current) {
      stopAll({ keepPosition: false, clearHighlight: true });
    }
  }, [open, readerDisplayReady, spineIndex, loadCurrentChapterAndPlay, stopAll]);

  // Countdown tick for timed sleep timer.
  useEffect(() => {
    if (sleepChoice <= 0 || (status !== "playing" && status !== "loading")) return;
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
        if (usesNativeQueue() && activeQueueSessionRef.current) {
          void controlNativeTtsQueue("pause").catch(() => {
            // Best-effort pause.
          });
        } else {
          stopAll({ keepPosition: true, clearHighlight: false });
        }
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
      // On Android background queue mode, keep ForegroundService speaking across screen lock.
      if (usesNativeQueue() && activeQueueSessionRef.current) return;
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
    if (usesNativeQueue() && activeQueueSessionRef.current) {
      if (status === "playing") {
        setStatus("paused");
        void controlNativeTtsQueue("pause").catch(() => {
          // Best-effort pause.
        });
        return;
      }
      if (status === "paused") {
        setStatus("playing");
        void controlNativeTtsQueue("resume", {
          rate: prefsRef.current.rate,
          voiceId: prefsRef.current.nativeVoiceId || null,
        }).catch(() => {
          void playFromIndexRef.current(currentIndexRef.current);
        });
        return;
      }
    }

    if (status === "playing") {
      const audio = audioRef.current;
      if (usesAudioStream() && audio && !audio.paused && activeBlobUrlRef.current) {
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
      if (usesAudioStream() && audio && audio.paused && activeBlobUrlRef.current) {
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

  const jumpToSentence = useCallback(
    (targetIdx: number) => {
      if (sentencesRef.current.length === 0) {
        loadCurrentChapterAndPlay();
        return;
      }
      const clamped = Math.max(0, Math.min(sentencesRef.current.length - 1, targetIdx));
      if (usesNativeQueue() && activeQueueSessionRef.current) {
        currentIndexRef.current = clamped;
        setCurrentIndex(clamped);
        if (chapterPathRef.current) {
          applySentenceHighlight(chapterPathRef.current, sentencesRef.current[clamped]);
        }
        setStatus("playing");
        void controlNativeTtsQueue("seek", {
          index: clamped,
          rate: prefsRef.current.rate,
          voiceId: prefsRef.current.nativeVoiceId || null,
        }).catch(() => {
          void playFromIndexRef.current(clamped);
        });
        return;
      }
      void playFromIndexRef.current(clamped);
    },
    [applySentenceHighlight, loadCurrentChapterAndPlay],
  );

  const stepSentence = useCallback(
    (delta: -1 | 1) => {
      if (sentencesRef.current.length === 0) {
        loadCurrentChapterAndPlay();
        return;
      }
      const nextIdx = currentIndexRef.current + delta;
      if (nextIdx < 0) {
        jumpToSentence(0);
        return;
      }
      if (nextIdx >= sentencesRef.current.length) {
        const nextSpine = nextLinearIndex(bookRef.current, spineRef.current, 1);
        if (nextSpine >= 0) {
          cancelInFlight();
          emptySkipCountRef.current = 0;
          pendingAdvanceSpineRef.current = nextSpine;
          setStatus("loading");
          onAdvanceRef.current(nextSpine);
        }
        return;
      }
      jumpToSentence(nextIdx);
    },
    [cancelInFlight, jumpToSentence, loadCurrentChapterAndPlay],
  );

  const stepChapter = useCallback(
    (delta: -1 | 1) => {
      const targetSpine = nextLinearIndex(bookRef.current, spineRef.current, delta);
      if (targetSpine < 0) return;
      cancelInFlight();
      emptySkipCountRef.current = 0;
      pendingAdvanceSpineRef.current = targetSpine;
      setStatus("loading");
      onAdvanceRef.current(targetSpine);
    },
    [cancelInFlight],
  );

  const applyPlaybackSettingChange = useCallback(
    (shouldRestartIfActive: boolean) => {
      disposePrefetch();
      if (shouldRestartIfActive && (status === "playing" || status === "loading")) {
        if (usesNativeQueue() && activeQueueSessionRef.current) {
          void controlNativeTtsQueue("seek", {
            index: currentIndexRef.current,
            rate: prefsRef.current.rate,
            voiceId: prefsRef.current.nativeVoiceId || null,
          }).catch(() => {
            void playFromIndexRef.current(currentIndexRef.current);
          });
        } else {
          void playFromIndexRef.current(currentIndexRef.current);
        }
      } else if (status === "paused") {
        stopAudioElement();
      }
    },
    [disposePrefetch, status, stopAudioElement],
  );

  const applyTextRuleChange = useCallback(() => {
    const currentOffset = sentencesRef.current[currentIndexRef.current]?.startOffset ?? 0;
    if (status === "playing" || status === "loading") {
      loadCurrentChapterAndPlay({ preserveOffset: currentOffset });
    } else if (sentencesRef.current.length > 0) {
      const prefs = prefsRef.current;
      const data = readerRef.current?.readTtsChapterText?.({
        skipFootnotes: prefs.skipFootnotes,
        rubyMode: prefs.rubyMode,
      });
      if (data) {
        const parsed = segmentChapterText(data.text, data.lang, data.replacements);
        sentencesRef.current = parsed;
        setSentences(parsed);
        const idx = findSentenceIndexAtOffset(parsed, currentOffset);
        currentIndexRef.current = idx;
        setCurrentIndex(idx);
      }
      stopAudioElement();
      disposePrefetch();
    }
  }, [disposePrefetch, loadCurrentChapterAndPlay, readerRef, status, stopAudioElement]);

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
      if (status === "playing" || status === "loading") {
        void playFromIndexRef.current(currentIndexRef.current);
      } else {
        stopAudioElement();
        disposePrefetch();
      }
    },
    [disposePrefetch, status, stopAudioElement, updatePreferences],
  );

  const setNativeVoiceId = useCallback(
    (nativeVoiceId: string) => {
      updatePreferences({ nativeVoiceId });
      applyPlaybackSettingChange(prefsRef.current.backend === "native");
    },
    [applyPlaybackSettingChange, updatePreferences],
  );

  const setSkipFootnotes = useCallback(
    (skipFootnotes: boolean) => {
      updatePreferences({ skipFootnotes });
      applyTextRuleChange();
    },
    [applyTextRuleChange, updatePreferences],
  );

  const setRubyMode = useCallback(
    (rubyMode: TtsRubyMode) => {
      updatePreferences({ rubyMode });
      applyTextRuleChange();
    },
    [applyTextRuleChange, updatePreferences],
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

  const runOnlineTest = useCallback(
    async (sampleText: string) => {
      const playReqId = nextRequestId();
      const audioAsset = await fetchAudioBlob("online", sampleText, playReqId);
      const testAudio = new Audio(audioAsset.url);
      testAudio.onended = () => URL.revokeObjectURL(audioAsset.url);
      testAudio.onerror = () => URL.revokeObjectURL(audioAsset.url);
      void testAudio.play().catch(() => {
        URL.revokeObjectURL(audioAsset.url);
      });
      return 1;
    },
    [fetchAudioBlob],
  );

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
    jumpToSentence,
    stepSentence,
    stepChapter,
    cycleRate,
    setRate,
    setBackend,
    setNativeVoiceId,
    setAutoAdvance: (autoAdvanceChapter: boolean) => updatePreferences({ autoAdvanceChapter }),
    setFollowHighlight: (followHighlight: boolean) => {
      updatePreferences({ followHighlight });
      if (!followHighlight) readerRef.current?.clearTtsHighlight?.();
      else if (chapterPathRef.current && sentencesRef.current[currentIndexRef.current]) {
        applySentenceHighlight(chapterPathRef.current, sentencesRef.current[currentIndexRef.current]);
      }
    },
    setSkipFootnotes,
    setRubyMode,
    selectSleepChoice,
    refreshNativeStatus,
    saveOnlineSettings,
    clearOnlineKey,
    runOnlineTest,
    stopAll,
  };
}
