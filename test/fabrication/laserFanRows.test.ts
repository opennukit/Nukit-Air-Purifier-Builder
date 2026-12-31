import { describe, expect, test } from "bun:test";

import { defaultSettings, type RawPurifierSettings } from "@/domain/purifier/settingsModel";
import { evaluateBuildDiagnostics } from "@/fabrication/buildDiagnostics";
import type { CircleCut, CutPanel, RectCut } from "@/fabrication/laser/cutGeometry";
import { createLayout, createLaserSvg, requireCutPanelFabricationPlan } from "@/fabrication/purifierLayout";

// Laser and hand cut two-filter boxes stack extra rows of wall fans the same way the
// 3D print does, once the "Chamber width" override opens the chamber far enough.

const laser: RawPurifierSettings = {
  ...defaultSettings,
  printDesign: "nukit-open-air",
  cutStyle: "laser",
  filters: 2,
  filterWidth: 495,
  filterDepth: 495,
  filterThickness: 44,
  fanDiameter: 140,
  materialThickness: 3,
  fanChamberDepth: 300,
  fansLeft: -1,
  fansRight: -1,
  fansTop: -1,
  fansBottom: 0,
  cordHoleWall: "none",
};
const hand: RawPurifierSettings = { ...laser, cutStyle: "hand", materialThickness: 5 };
const styles = [["laser", laser], ["hand", hand]] as const;

const panelsOf = (raw: RawPurifierSettings): readonly CutPanel[] => requireCutPanelFabricationPlan(createLayout(raw), "test").cutPanels;
const circles = (panel: CutPanel, role: CircleCut["role"]): CircleCut[] =>
  panel.cuts.filter((cut): cut is CircleCut => cut.type === "circle" && cut.role === role);
const rowsIn = (panel: CutPanel): number[] => [...new Set(circles(panel, "fan").map((fan) => Math.round(fan.cy * 100) / 100))].sort((a, b) => a - b);
const panel = (raw: RawPurifierSettings, id: string): CutPanel => {
  const found = panelsOf(raw).find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing panel ${id}`);
  return found;
};

describe("laser and hand cut wall fan rows", () => {
  test("rows are offered exactly when the chamber fits them", () => {
    const max = (raw: RawPurifierSettings, fanChamberDepth: number) => createLayout({ ...raw, fanChamberDepth }).laserFanRowsMax;
    expect([max(laser, 291), max(laser, 292), max(laser, 442)]).toEqual([1, 2, 3]);
    // Hand cut seats its fans 4 mm in from each side rather than 1 mm.
    expect([max(hand, 297), max(hand, 298), max(hand, 448)]).toEqual([1, 2, 3]);
    expect(max(laser, -1)).toBe(1);
    expect(createLayout({ ...laser, filters: 1 }).laserFanRowsMax).toBe(1);
  });

  for (const [name, base] of styles) {
    test(`${name}: every fanned wall is cut with both rows, and the counts agree`, () => {
      const one = createLayout(base);
      const two = createLayout({ ...base, fanRows: 2 });
      expect(two.summary.cadr.fanCount).toBe(2 * one.summary.cadr.fanCount);
      const cut = panelsOf({ ...base, fanRows: 2 });
      expect(cut.reduce((sum, p) => sum + circles(p, "fan").length, 0)).toBe(two.summary.cadr.fanCount);
      expect(cut.reduce((sum, p) => sum + circles(p, "screw").length, 0)).toBe(4 * two.summary.cadr.fanCount);
      for (const id of ["top-fan-wall", "left-side-wall", "right-side-wall"]) {
        expect(rowsIn(panel({ ...base, fanRows: 2 }, id))).toHaveLength(2);
      }
    });

    test(`${name}: openings stay on their panel, clear of the filter slots and each other`, () => {
      for (const fanChamberDepth of [298, 300, 337, 448, 600]) {
        for (const p of panelsOf({ ...base, fanRows: 20, fanChamberDepth })) {
          const bores = [...circles(p, "fan"), ...circles(p, "screw")];
          for (const bore of bores) {
            expect(bore.cx - bore.radius).toBeGreaterThan(0);
            expect(bore.cx + bore.radius).toBeLessThan(p.width);
            expect(bore.cy - bore.radius).toBeGreaterThan(0);
            expect(bore.cy + bore.radius).toBeLessThan(p.height);
          }
          const slots = p.cuts.filter((cut): cut is RectCut => cut.type === "rect" && cut.role === "finger-hole");
          for (const bore of bores) {
            for (const slot of slots) {
              const dx = Math.max(slot.x - bore.cx, 0, bore.cx - (slot.x + slot.width));
              const dy = Math.max(slot.y - bore.cy, 0, bore.cy - (slot.y + slot.height));
              expect(Math.hypot(dx, dy)).toBeGreaterThan(bore.radius);
            }
          }
          const fans = circles(p, "fan");
          fans.forEach((a, i) => fans.slice(i + 1).forEach((b) => {
            // Square frames: clear along one axis or the other.
            expect(Math.max(Math.abs(a.cx - b.cx), Math.abs(a.cy - b.cy))).toBeGreaterThanOrEqual(140);
          }));
        }
      }
    });

    test(`${name}: a chamber too narrow falls back to the same cut sheet as one row`, () => {
      for (const fanChamberDepth of [-1, 200]) {
        expect(createLaserSvg(createLayout({ ...base, fanRows: 3, fanChamberDepth }))).toBe(createLaserSvg(createLayout({ ...base, fanChamberDepth })));
      }
    });

    test(`${name}: stacking rows does not raise a false tight-spacing warning`, () => {
      const ids = (raw: RawPurifierSettings) => evaluateBuildDiagnostics(createLayout(raw)).map((entry) => entry.id).filter((id) => id === "tight-fan-margin");
      expect(ids({ ...base, fanRows: 2 })).toEqual(ids(base));
    });

    test(`${name}: a cord with no room between the rows is flagged, and clears with more`, () => {
      const collides = (fanChamberDepth: number): boolean => {
        const { fans } = createLayout({ ...base, fanRows: 2, fanChamberDepth, cordHoleWall: "back", cordHoleSide: "center" }).summary;
        return fans.type === "wall-banks" && fans.cordThroughFan;
      };
      expect(collides(300)).toBe(true);
      expect(collides(320)).toBe(false);
    });
  }

  test("a cord on a multi-row rear wall sits midway between the rows", () => {
    for (const [, base] of styles) {
      const rear = panel({ ...base, fanRows: 2, fanChamberDepth: 330, cordHoleWall: "back", cordHoleSide: "center" }, "top-fan-wall");
      const [low, high] = rowsIn(rear);
      expect(circles(rear, "cord")[0].cy).toBeCloseTo((low + high) / 2, 6);
    }
  });

  test("a laser top wall cord hole is centered on the wall it is cut in", () => {
    const cordOn = { ...laser, fansTop: 0, cordHoleWall: "back", cordHoleSide: "center" } as const;
    const cordY = (raw: RawPurifierSettings): number => circles(panel(raw, "top-fan-wall"), "cord")[0].cy;
    // The outline adds a joint allowance to each side, so compare with the panel's middle.
    const middle = (raw: RawPurifierSettings): number => panel(raw, "top-fan-wall").height / 2;
    const backFans = { ...cordOn, filters: 1, fansLeft: 0, fansRight: 0, backPlateFans: -1 } as const;
    for (const raw of [cordOn, { ...cordOn, fanChamberDepth: -1 }, { ...backFans, boxDepth: 120 }]) {
      expect(cordY(raw)).toBeCloseTo(middle(raw), 6);
    }
    // At 70 mm deep the hole used to sit on the edge of the panel.
    const shallow = { ...backFans, boxDepth: 70 };
    expect(cordY(shallow) + 5).toBeLessThan(panel(shallow, "top-fan-wall").height - 25);
    // One row of fans on the wall: the hole stays beside the row rather than in it.
    const beside = createLayout({ ...cordOn, fansTop: -1 });
    expect(beside.summary.fans.type === "wall-banks" && beside.summary.fans.cordThroughFan).toBe(false);
  });

  test("the hand cut sheet dimensions every row and stays on the sheet", () => {
    for (const [fanChamberDepth, fanRows] of [[300, 2], [448, 3], [1000, 6]] as const) {
      const raw = { ...hand, fanChamberDepth, fanRows, cordHoleWall: "right", cordHoleSide: "center" } as const;
      const sheet = requireCutPanelFabricationPlan(createLayout(raw), "test").cutSheet;
      const texts = sheet.shapes.filter((shape) => shape.type === "text");
      for (const row of rowsIn(panel(raw, "left-side-wall"))) {
        expect(texts.some((shape) => shape.text === `${Math.round(row)} mm`)).toBe(true);
      }
      for (const shape of sheet.shapes) {
        const xs = shape.type === "path" ? shape.points.map((point) => point.x) : shape.type === "text" ? [shape.x - 8] : [];
        expect(Math.min(0, ...xs)).toBe(0);
      }
    }
  });
});
