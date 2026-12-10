/**
 * Seshat custom icons (24x24 line art, stroke = currentColor).
 *
 * Obsidian's addIcon() renders content inside a 0 0 100 100 viewBox, so each
 * icon is wrapped in a group scaled by 100/24. Stroke widths are set on the
 * group (in 24-unit space) so they survive the scale and keep the intended weight.
 */

export const ICON_SESHAT = "seshat-hieroglyph";
export const ICON_Y1 = "seshat-y1-scroll";
export const ICON_Y2 = "seshat-y2-scroll";

const SCALE = 100 / 24;

const SESHAT_BODY =
  // staff
  '<path d="M4.5 21V6.5a2.5 2.5 0 0 1 4.5-1.5" />' +
  // seven-pointed emblem above the head
  '<line x1="13" y1="8.5" x2="13" y2="6.2" /><circle cx="13" cy="4.2" r="1.4" />' +
  '<path d="M13 2.2v.6M13 5.6v.6M11 4.2h.6M14.4 4.2h.6M11.6 2.8l.4.4M14 5.2l.4.4M14.4 2.8l-.4.4M12 5.2l-.4.4" />' +
  // head, headband, trailing ribbon
  '<path d="M10.2 10.2c1.6-.8 4.4-.8 5.8.2" /><path d="M10.4 10.2l-.9 3.1h2.4v2.3h2.9c.3-2 .1-4.1-.9-5.4" />' +
  '<path d="M15.8 10.6l3.9 2.4" /><path d="M15.6 11.4l2.7 3.2" />' +
  // collar, shoulders, arms
  '<path d="M11.2 15.6c1 .9 2.6.9 3.6 0" /><path d="M7.2 21l1.5-3.4 2.9-1.2" /><path d="M18.8 21l-1.4-3.4-2.6-1.2" />' +
  '<path d="M7.8 19.2l2.1.6" /><path d="M18.2 19.2l-2.1.6" />';

const Y1_BODY =
  '<rect x="4" y="9" width="16" height="6" rx="2.5" /><path d="M5.8 9.2v5.6" /><path d="M18.2 9.2v5.6" />' +
  '<path d="M12 9v6" /><path d="M10.5 15l-1.2 2.5" /><path d="M13.5 15l1.2 2.5" />';

const Y2_BODY =
  '<rect x="4" y="10.5" width="16" height="5.5" rx="2.5" /><path d="M5.8 10.7v5.1" /><path d="M18.2 10.7v5.1" />' +
  '<path d="M12 10.5V7.2" /><circle cx="12" cy="5.6" r="1.6" /><path d="M10.6 16l-1.3 2.2" /><path d="M13.4 16l1.3 2.2" />';

function group(body: string, strokeWidth: number): string {
  return (
    `<g transform="scale(${SCALE.toFixed(6)})" fill="none" stroke="currentColor" ` +
    `stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${body}</g>`
  );
}

/** Content for Obsidian's addIcon (100x100 space). */
export const SESHAT_ICONS: Record<string, string> = {
  [ICON_SESHAT]: group(SESHAT_BODY, 1.45),
  [ICON_Y1]: group(Y1_BODY, 1.75),
  [ICON_Y2]: group(Y2_BODY, 1.75),
};

/** Standalone 24x24 SVG, for previews and docs. */
export function standaloneSvg(id: string): string {
  const body = { [ICON_SESHAT]: SESHAT_BODY, [ICON_Y1]: Y1_BODY, [ICON_Y2]: Y2_BODY }[id];
  const sw = id === ICON_SESHAT ? 1.45 : 1.75;
  if (!body) throw new Error(`Unknown icon: ${id}`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
  );
}

/** Pass Obsidian's addIcon in; keeps this module free of the obsidian import (testable). */
export function registerSeshatIcons(add: (id: string, svgContent: string) => void): void {
  for (const [id, content] of Object.entries(SESHAT_ICONS)) add(id, content);
}
