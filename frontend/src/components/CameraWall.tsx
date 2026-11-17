import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueries } from '@tanstack/react-query';
import { Settings as SettingsIcon } from 'lucide-react';
import { DEFAULT_CAM_WALL_TILE_SIZE } from './camWallTileSize';
import { CameraTile, type CameraTileMode, type CameraTilePreheat, type CameraTileStatusMode } from './CameraTile';
import { CameraTileControls } from './CameraTileControls';
import type { CamWallControlsMode } from './camWallControls';
import { filterKnownHMSErrors } from './HMSErrorModal';
import { api, type PrinterStatus } from '../api/client';
import type { TimeFormat } from '../utils/date';
import { printerHasExternalCamera } from './CameraSourceSwitcher';
import { computeCamWallLayout } from '../utils/camWallLayout';
import { ACTIVE_PRINT_STATES } from '../utils/printer';

// The wall only ever reads these fields off a printer, so it asks for no more
// than that. Printer[] satisfies this structurally, and so does the smaller
// payload the token-authenticated kiosk feed returns (#2531) — which
// deliberately carries neither serial number nor IP. The kiosk feed adds
// has_external_camera instead of the camera URL.
export interface CameraWallPrinter {
  id: number;
  name: string;
  camera_rotation?: number;
  external_camera_enabled?: boolean;
  external_camera_url?: string | null;
  // Kiosk feed omits the URL; this flag is enough to show the switcher.
  has_external_camera?: boolean;
}

// What a tile draws from a printer's status. PrinterStatus satisfies it; so
// does CamWallPrinter, which is how the kiosk page feeds the same component
// without the JWT-gated per-printer status endpoint.
export interface CameraWallStatus {
  connected?: boolean;
  state?: string | null;
  progress?: number | null;
  remaining_time?: number | null;
  layer_num?: number | null;
  total_layers?: number | null;
  subtask_name?: string | null;
  gcode_file?: string | null;
  hms_errors?: PrinterStatus['hms_errors'];
  // Not in the kiosk feed: a kiosk tile shows neither (#3479).
  temperatures?: PrinterStatus['temperatures'];
  chamber_light?: boolean;
  // A queue job heating the printer before it is sent (#3839).
  queue_preheat?: CameraTilePreheat | null;
}

interface CameraWallProps {
  printers: CameraWallPrinter[];
  maxLive: number;
  snapshotIntervalSec: number;
  statusMode: CameraTileStatusMode;
  onChangeMaxLive: (next: number) => void;
  onChangeSnapshotIntervalSec: (next: number) => void;
  onChangeStatusMode: (next: CameraTileStatusMode) => void;
  // Omitted on a kiosk wall: a TV has no pointer, and click-through would open
  // a page the wall's token cannot authenticate. Tiles render inert instead.
  onTileClick?: (printerId: number, printerName: string) => void;
  // Supplied by the kiosk page, which polls one feed for the whole wall. When
  // absent the component fetches per-printer status itself, reusing the
  // ['printerStatus', id] cache the printer cards already populate.
  statuses?: Map<number, CameraWallStatus | undefined>;
  // Kiosk walls hide the settings popover — the knobs come from the URL, and
  // there is nobody standing at the screen to turn them.
  showSettings?: boolean;
  // Kept for call-site compatibility with the Printers /camwall page. Best-fit
  // packing ignores the fixed-column knob.
  tileSize?: number;
  // Pause/resume, stop and the chamber light on each tile (#3479), for a user
  // with printers:control. Never on a kiosk wall: nobody stands at a TV, and
  // its token is read-only.
  showControls?: boolean;
  // Whether those controls wait for hover or are always shown. The setting is
  // offered only on a wall that has the controls.
  controlsMode?: CamWallControlsMode;
  onChangeControlsMode?: (next: CamWallControlsMode) => void;
  // When true, tiles whose printer is not preparing / slicing / running /
  // paused are dropped so a farm wall only shows active jobs.
  printingOnly?: boolean;
  onChangePrintingOnly?: (next: boolean) => void;
  timeFormat?: TimeFormat;
}

const MIN_MAX_LIVE = 1;
const MAX_MAX_LIVE = 16;
const MIN_SNAPSHOT_SEC = 2;
const MAX_SNAPSHOT_SEC = 60;
const STATUS_MODES: CameraTileStatusMode[] = ['off', 'compact', 'full'];
const CONTROLS_MODES: CamWallControlsMode[] = ['hover', 'always'];
const TILE_ASPECT = 16 / 9;
const TILE_GAP_PX = 12;
// Leave a little air above the browser chrome / OS dock when sizing from the
// viewport bottom rather than a height-constrained parent.
const VIEWPORT_BOTTOM_PAD_PX = 16;

export function CameraWall({
  printers,
  maxLive,
  snapshotIntervalSec,
  statusMode,
  onTileClick,
  onChangeMaxLive,
  onChangeSnapshotIntervalSec,
  onChangeStatusMode,
  statuses,
  showSettings: settingsEnabled = true,
  tileSize: _tileSize = DEFAULT_CAM_WALL_TILE_SIZE,
  showControls = false,
  controlsMode = 'hover',
  onChangeControlsMode,
  printingOnly = false,
  onChangePrintingOnly,
  timeFormat = 'system',
}: CameraWallProps) {
  const { t } = useTranslation();
  const tileRefs = useRef<Map<number, HTMLDivElement | null>>(new Map());
  const gridHostRef = useRef<HTMLDivElement | null>(null);
  const [gridBounds, setGridBounds] = useState({ width: 0, height: 0 });

  // Statuses are fetched for every printer the caller handed us, including
  // ones the printing-only filter will later hide — otherwise flipping the
  // filter on would have nothing to judge a printer by.
  const ownQueries = statuses ? [] : printers;
  const statusQueries = useQueries({
    queries: ownQueries.map((p) => ({
      queryKey: ['printerStatus', p.id],
      queryFn: () => api.getPrinterStatus(p.id),
      staleTime: 5000,
    })),
  });
  const fetchedStatuses = useMemo(() => {
    const map = new Map<number, CameraWallStatus | undefined>();
    ownQueries.forEach((p, i) => {
      map.set(p.id, statusQueries[i]?.data);
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printers, statusQueries, statuses]);
  const statusByPrinter = statuses ?? fetchedStatuses;

  // Drop idle / offline tiles when the wall is set to only show active jobs.
  // A printer whose status has not arrived yet stays visible so a first paint
  // does not flash an empty wall and then fill in.
  const displayedPrinters = useMemo(() => {
    if (!printingOnly) return printers;
    return printers.filter((p) => {
      const state = statusByPrinter.get(p.id)?.state;
      if (state == null || state === '') return true;
      return ACTIVE_PRINT_STATES.includes(state);
    });
  }, [printers, printingOnly, statusByPrinter]);

  const [visibleIds, setVisibleIds] = useState<Set<number>>(() => new Set());
  const [showSettings, setShowSettings] = useState(false);
  const settingsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showSettings) return;
    const handler = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setShowSettings(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showSettings]);

  // Size the tile grid to the host when a parent constrains height (h-dvh page),
  // otherwise fill from the host's top edge down to the viewport bottom so the
  // Printers-page embed still maximises panes without a fixed-height wrapper.
  useLayoutEffect(() => {
    const host = gridHostRef.current;
    if (!host) return;

    const measure = () => {
      const rect = host.getBoundingClientRect();
      const width = host.clientWidth;
      const parentHeight = host.clientHeight;
      const viewportHeight = Math.max(0, window.innerHeight - rect.top - VIEWPORT_BOTTOM_PAD_PX);
      // Prefer a parent-driven height only when it is clearly intentional; a
      // content-sized host reports a small clientHeight and would otherwise
      // lock the layout into a tiny self-fulfilling box.
      const height = parentHeight >= 120 ? parentHeight : viewportHeight;
      setGridBounds((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [displayedPrinters.length]);

  const layout = useMemo(
    () =>
      computeCamWallLayout(
        displayedPrinters.length,
        gridBounds.width,
        gridBounds.height,
        TILE_ASPECT,
        TILE_GAP_PX,
      ),
    [displayedPrinters.length, gridBounds.width, gridBounds.height],
  );

  // IntersectionObserver: a tile is "visible" when ≥40% of it is on-screen.
  // 40% (not 0%) avoids flicker at scroll boundaries where a tile is fractionally
  // visible — we don't want to spin up a live stream for a 5-pixel sliver.
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleIds((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const id = Number((entry.target as HTMLElement).dataset.printerId);
            if (!Number.isFinite(id)) continue;
            if (entry.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      },
      { threshold: 0.4 },
    );

    for (const [, el] of tileRefs.current) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [displayedPrinters, layout.cols, layout.tileWidth, layout.tileHeight]);

  // Live slot allocation: visible tiles get live up to `maxLive`, in printer
  // list order so the assignment is stable. Visible-but-over-cap fall back to
  // snapshot polling. Off-screen tiles render paused (no network). Disconnected
  // printers also render paused regardless of visibility — there's nothing to
  // stream and burning a live-budget slot on them would starve a working tile.
  const modeByPrinter = useMemo(() => {
    const map = new Map<number, CameraTileMode>();
    let liveBudget = Math.max(0, maxLive);
    for (const p of displayedPrinters) {
      const connected = statusByPrinter.get(p.id)?.connected ?? false;
      if (!visibleIds.has(p.id) || !connected) {
        map.set(p.id, 'paused');
        continue;
      }
      if (liveBudget > 0) {
        map.set(p.id, 'live');
        liveBudget -= 1;
      } else {
        map.set(p.id, 'snapshot');
      }
    }
    return map;
  }, [displayedPrinters, visibleIds, maxLive, statusByPrinter]);

  // An empty source list has nothing to configure. A filter that emptied the
  // wall still needs the settings popover so the user can turn it off.
  if (printers.length === 0) {
    return (
      <div className="rounded-lg border border-bambu-dark-tertiary bg-bambu-dark p-6 text-center text-bambu-gray">
        {t('printers.camWall.noPrinters')}
      </div>
    );
  }

  const settingsPopover = settingsEnabled ? (
    <div className="relative" ref={settingsRef}>
      <button
        type="button"
        onClick={() => setShowSettings((v) => !v)}
        className="flex h-7 items-center gap-1 rounded-md border border-bambu-dark-tertiary bg-bambu-dark px-2 text-white hover:bg-bambu-dark-tertiary"
        title={t('printers.camWall.settings.title')}
      >
        <SettingsIcon className="h-3.5 w-3.5" />
        <span>{t('printers.camWall.settings.title')}</span>
      </button>
      {showSettings && (
        <div className="absolute right-0 top-9 z-30 w-72 space-y-3 rounded-lg border border-bambu-dark-tertiary bg-bambu-dark-secondary p-3 shadow-xl">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-white">
              {t('printers.camWall.settings.maxLive')}
            </span>
            <input
              type="number"
              min={MIN_MAX_LIVE}
              max={MAX_MAX_LIVE}
              value={maxLive}
              onChange={(e) => {
                const n = Math.min(
                  MAX_MAX_LIVE,
                  Math.max(MIN_MAX_LIVE, Number(e.target.value) || MIN_MAX_LIVE),
                );
                onChangeMaxLive(n);
              }}
              className="w-full rounded-md border border-bambu-dark-tertiary bg-bambu-dark px-2 py-1 text-sm text-white"
            />
            <span className="block text-[11px] text-bambu-gray">
              {t('printers.camWall.settings.maxLiveHint')}
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-white">
              {t('printers.camWall.settings.snapshotInterval')}
            </span>
            <input
              type="number"
              min={MIN_SNAPSHOT_SEC}
              max={MAX_SNAPSHOT_SEC}
              value={snapshotIntervalSec}
              onChange={(e) => {
                const n = Math.min(
                  MAX_SNAPSHOT_SEC,
                  Math.max(MIN_SNAPSHOT_SEC, Number(e.target.value) || MIN_SNAPSHOT_SEC),
                );
                onChangeSnapshotIntervalSec(n);
              }}
              className="w-full rounded-md border border-bambu-dark-tertiary bg-bambu-dark px-2 py-1 text-sm text-white"
            />
            <span className="block text-[11px] text-bambu-gray">
              {t('printers.camWall.settings.snapshotIntervalHint')}
            </span>
          </label>
          <div className="space-y-1">
            <span className="block text-xs font-medium text-white">
              {t('printers.camWall.settings.statusOverlay')}
            </span>
            <div
              role="radiogroup"
              aria-label={t('printers.camWall.settings.statusOverlay')}
              className="flex overflow-hidden rounded-md border border-bambu-dark-tertiary"
            >
              {STATUS_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={statusMode === m}
                  onClick={() => onChangeStatusMode(m)}
                  className={`flex-1 px-2 py-1 text-xs ${
                    statusMode === m
                      ? 'bg-bambu-green text-black font-semibold'
                      : 'bg-bambu-dark text-white hover:bg-bambu-dark-tertiary'
                  }`}
                >
                  {t(`printers.camWall.statusMode.${m}`)}
                </button>
              ))}
            </div>
            <span className="block text-[11px] text-bambu-gray">
              {t('printers.camWall.settings.statusOverlayHint')}
            </span>
          </div>
          {showControls && onChangeControlsMode && (
            <div className="space-y-1">
              <span className="block text-xs font-medium text-white">
                {t('printers.camWall.settings.controls')}
              </span>
              <div
                role="radiogroup"
                aria-label={t('printers.camWall.settings.controls')}
                className="flex overflow-hidden rounded-md border border-bambu-dark-tertiary"
              >
                {CONTROLS_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={controlsMode === m}
                    onClick={() => onChangeControlsMode(m)}
                    className={`flex-1 px-2 py-1 text-xs ${
                      controlsMode === m
                        ? 'bg-bambu-green text-black font-semibold'
                        : 'bg-bambu-dark text-white hover:bg-bambu-dark-tertiary'
                    }`}
                  >
                    {t(`printers.camWall.controlsMode.${m}`)}
                  </button>
                ))}
              </div>
              <span className="block text-[11px] text-bambu-gray">
                {t('printers.camWall.settings.controlsHint')}
              </span>
            </div>
          )}
          {onChangePrintingOnly && (
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 h-3.5 w-3.5 rounded border-bambu-dark-tertiary bg-bambu-dark text-bambu-green focus:ring-bambu-green"
                checked={printingOnly}
                onChange={(e) => onChangePrintingOnly(e.target.checked)}
              />
              <span className="space-y-0.5">
                <span className="block text-xs font-medium text-white">
                  {t('printers.camWall.settings.printingOnly')}
                </span>
                <span className="block text-[11px] text-bambu-gray">
                  {t('printers.camWall.settings.printingOnlyHint')}
                </span>
              </span>
            </label>
          )}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-shrink-0 items-center justify-between text-xs text-bambu-gray">
        <span>
          {t('printers.camWall.summary', {
            live: Array.from(modeByPrinter.values()).filter((m) => m === 'live').length,
            snap: Array.from(modeByPrinter.values()).filter((m) => m === 'snapshot').length,
            total: displayedPrinters.length,
          })}
        </span>
        {/* Not merely hidden — a kiosk wall must not carry a focusable control
            it cannot act on. CSS-hiding would leave it tabbable. */}
        {settingsPopover}
      </div>

      {displayedPrinters.length === 0 ? (
        <div className="rounded-lg border border-bambu-dark-tertiary bg-bambu-dark p-6 text-center text-bambu-gray">
          {t('printers.camWall.noPrintingPrinters')}
        </div>
      ) : (
      <div
        ref={gridHostRef}
        className="min-h-0 w-full flex-1"
        data-testid="camwall-grid"
        style={{
          // When the parent does not constrain height, pin the host to the
          // measured remaining viewport so the packing math has a real box.
          height: gridBounds.height > 0 ? gridBounds.height : undefined,
          minHeight: gridBounds.height > 0 ? gridBounds.height : undefined,
        }}
      >
        <div
          className="grid h-full w-full"
          style={{
            gap: TILE_GAP_PX,
            gridTemplateColumns: `repeat(${layout.cols}, ${layout.tileWidth}px)`,
            gridTemplateRows: `repeat(${layout.rows}, ${layout.tileHeight}px)`,
            justifyContent: 'center',
            alignContent: 'center',
          }}
        >
          {displayedPrinters.map((p) => {
            const mode = modeByPrinter.get(p.id) ?? 'paused';
            const status = statusByPrinter.get(p.id);
            return (
              <div
                key={p.id}
                ref={(el) => {
                  tileRefs.current.set(p.id, el);
                }}
                data-printer-id={p.id}
                className="group/tile relative"
                style={{ width: layout.tileWidth, height: layout.tileHeight }}
              >
                <CameraTile
                  printerId={p.id}
                  printerName={p.name}
                  cameraRotation={p.camera_rotation}
                  mode={mode}
                  snapshotIntervalMs={snapshotIntervalSec * 1000}
                  connected={statusByPrinter.get(p.id)?.connected ?? false}
                  hasExternalCamera={printerHasExternalCamera(p) || Boolean(p.has_external_camera)}
                  statusMode={statusMode}
                  printerState={statusByPrinter.get(p.id)?.state ?? null}
                  progress={statusByPrinter.get(p.id)?.progress ?? null}
                  remainingMin={statusByPrinter.get(p.id)?.remaining_time ?? null}
                  layerNum={statusByPrinter.get(p.id)?.layer_num ?? null}
                  totalLayers={statusByPrinter.get(p.id)?.total_layers ?? null}
                  printName={
                    statusByPrinter.get(p.id)?.subtask_name ??
                    statusByPrinter.get(p.id)?.gcode_file ??
                    null
                  }
                  hmsErrorCount={
                    filterKnownHMSErrors(statusByPrinter.get(p.id)?.hms_errors ?? []).length
                  }
                  queuePreheat={status?.queue_preheat ?? null}
                  temperatures={status?.temperatures ?? null}
                  timeFormat={timeFormat}
                  onClick={onTileClick ? () => onTileClick(p.id, p.name) : undefined}
                />
                {/* Beside the tile, not in it: the tile is a button. Shown on
                    hover or focus where there is a pointer, always on a touch
                    screen, which has no hover. */}
                {showControls && (
                  <div
                    data-testid="camwall-tile-controls"
                    className={`absolute right-2 top-8 ${
                      controlsMode === 'always'
                        ? ''
                        : 'opacity-0 transition-opacity focus-within:opacity-100 group-hover/tile:opacity-100 [@media(hover:none)]:opacity-100'
                    }`}
                  >
                    <CameraTileControls
                      printerId={p.id}
                      printerName={p.name}
                      connected={status?.connected ?? false}
                      printerState={status?.state ?? null}
                      chamberLight={status?.chamber_light ?? null}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      )}
    </div>
  );
}
