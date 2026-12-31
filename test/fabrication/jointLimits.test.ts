import { describe, expect, test } from "bun:test";

import { limitDovetailTaper, limitFingerPlay } from "@/domain/purifier/jointLimits";
import { decodeSettings, encodeSettings } from "@/domain/purifier/settingsCodec";
import { defaultSettings, type RawPurifierSettings } from "@/domain/purifier/settingsModel";
import type { CutPoint } from "@/fabrication/laser/cutGeometry";
import { createLayout, requireCutPanelFabricationPlan } from "@/fabrication/purifierLayout";

// Some in-range pairs of joint settings describe a shape that folds over itself. The
// worst crashed the app on load; the rest exported overlapping cut lines.

const box: RawPurifierSettings = {
  ...defaultSettings,
  printDesign: "nukit-open-air",
  filters: 2,
  splitFrames: true,
  filterWidth: 495,
  filterDepth: 495,
  filterThickness: 44,
  materialThickness: 3,
};

// Whether an outline crosses or doubles back over itself. Joints only ever collide with
// their near neighbors, so a window along the outline is enough.
function overlapsItself(outline: readonly CutPoint[]): boolean {
  const n = outline.length;
  const side = (a: CutPoint, b: CutPoint, c: CutPoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < Math.min(n + i - 1, i + 150); j += 1) {
      const [a, b, c, d] = [outline[i], outline[(i + 1) % n], outline[j % n], outline[(j + 1) % n]];
      const [p1, p2, p3, p4] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
      if (p1 * p2 < -1e-9 && p3 * p4 < -1e-9) return true;
      if (Math.abs(p1) < 1e-9 && Math.abs(p2) < 1e-9) {
        const axis = Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? "x" : "y";
        const low = Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]));
        const high = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]));
        if (high - low > 1e-3) return true;
      }
    }
  }
  return false;
}

function expectCuttable(raw: RawPurifierSettings): void {
  for (const panel of requireCutPanelFabricationPlan(createLayout(raw), "test").cutPanels) {
    expect(panel.outline.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(true);
    expect(overlapsItself(panel.outline)).toBe(false);
  }
}

describe("joint setting limits", () => {
  test("finger play always leaves material between slots", () => {
    for (const fingerSpaceMultiplier of [0.5, 0.6, 0.8, 1, 1.1, 2]) {
      for (const fingerPlayMultiplier of [0, 0.25, 0.5, 0.55, 0.75, 0.95, 1]) {
        for (const kerfFit of [0, 0.1, 0.3]) {
          expectCuttable({ ...box, fingerSpaceMultiplier, fingerPlayMultiplier, kerfFit });
        }
      }
    }
  });

  test("dovetail taper is lowered to what the size and depth can hold", () => {
    for (const dovetailDepthMultiplier of [0.5, 1, 2]) {
      for (const dovetailSizeMultiplier of [0.75, 1.5, 3, 5]) {
        for (const dovetailTaper of [0, 40, 60, 80]) {
          for (const kerfFit of [0, 0.1, 0.3]) {
            expectCuttable({ ...box, dovetailDepthMultiplier, dovetailSizeMultiplier, dovetailTaper, kerfFit });
          }
        }
      }
    }
  }, 60_000);

  test("a link carrying the values that used to crash now opens", () => {
    const link = new URLSearchParams(encodeSettings(box));
    link.set("fingerSpaceMultiplier", "1");
    link.set("fingerPlayMultiplier", "1");
    const layout = createLayout(decodeSettings(link.toString()));
    expect(layout.rawSettings.fingerPlayMultiplier).toBe(0.95);
  });

  test("play does not shorten an edge too short for any finger", () => {
    for (const fanChamberDepth of [1, 2, 4]) {
      expectCuttable({ ...box, fanChamberDepth, fingerPlayMultiplier: 1 });
    }
  });

  test("settings that already fit are left exactly alone", () => {
    expect(limitFingerPlay(0, 2)).toBe(0);
    expect(limitFingerPlay(0.65, 0.7)).toBe(0.65);
    expect(limitFingerPlay(1, 1.1)).toBe(1);
    expect(limitDovetailTaper(50, 2, 1, 0.1 / 3)).toBe(50);
    expect(limitDovetailTaper(62.5, 3, 1, 0)).toBe(62.5);
    // Shallow, but it cuts cleanly.
    expect(limitDovetailTaper(50, 2, 0.5, 0.1 / 3)).toBe(50);
  });
});
