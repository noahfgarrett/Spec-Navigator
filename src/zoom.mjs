export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 8;
export const WHEEL_ZOOM_K = 0.001;

const PIXELS_PER_LINE = 16;
const PIXELS_PER_PAGE = 800;
const ZOOM_STEP = 0.25;
const EPSILON = 1e-6;

export function wheelZoomFactor(deltaY, deltaMode, k = WHEEL_ZOOM_K) {
  const unit = deltaMode === 1 ? PIXELS_PER_LINE : deltaMode === 2 ? PIXELS_PER_PAGE : 1;
  return Math.exp(-deltaY * unit * k);
}

export function clampZoom(scale) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
}

export function stepZoom(scale, direction) {
  const quarters = scale / ZOOM_STEP;
  const next = direction > 0 ? Math.floor(quarters + EPSILON) + 1 : Math.ceil(quarters - EPSILON) - 1;
  return clampZoom(next * ZOOM_STEP);
}
