import { effectivePageProgression, normalizeTurnAnimation } from "../render/settings";
import { pageAxisSign } from "../render/pagedDirection";
import { installPagedSwipe } from "../render/pagedSwipe";
import { installPlainTap, type PlainTapHandlers } from "../render/plainTap";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ForwardRefExoticComponent, type RefAttributes } from "react";
import { nextLinearIndex, spineItemPath } from "../core/book";
import type { ChapterState } from "../render/paginator";
import type { BoundarySwipePreview, ReaderHandle, ReaderViewProps } from "./ReaderView";
import type { SingleLeafSpread } from "./singleLeafSpreads";
import { EdgeTurnZone } from "./EdgeTurnZone";
import { edgeFeedbackKeyOf, edgeTurnZoneSpecs, ReaderTurnOwnerContext, routeHostBlankTurn, routeReaderTap, useReaderTapRouting } from "./readerTapRouting";
import { normalizeWheelDeltaY, TurnIntentBuffer, WheelTurnAccumulator } from "./turnIntent";
import { traceHandoff, type WheelHitSurface } from "./handoffTrace";
import { allowPagedWheelTurn, useWheelTurnRateLimiter } from "./wheelTurnRouting";
import { LAYER_COMMIT_BUDGET_MS, type ExternalSeam } from "./chapterSeam";
import { createCompanionLeafNavigationCommand } from "../features/reader-navigation/navigationCommand";

interface Props extends ReaderViewProps {
  spread: SingleLeafSpread;
  onUnsupported(): void;
  Page: ForwardRefExoticComponent<ReaderViewProps & RefAttributes<ReaderHandle>>;
}

/**
 * Two isolated original documents, one visual spread. No synthetic chapter IDs or DOM merging.
 *
 * A13 裁剪显示：两章都按原来的整开双页几何排版（栏宽、页边、CSS 都不变），各自只露出
 * 第一页；阅读顺序第二章按它自己的栏步长整体挪到另一格。任何一章不止一页（内容伸进第二页）就
 * 不并排，退回单章显示；两章都确认前不显示。窗口或字号变化后两章各自重排，两章都按新视口
 * 排完才重新拼接，其间遮住，不拿一新一旧的几何拼屏。
 */
export const ImageSpreadReaderView = forwardRef<ReaderHandle, Props>(function ImageSpreadReaderView(props, ref) {
  const wheelTurnLimiter = useWheelTurnRateLimiter(props);
  const rtl = effectivePageProgression(props.book.pageProgression, props.settings, props.book.fixedLayout) === "rtl";
  const leftHandle = useRef<ReaderHandle>(null);
  const rightHandle = useRef<ReaderHandle>(null);
  const spreadSurface = useRef<HTMLDivElement>(null);
  const swipeSurface = useRef<HTMLDivElement>(null);
  const blankSurface = useRef<HTMLDivElement>(null);
  const swipeHint = useRef<HTMLDivElement>(null);
  const coldTurnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearColdTurnTimer = () => {
    if (coldTurnTimerRef.current !== null) {
      clearTimeout(coldTurnTimerRef.current);
      coldTurnTimerRef.current = null;
    }
  };
  const latest = useRef(props);
  latest.current = props;
  // Leaves keep the existing gesture/release controller; only the visual
  // fallback is projected onto the whole spread, never an individual iframe.
  const boundaryPreview = (preview: BoundarySwipePreview | null) => {
    const mode = normalizeTurnAnimation(latest.current.settings.turnAnimation);
    const activePreview = mode === "flip" || mode === "curl" ? null : preview;
    clearColdTurnTimer();
    const surface = swipeSurface.current;
    const hint = swipeHint.current;
    if (surface) {
      surface.classList.toggle("is-dragging", activePreview !== null);
      if (activePreview) surface.style.translate = `${activePreview.offset}px 0`;
      else surface.style.removeProperty("translate");
    }
    if (hint) {
      hint.style.opacity = String(activePreview?.opacity ?? 0);
      hint.dataset.direction = activePreview?.direction ?? "next";
      hint.dataset.ready = String(activePreview?.ready ?? false);
      hint.textContent = activePreview?.text ?? "";
    }
  };
  useEffect(() => {
    boundaryPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boundaryPreview only touches refs.
  }, [props.settings.turnAnimation]);
  const states = useRef(new Map<number, ChapterState>());
  const displayed = useRef(new Set<number>());
  const outerWheel = useRef(new WheelTurnAccumulator());
  const intent = useRef(new TurnIntentBuffer());
  const { book, server, spineIndex, presentationLayout, navigation: { id: navId, explicitEpoch }, spread: { left, right } } = props;
  const epoch = useMemo(() => ({ book, server, spineIndex, navId, explicitEpoch, presentationLayout, left, right }),
    [book, server, spineIndex, navId, explicitEpoch, presentationLayout, left, right]);
  const currentEpoch = useRef<object | null>(epoch);
  const requested = useRef<{ epoch: object; deadline: number } | null>(null);
  if (currentEpoch.current !== epoch) {
    currentEpoch.current = epoch;
    outerWheel.current.reset();
  }
  intent.current.bind(epoch);
  if (props.inputPaused || props.tabSuspended) intent.current.clear();
  useLayoutEffect(() => {
    currentEpoch.current = epoch;
    return () => { if (currentEpoch.current === epoch) currentEpoch.current = null; };
  }, [epoch]);
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const show = (value: boolean) => {
    if (!value) {
      // 隐藏旧组准备切入新组时先移除 translate 再清 is-dragging，避免触发 120ms 反向回弹过渡。
      clearColdTurnTimer();
      const surface = swipeSurface.current;
      if (surface) {
        surface.style.removeProperty("translate");
        surface.classList.remove("is-dragging");
      }
      const hint = swipeHint.current;
      if (hint) {
        hint.style.opacity = "0";
        hint.textContent = "";
      }
    }
    readyRef.current = value;
    if (!value) intent.current.markLoading(epoch);
    setReady(value);
  };
  /** 有叶子报告了 display-ready、还没对外转发（另一叶未排完时延到拼好再报）。 */
  const owesDisplayReady = useRef(false);
  /** 第二章挪到另一格的距离（= 第二章自己已提交几何的栏步长）；确认前为 null。 */
  const [step, setStep] = useState<number | null>(null);
  const active = () => latest.current.spineIndex === latest.current.spread.left ? leftHandle.current : rightHandle.current;
  const getCurlSource = (): ReturnType<NonNullable<ReaderHandle["getCurlSource"]>> => {
    const first = leftHandle.current?.getCurlSource?.();
    if (!first || latest.current.spread.right === null) return first ?? null;
    const second = rightHandle.current?.getCurlSource?.();
    const layout = rightHandle.current?.spreadLeafLayout?.();
    if (!second || !layout || layout === "pending") return null;
    const shift = (first.progression === "rtl" ? -1 : 1) * layout.columnStep;
    return { ...first, companion: { ...second, lane: 1, shift } };
  };
  const spreadState = (state: ChapterState): ChapterState => {
    const p = latest.current;
    const last = p.spread.right ?? p.spread.left;
    return state.status === "ready" && displayed.current.size === (p.spread.right === null ? 1 : 2)
      ? { ...state, effectiveColumns: 2, atEnd: nextLinearIndex(p.book, last, 1) < 0 }
      : state;
  };
  // Both leaves turn from the pair's outer edge: at the book start/end there
  // is no target, so neither leaf may begin a chapter exit.
  const neighbor = (dir: 1 | -1) => {
    const { book, spread } = latest.current;
    return nextLinearIndex(book, dir === 1 ? spread.right ?? spread.left : spread.left, dir);
  };
  /** A16 第二阶段：本组发起的跨层联动（叶子里的拖动由叶子自己的视图持有）。 */
  const pairSeam = useRef<ExternalSeam | null>(null);
  const livePairSeam = () => pairSeam.current && !pairSeam.current.seam.done ? pairSeam.current : null;
  const cancelPairSeam = () => {
    boundaryPreview(null);
    const seam = livePairSeam();
    pairSeam.current = null;
    seam?.cancel();
  };
  const turn = (dir: 1 | -1, wheelSurface?: WheelHitSurface) => {
    const p = latest.current;
    const activeEpoch = currentEpoch.current;
    if (!activeEpoch || p.inputPaused || p.tabSuspended) {
      if (wheelSurface) traceHandoff?.({ event: "intent", chapter: p.spineIndex, direction: dir, reason: "paused-or-no-owner" });
      return;
    }
    const target = neighbor(dir);
    if (target < 0) {
      boundaryPreview(null);
      if (wheelSurface) traceHandoff?.({ event: "intent", chapter: p.spineIndex, direction: dir, reason: "book-edge" });
      return;
    }
    // Suppress residuals while this cold request awaits a host commit. If it
    // never commits, the next fresh input can retry; no timer replays a turn.
    const request = requested.current;
    if (readyRef.current && request?.epoch === activeEpoch && performance.now() < request.deadline) {
      if (wheelSurface) traceHandoff?.({ event: "intent", chapter: p.spineIndex, target, direction: dir, reason: "navigation-requested" });
      return;
    }
    if (wheelSurface && p.settings.readingMode !== "scroll" &&
      !allowPagedWheelTurn(wheelTurnLimiter, dir, p.spineIndex, wheelSurface)) return;
    if (!readyRef.current) {
      p.presentationInput?.direction(dir);
      if (wheelSurface) {
        if (p.presentationInput) p.presentationInput.defer(dir);
        else intent.current.request(dir, activeEpoch);
      }
      return;
    }
    // 联动进行中：命令改变目标或反向；越界的同向命令不再连跨。
    const live = livePairSeam();
    if (live) {
      p.presentationInput?.direction(dir);
      boundaryPreview(null);
      live.input.turn(dir);
      return;
    }
    p.idleGate?.noteInput();
    traceHandoff?.({ event: "intent", chapter: p.spineIndex, target, direction: dir, reason: "chapter-boundary" });
    // 相邻显示已在外层排好：两层一起滑过去，落定后由外层提交换章。
    const external = p.externalSeam?.(dir, { deferIfPreparing: true }) ?? null;
    if (external === "deferred") {
      boundaryPreview(null);
      return;
    }
    if (external) {
      boundaryPreview(null);
      const result = external.input.turn(dir);
      if (result === "moving") {
        pairSeam.current = external;
        return;
      }
      if (!external.fresh) return;
      external.cancel();
    }
    p.presentationInput?.direction(dir);
    // 冷跨组换章：保留当前整组跟手位移与 is-dragging（不触发 120ms 反向回弹），
    // 若目标章加载失败/取消未卸载本组，1500ms 兜底复位。
    const surface = swipeSurface.current;
    if (surface?.classList.contains("is-dragging")) {
      clearColdTurnTimer();
      coldTurnTimerRef.current = setTimeout(() => {
        coldTurnTimerRef.current = null;
        boundaryPreview(null);
      }, 1500);
    }
    if (p.presentationInput) requested.current = { epoch: activeEpoch, deadline: performance.now() + LAYER_COMMIT_BUDGET_MS };
    p.onRequestChapter(target, dir === -1 ? { atEnd: true } : undefined);
  };
  useEffect(() => {
    if (props.inputPaused) cancelPairSeam();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelPairSeam only touches refs.
  }, [props.inputPaused]);
  // 本组被卸载时交还它发起的联动（外层 owner 同样会清理，这里只是不留悬空引用）。
  // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelPairSeam only touches refs.
  useEffect(() => cancelPairSeam, []);
  // 叶子里的拖动在章边接到同一个外层联动（叶子不预读，没有自己的相邻章）。
  const leafExternalSeam: NonNullable<ReaderViewProps["externalSeam"]> = (dir, options) =>
    latest.current.externalSeam?.(dir, options) ?? null;
  // Body taps in either leaf turn the pair, like its outer bands.
  const turnRef = useRef(turn);
  turnRef.current = turn;
  const [turnOwner] = useState(() => (dir: 1 | -1) => turnRef.current(dir));
  const tapRouting = useReaderTapRouting();
  const tapRoutingRef = useRef(tapRouting);
  tapRoutingRef.current = tapRouting;
  // Gutter and outer bands accept their own taps, never clicks retargeted from a leaf.
  useEffect(() => {
    const surface = spreadSurface.current;
    const pages = swipeSurface.current;
    if (!surface || !pages) return;
    const handlers: PlainTapHandlers = {
      selfOnly: true,
      shouldIgnore: () => latest.current.inputPaused === true || latest.current.tabSuspended === true || !readyRef.current,
      onTap: (tap) => {
        const routing = tapRoutingRef.current;
        const route = routeHostBlankTurn(routing, tap.clientX, tap.clientY);
        if (!route || !routing) return;
        routing.feedback.hold(edgeFeedbackKeyOf(route.side));
        turnRef.current(route.direction);
      },
    };
    const removeOuterTap = installPlainTap(surface, handlers);
    const removeGutterTap = installPlainTap(pages, handlers);
    return () => { removeGutterTap(); removeOuterTap(); };
  }, []);
  // An empty leaf has no chapter iframe to own input. Give only this surface
  // the same detectors and preview path as a real leaf; iframe input stays local.
  useEffect(() => {
    const surface = blankSurface.current;
    if (!surface) return;
    const paused = () => latest.current.inputPaused === true || !readyRef.current;
    const axis = () => pageAxisSign(effectivePageProgression(latest.current.book.pageProgression,
      latest.current.settings, latest.current.book.fixedLayout));
    const release = (direction: 1 | -1) => {
      // Release on the same leaf that owns preview, including an interrupted seam.
      if (direction === 1) leftHandle.current?.nextPage();
      else leftHandle.current?.prevPage();
    };
    const removeSwipe = installPagedSwipe(surface, {
      shouldIgnore: paused,
      onPreview: (dx, v) => (v !== undefined ? leftHandle.current?.previewSwipe?.(dx, v) : leftHandle.current?.previewSwipe?.(dx)),
      onCommitPreview: (dx, v) => (v !== undefined ? leftHandle.current?.commitSwipePreview?.(dx, v) : leftHandle.current?.commitSwipePreview?.(dx)),
      onNext: () => release(axis()),
      onPrev: () => release((-axis()) as 1 | -1),
    });
    const removeTap = installPlainTap(surface, {
      shouldIgnore: paused,
      onTap: (tap) => {
        const routing = tapRoutingRef.current;
        const left = routing?.hostLeft();
        const top = routing?.hostTop?.();
        const route = routing && left !== null && left !== undefined
          ? routeReaderTap(routing, left, tap.clientX,
            top !== null && top !== undefined ? { hostTop: top, clientY: tap.clientY } : undefined)
          : { kind: "center" } as const;
        if (route.kind === "turn" && routing) {
          routing.feedback.hold(edgeFeedbackKeyOf(route.side));
          turnRef.current(route.direction);
        } else if (route.kind === "center" || route.kind === "bookmark") {
          // A blank has no bookmark anchor; its corner behaves like the menu area.
          latest.current.onPlainTap?.();
        }
      },
    });
    return () => { removeTap(); removeSwipe(); };
  }, [props.spread.right]);
  useImperativeHandle(ref, () => ({
    // Both leaves are live body hosts: each recolors before this returns.
    applyTheme: (theme) => {
      leftHandle.current?.applyTheme(theme);
      rightHandle.current?.applyTheme(theme);
    },
    previewSwipe: (dx, v) => (v !== undefined ? active()?.previewSwipe?.(dx, v) : active()?.previewSwipe?.(dx)),
    commitSwipePreview: (dx, v) => (v !== undefined ? active()?.commitSwipePreview?.(dx, v) : active()?.commitSwipePreview?.(dx)),
    nextPage: () => turn(1),
    prevPage: () => turn(-1),
    wheelTurn: (direction) => turnRef.current(direction, "host"),
    setPage: (page) => { cancelPairSeam(); active()?.setPage(page); },
    scrollToRatio: (ratio) => active()?.scrollToRatio?.(ratio),
    seekContentFraction: (target, token) => { cancelPairSeam(); return active()?.seekContentFraction?.(target, token); },
    diagnose: () => `image spread ${latest.current.spread.left}/${latest.current.spread.right ?? "blank"}\n${active()?.diagnose() ?? ""}`,
    getReadingAnchor: () => active()?.getReadingAnchor() ?? null,
    getVisibleTargets() {
      if (!readyRef.current) return null;
      const { book, spread: { left, right } } = latest.current;
      const leaf = (spineIndex: number, handle: ReaderHandle | null) => {
        const path = spineItemPath(book, spineIndex)!;
        return { spineIndex, path, page: 0, containsFragment: (f: string) =>
          f === "" || (handle?.fragmentOnCurrentPage?.(path, f) ?? false) };
      };
      const first = leaf(left, leftHandle.current);
      return right === null ? [first] : [first, leaf(right, rightHandle.current)];
    },
    resolveBookmarkPage: (bookmark) => active()?.resolveBookmarkPage?.(bookmark) ?? null,
    // Leaf order is reading order: the first leaf is lane 0 wherever it sits.
    pageMotionIdle: () => livePairSeam() === null &&
      [leftHandle.current, rightHandle.current].every((leaf) => leaf?.pageMotionIdle?.() ?? true),
    // 一组只有一屏：排好并显示就绪就能作为联动的任一侧。
    seamReady: () => readyRef.current,
    getCurlSource,
    takeCurlSheet: (source, options) =>
      leftHandle.current?.takeCurlSheet?.(source ?? getCurlSource() ?? undefined, options) ?? null,
    screenBookmarks: (bookmarks) => {
      const leaves = [leftHandle.current, rightHandle.current];
      const pages = leaves.flatMap((leaf, lane) => (leaf?.screenBookmarks?.(bookmarks)?.pages ?? [])
        .map((page) => ({ ...page, lane: lane as 0 | 1 })));
      return pages.length > 0 ? { kind: "paged", columns: 2, pages } : null;
    },
    captureBookmarkAnchor: (lane) => (lane === 0 ? leftHandle.current : rightHandle.current)?.captureBookmarkAnchor?.(0) ?? null,
    getAnchorText: () => active()?.getAnchorText() ?? null,
    readPositionSnapshot: (options) => {
      const snapshot = active()?.readPositionSnapshot(options);
      return snapshot ? { ...snapshot, state: spreadState(snapshot.state) } : null;
    },
    jumpToAnchor: (anchor) => { cancelPairSeam(); active()?.jumpToAnchor(anchor); },
    navigateWithinCurrentChapter: (options) => { cancelPairSeam(); return active()?.navigateWithinCurrentChapter(options) ?? false; },
    navigateToSearchTarget: (request) => { cancelPairSeam(); return active()?.navigateToSearchTarget(request) ?? "unresolved"; },
    clearSearchHighlight: () => {
      leftHandle.current?.clearSearchHighlight?.();
      rightHandle.current?.clearSearchHighlight?.();
    },
    readTtsChapterText: (options) => active()?.readTtsChapterText?.(options) ?? null,
    setTtsHighlight: (chapterPath, startOffset, endOffset, options) =>
      active()?.setTtsHighlight?.(chapterPath, startOffset, endOffset, options) ?? false,
    clearTtsHighlight: () => {
      leftHandle.current?.clearTtsHighlight?.();
      rightHandle.current?.clearTtsHighlight?.();
    },
    getFootnoteMarkerRect: () => null,
    dismissFootnote: () => active()?.dismissFootnote(),
    pinFootnote: () => active()?.pinFootnote(),
    setFootnoteOverlayHover: (over) => active()?.setFootnoteOverlayHover(over),
    clearTextSelection: () => active()?.clearTextSelection(),
    extendSelectionPage: (direction) => active()?.extendSelectionPage?.(direction) ?? "unsupported",
    moveCrossPageSelectionHandle: (hostX, hostY, commit) => active()?.moveCrossPageSelectionHandle?.(hostX, hostY, commit) ?? null,
    scrollToStart: () => { cancelPairSeam(); active()?.scrollToStart(); },
    scrollToEnd: () => { cancelPairSeam(); active()?.scrollToEnd(); },
    atScrollBoundary: (direction) => active()?.atScrollBoundary(direction) ?? true,
    scrollByViewport: (direction) => active()?.scrollByViewport(direction) ?? false,
    scrollByDelta: (delta) => active()?.scrollByDelta(delta),
  }), []);

  // 首次显示与之后每次重排共用：读两叶各自已提交的几何再拼屏。
  const commit = () => {
    const p = latest.current;
    const count = p.spread.right === null ? 1 : 2;
    const state = states.current.get(p.spineIndex);
    if (displayed.current.size < count || state?.status !== "ready") return;
    const leaves = count === 2 ? [leftHandle.current, rightHandle.current] : [leftHandle.current];
    // 没有这项查询的视图（测试替身）不挪动；真实分页视图没有双页几何时不并排。
    const layouts = leaves.map((leaf) => leaf?.spreadLeafLayout ? leaf.spreadLeafLayout() : { columnStep: 0 });
    // 还没排完（窗口刚变、只有一叶按新视口提交）：先遮住，等另一叶的完成回调。
    if (layouts.includes("pending")) {
      show(false);
      return;
    }
    const second = layouts[count - 1];
    if (layouts.includes(null) || second === null || second === "pending") {
      p.onUnsupported();
      return;
    }
    setStep(count === 2 ? second.columnStep : 0);
    show(true);
    p.onPageState(spreadState(state));
    if (owesDisplayReady.current) {
      owesDisplayReady.current = false;
      p.onDisplayReady(p.restoreTicket ?? null);
    }
    const pending = intent.current.markReady(epoch);
    if (pending !== null) queueMicrotask(() => {
      if (currentEpoch.current === epoch && readyRef.current) turnRef.current(pending);
    });
  };
  const page = (index: number, side: "left" | "right") => {
    const selected = index === props.spineIndex;
    const Page = props.Page;
    // side 是阅读顺序（left = 第一章）；physical 是显示在哪一格。第一章的第一页本来就在
    // 自己那一格，第二章挪一个栏步长过去。
    const physical: "left" | "right" = (side === "left") !== rtl ? "left" : "right";
    const shift = side === "left" || step === null ? 0 : (rtl ? -step : step);
    return <div className="reader-image-leaf" data-image-chapter={index} data-image-side={physical}
      style={{ clipPath: physical === "left" ? "inset(0 50% 0 0)" : "inset(0 0 0 50%)" }}>
      <div className="reader-image-leaf-shift" style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
      <Page {...props}
        ref={side === "left" ? leftHandle : rightHandle}
        spineIndex={index}
        leafSlot={{ side: physical, shift }}
        settings={{ ...props.settings, preloadNextChapter: false }}
        navigation={selected ? props.navigation : createCompanionLeafNavigationCommand(index)}
        restoreTicket={selected ? props.restoreTicket : null}
        notes={selected ? props.notes : props.notesForChapter?.(index) ?? []}
        adoptedNavigation={selected ? props.adoptedNavigation : props.adoptedNavigation &&
          { spineIndex: index, commandId: 0 }}
        externalSeam={props.externalSeam ? leafExternalSeam : undefined}
        imageSpreadWheel={turn}
        wheelTurnLimiter={wheelTurnLimiter}
        inputPaused={props.inputPaused || !ready}
        onPageState={(state) => {
          if (currentEpoch.current !== epoch) return;
          states.current.set(index, state);
          // Raw XHTML eligibility is not a page-count measurement. Author
          // CSS that produces multiple/empty leaves must keep the normal
          // paginator; never skip unseen pages by jumping to the next pair.
          // 整开几何下只能占第一页：伸进第二页（第二栏）也不并排。
          if (state.status === "ready" && (state.empty || state.pageCount !== 1 ||
            state.effectiveColumns !== 2 || (state.leafRange?.total ?? 1) > 1)) {
            latest.current.onUnsupported();
            return;
          }
          if (state.status !== "ready") {
            displayed.current.delete(index);
            show(false);
            latest.current.onPageState(state);
          } else if (readyRef.current && selected) latest.current.onPageState(spreadState(state));
        }}
        onDisplayReady={() => {
          if (currentEpoch.current !== epoch) return;
          displayed.current.add(index);
          owesDisplayReady.current = true;
          commit();
        }}
        onLayoutSettled={() => { if (currentEpoch.current === epoch) commit(); }}
        chapterNeighbor={(_, dir) => neighbor(dir)}
        onBoundarySwipePreview={boundaryPreview}
        onRequestChapter={(target, options) => {
          // Empty/hidden authored pictures retain ordinary chapter handling.
          const state = states.current.get(index);
          if (state?.status === "ready" && state.empty) {
            return;
          }
          turn(options?.atEnd || target < index ? -1 : 1);
        }}
        onRestoreResult={selected ? props.onRestoreResult : undefined}
        onUserReadingPositionChange={selected ? props.onUserReadingPositionChange : undefined}
        onUserProgressSample={selected ? props.onUserProgressSample : undefined}
        onPreciseNavigationStatus={selected ? props.onPreciseNavigationStatus : undefined}
      />
      </div>
    </div>;
  };
  return <div ref={spreadSurface} className="reader-image-spread" data-image-spread-ready={ready}
    onWheel={(event) => {
      // A leaf's ReaderView already owns its wheel events. Only fill the
      // blank leaf, gutter and outer-band paths without counting input twice.
      if (event.defaultPrevented || event.ctrlKey || event.metaKey ||
        (event.target instanceof Element && event.target.closest(".reader"))) return;
      if (!event.deltaY) return;
      traceHandoff?.({ event: "wheel", chapter: props.spineIndex, surface: "image-spread",
        reason: props.inputPaused || props.tabSuspended ? "paused" : !ready ? "preparing" : undefined });
      if (props.inputPaused || props.tabSuspended) {
        outerWheel.current.reset();
        return;
      }
      const delta = normalizeWheelDeltaY(event.deltaY, event.deltaMode, event.currentTarget.clientHeight);
      const direction = outerWheel.current.push(delta);
      if (direction === null) return;
      event.preventDefault();
      turn(direction, "image-spread");
    }}
    >
    <div ref={swipeSurface} className="reader-image-spread-pages">
    <ReaderTurnOwnerContext.Provider value={turnOwner}>
      {page(props.spread.left, "left")}
      {props.spread.right !== null ? page(props.spread.right, "right") : <div ref={blankSurface} className="reader-image-leaf is-empty"
        data-image-side={rtl ? "left" : "right"} style={{ clipPath: rtl ? "inset(0 50% 0 0)" : "inset(0 0 0 50%)" }}
        aria-hidden="true" />}
    </ReaderTurnOwnerContext.Provider>
    </div>
    <div ref={swipeHint} className="reader-swipe-hint reader-image-spread-hint" aria-hidden="true" />
    {edgeTurnZoneSpecs(tapRouting).map((zone) => <EdgeTurnZone key={zone.side}
      direction={zone.direction} side={zone.sideProp} region={zone.region} hint={zone.hint} />)}
  </div>;
});
