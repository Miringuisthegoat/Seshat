import { describe, expect, it } from "vitest";
import { ICON_SESHAT, ICON_Y1, ICON_Y2, SESHAT_ICONS, registerSeshatIcons, standaloneSvg } from "../src/components/icons";

describe("seshat icons", () => {
  it("registers all three icons with distinct ids", () => {
    const seen: Record<string, string> = {};
    registerSeshatIcons((id, svg) => { seen[id] = svg; });
    expect(Object.keys(seen).sort()).toEqual([ICON_SESHAT, ICON_Y1, ICON_Y2].sort());
    expect(new Set([ICON_SESHAT, ICON_Y1, ICON_Y2]).size).toBe(3);
  });
  it("uses currentColor, round caps and the requested stroke widths", () => {
    for (const svg of Object.values(SESHAT_ICONS)) {
      expect(svg).toContain('stroke="currentColor"');
      expect(svg).toContain('fill="none"');
      expect(svg).toContain('stroke-linecap="round"');
      expect(svg).toContain('stroke-linejoin="round"');
      expect(svg).toContain("scale(4.166667)");
    }
    expect(SESHAT_ICONS[ICON_SESHAT]).toContain('stroke-width="1.45"');
    expect(SESHAT_ICONS[ICON_Y1]).toContain('stroke-width="1.75"');
    expect(SESHAT_ICONS[ICON_Y2]).toContain('stroke-width="1.75"');
  });
  it("Y1 has the central cord and Y2 the looped tie", () => {
    expect(SESHAT_ICONS[ICON_Y1]).toContain('<path d="M12 9v6" />');
    expect(SESHAT_ICONS[ICON_Y2]).toContain('<circle cx="12" cy="5.6" r="1.6" />');
  });
  it("Seshat has the staff and the rosette", () => {
    expect(SESHAT_ICONS[ICON_SESHAT]).toContain("M4.5 21V6.5a2.5 2.5 0 0 1 4.5-1.5");
    expect(SESHAT_ICONS[ICON_SESHAT]).toContain('<circle cx="13" cy="4.2" r="1.4" />');
  });
  it("standalone svg is well formed and rejects unknown ids", () => {
    expect(standaloneSvg(ICON_Y1)).toMatch(/^<svg [^>]*viewBox="0 0 24 24"/);
    expect(() => standaloneSvg("nope")).toThrow();
  });
});
