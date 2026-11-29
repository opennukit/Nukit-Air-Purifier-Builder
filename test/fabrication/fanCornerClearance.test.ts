import { describe, expect, test } from "bun:test";
import { defaultSettings, type RawPurifierSettings } from "@/domain/purifier/settingsModel";
import { createLayout } from "@/fabrication/purifierLayout";
import { createAirPurifierCutPanels, laserBackPlateFanMax } from "@/fabrication/laser/panels";
import type { CircleCut, CutPanelDraft } from "@/fabrication/laser/cutGeometry";

// A fan body projects into the box behind its opening. Where two fanned walls
// meet, their two bodies overlap only when BOTH fans sit within a body depth of
// that corner, so clearing one of the pair is enough. The side walls are the ones
// that move.
//
// Reported against a 501 x 501 two-filter box with 140 mm fans on the right and
// top walls: the top fan on the right wall left only 19.9 mm of clear wall before
// the corner, while a 140 mm fan body is 27 mm deep, so only a slim fan fitted.

const reported: RawPurifierSettings = {
  ...defaultSettings,
  printDesign: "nukit-open-air",
  cutStyle: "laser",
  filters: 2,
  splitFrames: true,
  filterWidth: 501,
  filterDepth: 501,
  filterThickness: 19,
  rim: 30,
  fanDiameter: 140,
  materialThickness: 3,
  filterFitClearance: 0.6,
  fansLeft: 0,
  fansRight: -1,
  fansTop: -1,
  fansBottom: 0,
};

function panelOf(raw: RawPurifierSettings, name: string): CutPanelDraft {
  const found = createAirPurifierCutPanels(createLayout(raw).configuration).find((panel) => panel.name === name);
  if (found === undefined) {
    throw new Error(`missing panel ${name}`);
  }
  return found;
}

// Fan centers in nominal panel coordinates. The drawn outline is offset by the
// joint tabs, so measuring clearance against nominalWidth needs that removed.
function fanCenters(panel: CutPanelDraft): number[] {
  const origin = panel.assemblyCenter.x - panel.nominalWidth / 2;
  return panel.cuts
    .filter((cut): cut is CircleCut => cut.type === "circle" && cut.role === "fan")
    .map((cut) => cut.cx - origin)
    .sort((a, b) => a - b);
}

describe("fan corner clearance", () => {
  test("one wall of a fanned corner clears the other fan's body", () => {
    const layout = createLayout(reported);
    const spec = layout.configuration.fan.spec;
    const radius = spec.diameter / 2;
    // The side walls run top to bottom, so their low end meets the top fan wall.
    const side = panelOf(reported, "Left side wall");
    const sideCenters = fanCenters(side);
    const sideClear = sideCenters[0] - radius;
    expect(sideClear).toBeGreaterThanOrEqual(spec.bodyDepth);
  });

  test("the reported box keeps all of its fans, the side row just shifts", () => {
    expect(createLayout(reported).summary.fans).toMatchObject({
      resolvedFans: { top: 3, bottom: 0, left: 0, right: 3 },
    });
  });

  test("the fan walls are left alone, so only the side rows move", () => {
    const top = panelOf(reported, "Top fan wall");
    const centers = fanCenters(top);
    const segment = (top.nominalWidth - 20) / centers.length;
    for (let index = 0; index < centers.length; index += 1) {
      expect(centers[index]).toBeCloseTo(10 + segment / 2 + index * segment, 6);
    }
  });

  test("a side wall meeting no fanned wall keeps its original even spread", () => {
    const opposite: RawPurifierSettings = { ...reported, fansTop: 0, fansBottom: 0, fansLeft: -1, fansRight: -1 };
    const side = panelOf(opposite, "Left side wall");
    const centers = fanCenters(side);
    const segment = (side.nominalWidth - 20) / centers.length;
    for (let index = 0; index < centers.length; index += 1) {
      expect(centers[index]).toBeCloseTo(10 + segment / 2 + index * segment, 6);
    }
  });

  test("a fan is dropped when the clearance leaves no room for it", () => {
    const tight: RawPurifierSettings = {
      ...defaultSettings,
      printDesign: "nukit-open-air",
      cutStyle: "laser",
      filters: 2,
      splitFrames: true,
      fanDiameter: 120,
      materialThickness: 3,
      fansLeft: -1,
      fansRight: 0,
      fansTop: -1,
      fansBottom: 0,
    };
    const resolved = createLayout(tight).summary.fans;
    if (resolved.type !== "wall-banks") {
      throw new Error("expected wall banks");
    }
    expect(resolved.resolvedFans.left).toBeLessThan(2);
    expect(resolved.resolvedFans.top).toBe(2);
  });

  test("the reported count always matches the openings cut, including hand cut", () => {
    const cases: RawPurifierSettings[] = [
      reported,
      { ...reported, fanDiameter: 120, filterWidth: 300, filterDepth: 300 },
      { ...reported, cutStyle: "hand", fanDiameter: 120, filterWidth: 300, filterDepth: 300, fansTop: -1, fansBottom: -1, fansLeft: -1, fansRight: -1 },
      { ...reported, filterWidth: 185, filterDepth: 330, fansLeft: -1, fansBottom: -1 },
    ];
    for (const raw of cases) {
      const fans = createLayout(raw).summary.fans;
      if (fans.type !== "wall-banks") {
        throw new Error("expected wall banks");
      }
      // The panel displayed as "Left side wall" carries the right bank.
      expect(fanCenters(panelOf(raw, "Left side wall"))).toHaveLength(fans.resolvedFans.right);
      expect(fanCenters(panelOf(raw, "Right side wall"))).toHaveLength(fans.resolvedFans.left);
      expect(fanCenters(panelOf(raw, "Top fan wall"))).toHaveLength(fans.resolvedFans.top);
      expect(fanCenters(panelOf(raw, "Bottom fan wall"))).toHaveLength(fans.resolvedFans.bottom);
    }
  });
});

// The one-filter back plate carries its own fan grid. Those fans project forward
// off the plate while a wall fan projects inward off its wall, so near a wall
// that carries fans the two bodies share the same space unless the grid is held
// clear. The grid slides just far enough rather than dropping a row wherever it
// can, and says on the part when it has moved.

function backPlate(raw: RawPurifierSettings): CutPanelDraft {
  const found = createAirPurifierCutPanels(createLayout(raw).configuration).find(
    (panel) => panel.id === "closed-back-panel",
  );
  if (found === undefined) {
    throw new Error("missing back plate");
  }
  return found;
}

function backFanCenters(panel: CutPanelDraft): { x: number; y: number }[] {
  const ox = panel.assemblyCenter.x - panel.nominalWidth / 2;
  const oy = panel.assemblyCenter.y - panel.nominalHeight / 2;
  return panel.cuts
    .filter((cut): cut is CircleCut => cut.type === "circle" && cut.role === "fan")
    .map((cut) => ({ x: cut.cx - ox, y: cut.cy - oy }));
}

const oneFilterBack: RawPurifierSettings = {
  ...defaultSettings,
  printDesign: "nukit-open-air",
  cutStyle: "laser",
  filters: 1,
  splitFrames: true,
  filterWidth: 365,
  filterDepth: 285,
  fanDiameter: 80,
  materialThickness: 3,
  backPlateFans: -1,
  fansLeft: 0,
  fansRight: 0,
  fansTop: -1,
  fansBottom: 0,
};

describe("back plate fan clearance", () => {
  test("back fans clear the body of a fan on the wall they meet", () => {
    const layout = createLayout(oneFilterBack);
    const spec = layout.configuration.fan.spec;
    const plate = backPlate(oneFilterBack);
    const centers = backFanCenters(plate);
    expect(centers.length).toBeGreaterThan(0);
    // The top fan wall carries fans, and the plate's high y edge meets it.
    const topClear = plate.nominalHeight - Math.max(...centers.map((c) => c.y)) - spec.diameter / 2;
    expect(topClear).toBeGreaterThanOrEqual(spec.bodyDepth);
  });

  test("the grid slides clear rather than dropping a row", () => {
    expect(backFanCenters(backPlate(oneFilterBack))).toHaveLength(12);
    expect(laserBackPlateFanMax(createLayout(oneFilterBack).configuration)).toBe(12);
  });

  test("a shifted grid says so on the part", () => {
    expect(backPlate(oneFilterBack).name).toBe("Back plate (offset grid)");
    const noWallFans: RawPurifierSettings = { ...oneFilterBack, fansTop: 0 };
    expect(backPlate(noWallFans).name).toBe("Back plate (fans)");
  });

  test("with no wall fans the grid is left exactly where it was", () => {
    const noWallFans: RawPurifierSettings = { ...oneFilterBack, fansTop: 0 };
    const plate = backPlate(noWallFans);
    const centers = backFanCenters(plate);
    const radius = createLayout(noWallFans).configuration.fan.spec.diameter / 2;
    // Centered: the margins at both ends of each axis match.
    const lowY = Math.min(...centers.map((c) => c.y)) - radius;
    const highY = plate.nominalHeight - Math.max(...centers.map((c) => c.y)) - radius;
    expect(lowY).toBeCloseTo(highY, 6);
    const lowX = Math.min(...centers.map((c) => c.x)) - radius;
    const highX = plate.nominalWidth - Math.max(...centers.map((c) => c.x)) - radius;
    expect(lowX).toBeCloseTo(highX, 6);
  });

  test("the reported maximum matches the grid actually cut", () => {
    const cases: RawPurifierSettings[] = [
      oneFilterBack,
      { ...oneFilterBack, fanDiameter: 140, filterWidth: 501, filterDepth: 495, fansRight: -1 },
      { ...oneFilterBack, cutStyle: "hand", materialThickness: 5, fanDiameter: 120 },
      { ...oneFilterBack, fansLeft: -1, fansRight: -1, fansBottom: -1 },
    ];
    for (const raw of cases) {
      const auto = backFanCenters(backPlate(raw)).length;
      expect(laserBackPlateFanMax(createLayout(raw).configuration)).toBe(auto);
    }
  });
  test("an exact fit still slides clear instead of staying centered", () => {
    // 188 mm wide with 80 mm fans lands the grid exactly on its limit, where a
    // floating point hair used to send it back to the centered block.
    const exact: RawPurifierSettings = {
      ...oneFilterBack,
      filterWidth: 188,
      filterDepth: 285,
      fansTop: 0,
      fansLeft: -1,
    };
    const layout = createLayout(exact);
    const spec = layout.configuration.fan.spec;
    const plate = backPlate(exact);
    const centers = backFanCenters(plate);
    expect(centers.length).toBeGreaterThan(0);
    // The plate's low x edge meets the left wall, which carries fans.
    const leftClear = Math.min(...centers.map((c) => c.x)) - spec.diameter / 2;
    expect(leftClear).toBeGreaterThanOrEqual(spec.bodyDepth);
  });
});
