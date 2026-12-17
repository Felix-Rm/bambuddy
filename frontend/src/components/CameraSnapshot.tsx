import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { VideoOff } from 'lucide-react';
import { withStreamToken } from '../api/client';
import { useStreamImgRef } from '../hooks/useStreamImgRef';

type Frame = { id: number; src: string };

function SnapshotImage({ frame, phase, accessible, name, style, onLoad, onError }: {
  frame: Frame;
  phase: 'current' | 'pending' | 'previous';
  accessible: boolean;
  name: string;
  style?: CSSProperties;
  onLoad: (id: number) => void;
  onError: (id: number) => void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const attach = useStreamImgRef(imgRef, frame.src);
  return (
    <img
      ref={attach}
      alt={accessible ? name : ''}
      aria-hidden={!accessible}
      draggable={false}
      loading="lazy"
      className="absolute inset-0 h-full w-full select-none object-contain transition-opacity duration-150"
      style={{ ...style, opacity: phase === 'pending' ? 0 : 1, zIndex: phase === 'previous' ? 0 : 1 }}
      onLoad={() => onLoad(frame.id)}
      onError={(event) => {
        if (event.currentTarget.getAttribute('src')) onError(frame.id);
      }}
    />
  );
}

/** Mounted only for a connected snapshot tile; keyed by printer and source. */
export function CameraSnapshot({ printerId, printerName, intervalMs, sourceQuery = '', style }: {
  printerId: number;
  printerName: string;
  intervalMs: number;
  sourceQuery?: string;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const nextId = useRef(0);
  const requestBase = useRef(`${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const failedOnce = useRef(false);
  const stopped = useRef(false);
  const [noSignal, setNoSignal] = useState(false);
  const [frames, setFrames] = useState<{ current: Frame | null; pending: Frame | null; previous: Frame | null }>({ current: null, pending: null, previous: null });
  const framesRef = useRef(frames);
  const update = (next: typeof frames) => {
    framesRef.current = next;
    setFrames(next);
  };
  const start = () => {
    const state = framesRef.current;
    if (stopped.current || state.pending || state.previous) return;
    const id = ++nextId.current;
    update({ ...state, pending: {
      id,
      src: withStreamToken(`/api/v1/printers/${printerId}/camera/snapshot?t=${requestBase.current}-${id}${sourceQuery}`),
    } });
  };

  useEffect(() => {
    if (!framesRef.current.current) start();
    const interval = setInterval(start, intervalMs);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printerId, intervalMs, sourceQuery]);

  useEffect(() => {
    if (!frames.previous) return;
    const id = frames.previous.id;
    const timer = setTimeout(() => {
      const state = framesRef.current;
      if (state.previous?.id === id) {
        const next = { ...state, previous: null };
        framesRef.current = next;
        setFrames(next);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [frames.previous]);

  const loaded = (id: number) => {
    const state = framesRef.current;
    if (state.pending?.id !== id) return;
    failedOnce.current = false;
    update({ current: state.pending, pending: null, previous: state.current });
  };
  const failed = (id: number) => {
    const state = framesRef.current;
    if (state.pending?.id !== id) return;
    update({ ...state, pending: null });
    if (!failedOnce.current) {
      failedOnce.current = true;
    } else {
      stopped.current = true;
      setNoSignal(true);
    }
  };
  const images = [frames.current, frames.previous, frames.pending].filter((frame): frame is Frame => frame !== null);
  return (
    <div className="absolute inset-0 isolate overflow-hidden">
      {noSignal ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/80 text-bambu-gray">
          <VideoOff className="h-7 w-7" aria-hidden="true" />
          <span className="text-xs">{t('printers.camWall.noSignal')}</span>
        </div>
      ) : images.map((frame) => (
        <SnapshotImage
          key={frame.id}
          frame={frame}
          phase={frame.id === frames.current?.id ? 'current' : frame.id === frames.previous?.id ? 'previous' : 'pending'}
          accessible={frame.id === (frames.current ?? frames.pending)?.id}
          name={printerName}
          style={style}
          onLoad={loaded}
          onError={failed}
        />
      ))}
    </div>
  );
}
