// The owner's own highlights: storage shape, v1.0.4 migration, line merging, revision re-anchoring,
// and the mapping from a pdf.js text-layer selection to page-text offsets.
//
// A Highlight is {id, projectId, specNumber, pageIndex, text, color, rects, createdAt, fileKey?, textStart?,
// unplaced?, pageFractions?}. `textStart` is the text's offset in the page text when it was placed. `specNumber` holds the item's spec key (see highlightSpecKey). Rects are in PDF points,
// except for marks migrated from v1.0.4 (`pageFractions`), whose rects are fractions of the page box until
// the app converts them on first open. `fileKey` is the spec PDF's `path|size` when the rects were made.

export const HIGHLIGHT_COLORS = Object.freeze({ yellow:'#FFE45C', green:'#8BE38B', blue:'#8CC8FF', pink:'#FF9BC8' });
export const DEFAULT_HIGHLIGHT_COLOR = 'yellow';
export const HIGHLIGHTS_STORAGE_KEY = 'spec-navigator-highlights-v2';
export const MAX_HIGHLIGHTS = 5000;
const MAX_TEXT_LENGTH = 500;
const MAX_RECTS = 80;
const OPTIONAL_KEY_MARKERS = [['dat', 'DAT'], ['app', 'APP'], ['tbl', 'TBL'], ['hyphen', 'BLDG']];

export function isHighlightColor(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HIGHLIGHT_COLORS, value);
}

function normalizeRect(rect) {
  const normalized = { x:Number(rect?.x) || 0, y:Number(rect?.y) || 0, width:Number(rect?.width) || 0, height:Number(rect?.height) || 0 };
  return normalized.width > 0 && normalized.height > 0 && Object.values(normalized).every(Number.isFinite) ? normalized : null;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value ? value : '';
}

function newHighlightId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A valid Highlight, or null. A missing or unknown color becomes yellow. */
export function normalizeHighlight(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const projectId = nonEmptyString(raw.projectId);
  const specNumber = nonEmptyString(raw.specNumber);
  if (!projectId || !specNumber || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0 || !Array.isArray(raw.rects)) return null;
  const rects = raw.rects.slice(0, MAX_RECTS).map(normalizeRect).filter(Boolean);
  if (!rects.length) return null;
  const id = typeof raw.id === 'number' || typeof raw.id === 'string' ? String(raw.id) : '';
  const createdAt = Number(raw.createdAt);
  const highlight = {
    id:id || newHighlightId(), projectId, specNumber, pageIndex:raw.pageIndex,
    text:String(raw.text ?? '').slice(0, MAX_TEXT_LENGTH),
    color:isHighlightColor(raw.color) ? raw.color : DEFAULT_HIGHLIGHT_COLOR,
    rects, createdAt:Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
  };
  const fileKey = nonEmptyString(raw.fileKey);
  if (fileKey) highlight.fileKey = fileKey;
  if (Number.isInteger(raw.textStart) && raw.textStart >= 0) highlight.textStart = raw.textStart;
  if (raw.unplaced === true) highlight.unplaced = true;
  if (raw.pageFractions === true) highlight.pageFractions = true;
  return highlight;
}

/** Valid highlights in stored order, keeping the newest MAX_HIGHLIGHTS. */
export function normalizeHighlights(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeHighlight).filter(Boolean).slice(-MAX_HIGHLIGHTS);
}

/**
 * v1.0.4 marks are keyed `path|size`. Mapped keys become Highlights for `projectId` (yellow, rects still
 * page fractions, `fileKey` = the old key); unmapped marks are returned untouched for a later project.
 */
export function migrateLegacyHighlights(marks, projectId, legacyKeyToSpecNumber) {
  const migrated = [];
  const remaining = [];
  for (const mark of Array.isArray(marks) ? marks : []) {
    if (!mark || typeof mark.specKey !== 'string') continue;
    const specNumber = legacyKeyToSpecNumber?.get?.(mark.specKey);
    if (!specNumber) {
      remaining.push(mark);
      continue;
    }
    const highlight = normalizeHighlight({ ...mark, projectId, specNumber, fileKey:mark.specKey, pageFractions:true });
    if (highlight) migrated.push(highlight);
  }
  return { migrated, remaining };
}

/**
 * Joins rects on the same line (y and height within `tolerance`) that touch, overlap or are separated by
 * no more than a word space (half the line height), so a highlight has no seams between words or items.
 */
export function mergeLineRects(rects, tolerance = 2) {
  const merged = [];
  const sorted = (Array.isArray(rects) ? rects : []).map(normalizeRect).filter(Boolean).sort((a, b) => b.y - a.y || a.x - b.x);
  for (const rect of sorted) {
    const line = merged.find((other) => Math.abs(other.y - rect.y) <= tolerance && Math.abs(other.height - rect.height) <= tolerance
      && rect.x <= other.x + other.width + Math.max(tolerance, Math.min(other.height, rect.height) / 2)
      && other.x <= rect.x + rect.width + Math.max(tolerance, Math.min(other.height, rect.height) / 2));
    if (!line) {
      merged.push({ ...rect });
      continue;
    }
    const right = Math.max(line.x + line.width, rect.x + rect.width);
    const top = Math.max(line.y + line.height, rect.y + rect.height);
    line.x = Math.min(line.x, rect.x);
    line.y = Math.min(line.y, rect.y);
    line.width = right - line.x;
    line.height = top - line.y;
  }
  return merged;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function closestMatch(matches, distance) {
  let best = matches[0];
  let bestDistance = distance(best);
  for (const match of matches.slice(1)) {
    const value = distance(match);
    if (value < bestDistance) { best = match; bestDistance = value; }
  }
  return best;
}

/**
 * Finds the highlight's text on its page, then on the pages after and before it, up to `radius` away.
 * Whitespace runs match any whitespace. Pages that are not strings are skipped.
 * On the origin page, where the text may repeat ("Type MC"), the occurrence closest to `h.textStart`
 * wins; without one, the occurrence whose `options.matchY(pageIndex, start, end)` (PDF y of its box)
 * is closest to the old rects' y; otherwise the first. Nearby pages take the first occurrence.
 */
export function reanchorHighlight(h, pageTexts, radius = 2, options = {}) {
  const words = String(h?.text ?? '').trim().split(/\s+/).filter(Boolean);
  const origin = Number(h?.pageIndex);
  if (!words.length || !Number.isInteger(origin) || !Array.isArray(pageTexts)) return null;
  const pattern = new RegExp(words.map(escapeRegExp).join('\\s+'), 'g');
  const order = [origin];
  for (let distance = 1; distance <= radius; distance++) order.push(origin + distance, origin - distance);
  for (const pageIndex of order) {
    const text = pageTexts[pageIndex];
    if (pageIndex < 0 || typeof text !== 'string') continue;
    const matches = [...text.matchAll(pattern)].map((match) => ({ pageIndex, start:match.index, end:match.index + match[0].length }));
    if (!matches.length) continue;
    if (pageIndex !== origin || matches.length === 1) return matches[0];
    if (Number.isInteger(h.textStart)) return closestMatch(matches, (match) => Math.abs(match.start - h.textStart));
    const oldY = Number(h.rects?.[0]?.y);
    if (typeof options.matchY === 'function' && !h.pageFractions && Number.isFinite(oldY)) {
      return closestMatch(matches, (match) => {
        const y = Number(options.matchY(pageIndex, match.start, match.end));
        return Number.isFinite(y) ? Math.abs(y - oldY) : Infinity;
      });
    }
    return matches[0];
  }
  return null;
}

/**
 * The key highlights are stored under: the raw spec number plus `:DAT`/`:APP`/`:TBL`/`:BLDG` for an
 * included optional file, so optional files sharing a number keep separate highlights. A file without a
 * spec number is keyed by its path.
 */
export function highlightSpecKey(item) {
  if (!item) return '';
  const flags = new Set(Array.isArray(item.pdf?.optionalFlags) ? item.pdf.optionalFlags : []);
  const markers = OPTIONAL_KEY_MARKERS.filter(([flag]) => flags.has(flag)).map(([, marker]) => `:${marker}`).join('');
  if (item.specCode) return `${item.specCode}${markers}`;
  const path = String(item.pdf?.path || '');
  return path ? `file:${path}${markers}` : '';
}

/** A v1.0.4 rect (fractions of the page box) in PDF points, via the inverse of the viewport transform. */
export function pageFractionRectToPdf(rect, viewport) {
  const width = Number(viewport?.width);
  const height = Number(viewport?.height);
  const transform = viewport?.transform;
  if (!(width > 0) || !(height > 0) || !Array.isArray(transform) || transform.length < 6) return null;
  const [a, b, c, d, e, f] = transform;
  const determinant = a * d - b * c;
  if (!determinant) return null;
  const toPdf = (x, y) => [(d * (x - e) - c * (y - f)) / determinant, (a * (y - f) - b * (x - e)) / determinant];
  const [x1, y1] = toPdf(Number(rect?.x) * width, Number(rect?.y) * height);
  const [x2, y2] = toPdf((Number(rect?.x) + Number(rect?.width)) * width, (Number(rect?.y) + Number(rect?.height)) * height);
  return normalizeRect({ x:Math.min(x1, x2), y:Math.min(y1, y2), width:Math.abs(x2 - x1), height:Math.abs(y2 - y1) });
}

/**
 * A position in the page text (as built from the text-content items, `entries[i]` = item i) for a span
 * position. Span text is un-normalized and item text NFKC-normalized, so a length change is scaled.
 */
export function pageTextOffset(entries, position) {
  const entry = entries?.[position?.index];
  if (!entry) return null;
  const itemLength = entry.end - entry.start;
  const offset = position.length === itemLength ? position.offset : Math.round(position.offset * itemLength / (position.length || 1));
  return entry.start + Math.max(0, Math.min(itemLength, offset));
}

// pdf.js 4.10 appends one span per non-empty text item, in item order, to the text layer or to a
// (possibly nested) `.markedContent` span inside it; end-of-line items add a <br>. In tagged PDFs the
// struct-tree layer also appends an empty `span[role="img"]` per figure with alt text to its marked-content
// span, and text spans that point at annotations lose their role. Item spans always hold text.
function textLayerSpans(textLayer) {
  return [...textLayer.querySelectorAll('span')].filter((span) => !span.classList.contains('markedContent')
    && span.getAttribute('role') !== 'img' && span.textContent !== ''
    && (span.parentElement === textLayer || span.parentElement?.classList.contains('markedContent')));
}

function spanPosition(span, index, offset) {
  return { index, offset, length:span.textContent.length };
}

// A range boundary as {index, offset, length} of a text span. Between spans, a start moves to the next
// span's start and an end to the previous span's end; null when no span lies on that side.
function boundaryPosition(spans, node, offset, edge) {
  const element = node.nodeType === 1 ? node : node.parentElement;
  const owner = element?.closest('span');
  const ownerIndex = owner ? spans.indexOf(owner) : -1;
  if (ownerIndex >= 0) {
    const before = node.ownerDocument.createRange();
    before.setStart(owner, 0);
    before.setEnd(node, offset);
    return spanPosition(owner, ownerIndex, before.toString().length);
  }
  const probe = node.ownerDocument.createRange();
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    probe.setStart(spans[middle], 0);
    probe.collapse(true);
    // comparePoint < 0: the boundary is before this span's start.
    if (probe.comparePoint(node, offset) <= 0) high = middle; else low = middle + 1;
  }
  if (edge === 'start') return low < spans.length ? spanPosition(spans[low], low, 0) : null;
  return low > 0 ? spanPosition(spans[low - 1], low - 1, spans[low - 1].textContent.length) : null;
}

/**
 * The part of `range` inside one page's text layer, as span positions: {start, end, spanCount}. A range
 * that starts or ends outside the layer (a selection across pages) is clamped to the layer's text.
 * Null when the range covers no text in this layer.
 */
export function textLayerSelectionBounds(range, textLayer) {
  if (!range || !textLayer || !range.intersectsNode(textLayer)) return null;
  const spans = textLayerSpans(textLayer);
  if (!spans.length) return null;
  const last = spans.length - 1;
  const start = textLayer.contains(range.startContainer)
    ? boundaryPosition(spans, range.startContainer, range.startOffset, 'start')
    : spanPosition(spans[0], 0, 0);
  const end = textLayer.contains(range.endContainer)
    ? boundaryPosition(spans, range.endContainer, range.endOffset, 'end')
    : spanPosition(spans[last], last, spans[last].textContent.length);
  if (!start || !end || start.index > end.index || (start.index === end.index && start.offset >= end.offset)) return null;
  return { start, end, spanCount:spans.length };
}
