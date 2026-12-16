// When a Cam Wall tile shows its controls (#3479): on hover (and focus), so the
// picture stays clear, or always. Touch screens have no hover and always show
// them. Stored per browser, like the wall's other settings.
export type CamWallControlsMode = 'hover' | 'always';

export const CAM_WALL_CONTROLS_KEY = 'camWallControls';

export function savedCamWallControlsMode(): CamWallControlsMode {
  return localStorage.getItem(CAM_WALL_CONTROLS_KEY) === 'always' ? 'always' : 'hover';
}

export function saveCamWallControlsMode(mode: CamWallControlsMode): void {
  localStorage.setItem(CAM_WALL_CONTROLS_KEY, mode);
}

// When the wall only shows printers that are actively printing (preparing,
// slicing, running or paused). Stored per browser with the wall's other knobs.
export const CAM_WALL_PRINTING_ONLY_KEY = 'camWallPrintingOnly';

export function savedCamWallPrintingOnly(): boolean {
  return localStorage.getItem(CAM_WALL_PRINTING_ONLY_KEY) === 'true';
}

export function saveCamWallPrintingOnly(enabled: boolean): void {
  localStorage.setItem(CAM_WALL_PRINTING_ONLY_KEY, enabled ? 'true' : 'false');
}
