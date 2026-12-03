import { useEffect, useRef, useState } from "react";

type Size = { width: number; height: number };
type Props = {
  url: string;
  blob?: Blob;
  alt: string;
  targetHeight?: number;
  zoomed: boolean;
  onReady(size: Size): void;
  onError(): void;
  /** The element left the page; its decode no longer counts. */
  onGone(): void;
};

/** The display raster and the on-demand original share the same page box. */
export function ComicPageRaster({ url, blob, alt, targetHeight, zoomed, onReady, onError, onGone }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ready = useRef(onReady), gone = useRef(onGone);
  const mountedRef = useRef(true);
  ready.current = onReady;
  gone.current = onGone;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      gone.current();
    };
  }, []);
  const [fallback, setFallback] = useState(false);
  const [originalReady, setOriginalReady] = useState(false);
  useEffect(() => {
    if (!targetHeight) return;
    const controller = new AbortController();
    void (async () => {
      const sourceBlob: Blob = blob ?? (await fetch(url, { signal: controller.signal }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      }));
      if (controller.signal.aborted) return;
      // A single resize dimension preserves the decoder's orientation-aware aspect ratio.
      const bitmap = await createImageBitmap(sourceBlob, { resizeHeight: targetHeight, resizeQuality: "medium" });
      try {
        if (controller.signal.aborted || !canvas.current) return;
        const element = canvas.current;
        const size = { width: bitmap.width, height: bitmap.height };
        element.width = size.width;
        element.height = size.height;
        const transfer = element.getContext("bitmaprenderer");
        if (transfer) {
          transfer.transferFromImageBitmap(bitmap);
        } else {
          const context = element.getContext("2d");
          if (!context) throw new Error("Comic display canvas unavailable");
          context.drawImage(bitmap, 0, 0);
        }
        ready.current(size);
      } finally {
        bitmap.close();
      }
    })().catch(() => { if (!controller.signal.aborted) setFallback(true); });
    return () => controller.abort();
  }, [blob, targetHeight, url]);
  useEffect(() => {
    if (!zoomed) setOriginalReady(false);
  }, [zoomed]);

  const useDisplayRaster = !!targetHeight && !fallback;
  return <>
    {useDisplayRaster && <canvas ref={canvas} role="img" aria-label={alt} hidden={zoomed && originalReady}/>}
    {(!useDisplayRaster || zoomed) && <img src={url} alt={alt} draggable={false} decoding="async"
      hidden={useDisplayRaster && !originalReady}
      onLoad={event => {
        const img = event.currentTarget;
        const size = { width: img.naturalWidth, height: img.naturalHeight };
        const commit = () => {
          if (!mountedRef.current) return;
          setOriginalReady(true);
          ready.current(size);
        };
        if (typeof img.decode === "function") {
          void img.decode().then(commit, commit);
        } else {
          commit();
        }
      }}
      onError={() => { if (!useDisplayRaster) onError(); }}/>}
  </>;
}
