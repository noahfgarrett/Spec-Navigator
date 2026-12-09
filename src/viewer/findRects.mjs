// Find-hit rectangles in PDF user space, derived from pdf.js text-content items.
//
// An item's `transform` places its baseline origin (e, f) and orientation; `width` is its advance
// along the baseline in PDF units. Glyph boxes run from the font's descent to its ascent around the
// baseline. pdf.js reports both, as fractions of the font size, in `textContent.styles[fontName]`.

const DEFAULT_ASCENT = 0.8;

/**
 * Ascent (above the baseline, > 0) and descent (below it, <= 0) as fractions of the font size.
 * Missing or implausible font metrics fall back to an ascent of 0.8 with the rest below the baseline.
 * @param {{ascent?: number, descent?: number} | null | undefined} style
 * @returns {{ascent: number, descent: number}}
 */
export function fontExtents(style) {
  const rawAscent = Number(style?.ascent);
  const rawDescent = Number(style?.descent);
  const hasAscent = rawAscent > 0 && rawAscent < 1.5;
  const hasDescent = rawDescent < 0 && rawDescent > -1;
  const ascent = hasAscent ? rawAscent : hasDescent ? 1 + rawDescent : DEFAULT_ASCENT;
  const descent = hasDescent ? rawDescent : ascent - 1;
  return ascent - descent >= 0.5 ? { ascent, descent } : { ascent: DEFAULT_ASCENT, descent: DEFAULT_ASCENT - 1 };
}

/**
 * Axis-aligned PDF-space box covering characters [start, end) of one text item.
 * `measure(text, fontFamily)` returns a rendered width (any unit) or null; it places the range
 * within the item the way pdf.js's text layer does. Without it, characters are spread evenly.
 * @returns {{x: number, y: number, width: number, height: number} | null}
 */
export function textRangeRect(item, start, end, style, measure) {
  const transform = item?.transform;
  if (!Array.isArray(transform) || transform.length < 6 || !transform.every(Number.isFinite)) return null;
  const text = String(item.str ?? '');
  const from = Math.max(0, Math.min(text.length, Math.floor(start)));
  const to = Math.max(from, Math.min(text.length, Math.floor(end)));
  if (!text.length || to <= from) return null;
  const [a, b, c, d, e, f] = transform;
  const fontSize = Math.hypot(c, d) || Number(item.height) || 0;
  if (!(fontSize > 0)) return null;
  const advance = Number(item.width) > 0 ? Number(item.width) : fontSize * text.length * 0.5;
  const [startFraction, endFraction] = rangeFractions(text, from, to, style?.fontFamily, measure);
  const baselineLength = Math.hypot(a, b) || 1;
  const along = [a / baselineLength, b / baselineLength];
  const up = Math.hypot(c, d) ? [c / fontSize, d / fontSize] : [-along[1], along[0]];
  const { ascent, descent } = fontExtents(style);
  const xs = [];
  const ys = [];
  for (const t of [advance * startFraction, advance * endFraction]) {
    for (const v of [descent * fontSize, ascent * fontSize]) {
      xs.push(e + along[0] * t + up[0] * v);
      ys.push(f + along[1] * t + up[1] * v);
    }
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function rangeFractions(text, from, to, fontFamily, measure) {
  if (typeof measure === 'function') {
    const full = Number(measure(text, fontFamily));
    if (full > 0) {
      const before = from ? Number(measure(text.slice(0, from), fontFamily)) : 0;
      const through = to === text.length ? full : Number(measure(text.slice(0, to), fontFamily));
      if (Number.isFinite(before) && Number.isFinite(through) && through > before) return [before / full, through / full];
    }
  }
  return [from / text.length, to / text.length];
}

/**
 * PDF-space boxes for a match spanning [start, end) of a page's joined text. `entries` are the
 * `{item, start, end}` ranges the matcher built; a match crossing items yields one box per item.
 * @returns {{x: number, y: number, width: number, height: number}[]}
 */
export function occurrenceRects(entries, start, end, styles, measure) {
  const rects = [];
  for (const entry of entries || []) {
    if (entry.end <= start) continue;
    if (entry.start >= end) break;
    const rect = textRangeRect(entry.item, Math.max(start, entry.start) - entry.start, Math.min(end, entry.end) - entry.start, styles?.[entry.item?.fontName], measure);
    if (rect && rect.width > 0 && rect.height > 0) rects.push(rect);
  }
  return rects;
}
