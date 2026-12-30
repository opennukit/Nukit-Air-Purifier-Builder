import { describe, expect, test } from "bun:test";

import { tempestCordFanCollision } from "@/domain/designs/tempest/cordFanCollision";
import { createTempestModel, type TempestModel } from "@/domain/designs/tempest/model";
import { decodeSettings, encodeSettings } from "@/domain/purifier/settingsCodec";
import { defaultSettings, type RawPurifierSettings } from "@/domain/purifier/settingsModel";
import { decodeShareToken, encodeShareToken } from "@/domain/purifier/shareLinkCodec";
import { featureAwarePrintableChunkGrid, grillFacesInPose } from "@/fabrication/printing/designs/tempest/chunkSlicing";
import { createTempestSettingsFromConfiguration } from "@/fabrication/printing/designs/tempest/settings";
import { createPrintDesignKit } from "@/fabrication/printing/printDesignKit";
import { createLayout } from "@/fabrication/purifierLayout";
import { cleanManifold, manifoldReport, totalGenus } from "../helpers/manifoldChecks";

// A two-filter 3D-print chamber opened wide enough can stack more than one row of
// wall fans. One row stays the default, so no existing design or link changes.

// A real v3 link: 592 x 592 x 48 panels, a 300 mm chamber, 140 mm fans left and right.
const V3_TOKEN =
  "AwKA1NIFgNTSBYDMOsDPJAGA86oBEmFyY3RpYy1wMTQtcHdtLXBzdAAAAAAAAYDTDoDTDoDiCaCcAcobASTAuAIBAZ-cAZ-cAQAAAgZjdXN0b20B4F3AmgwDAqDgFMCaDAEBwJoMgPoBAADAuVXAuAIAn5wBAYD_nQSA8QTAqQeA1NIFgPEEwKkHwNniBqDLmAHAjbcBgKdwwJoMwJoMAaCNBqCNBtAPwLgCwLgCAKCcAaCcAcC4AqCcAcCEPQEBAQAAAAAKbWF0dGUtZ3JheQABAYCJegEDB2JlZC0yNTaAm-4CB2VwbTEtODA";

const wide: RawPurifierSettings = decodeSettings(decodeShareToken(V3_TOKEN));

type SandwichModel = Extract<TempestModel, { readonly topology: "sandwich" }>;

function modelFor(raw: RawPurifierSettings): SandwichModel {
  const model = createTempestModel(createTempestSettingsFromConfiguration(createLayout(raw).configuration));
  if (model.topology !== "sandwich") {
    throw new Error("expected a sandwich model");
  }
  return model;
}

const rowsOf = (raw: RawPurifierSettings): readonly number[] => modelFor(raw).fanLayout.rowVerticalCenters;
const maxRowsOf = (raw: RawPurifierSettings): number => modelFor(raw).fanLayout.maximumRows;

describe("wall fan rows", () => {
  test("a link made before the setting keeps its single centered row", () => {
    expect(wide.fanRows).toBe(1);
    const model = modelFor(wide);
    expect(model.fanLayout.rowVerticalCenters).toEqual([model.box.wallHeight / 2]);
    expect(createLayout(wide).summary.cadr.fanCount).toBe(6);
  });

  test("two rows double the fans and raise the estimate by less than double", () => {
    const one = createLayout(wide).summary.cadr;
    const two = createLayout({ ...wide, fanRows: 2 }).summary.cadr;
    expect(two.fanCount).toBe(12);
    expect(two.cadrCfm).toBeGreaterThan(one.cadrCfm);
    expect(two.cadrCfm).toBeLessThan(2 * one.cadrCfm);
  });

  test("rows are offered exactly when the chamber fits them", () => {
    // Two 140 mm fans, the 10 mm gap, and the 2 mm headroom one row also gets.
    expect(maxRowsOf({ ...wide, fanChamberDepth: 291 })).toBe(1);
    expect(maxRowsOf({ ...wide, fanChamberDepth: 292 })).toBe(2);
    expect(maxRowsOf({ ...wide, fanChamberDepth: 442 })).toBe(3);
    expect(maxRowsOf({ ...wide, fanDiameter: 120, fanChamberDepth: 252 })).toBe(2);
    expect(maxRowsOf({ ...wide, fanChamberDepth: -1 })).toBe(1);
    // Narrower than the fan itself: still the one row it always had.
    expect(maxRowsOf({ ...wide, fanChamberDepth: 100 })).toBe(1);
  });

  test("every row stays inside the chamber and clear of the next", () => {
    for (const fanDiameter of [120, 140] as const) {
      for (let chamber = 250; chamber <= 1000; chamber += 7) {
        const model = modelFor({ ...wide, fanDiameter, fanChamberDepth: chamber, fanRows: 20 });
        const rows = model.fanLayout.rowVerticalCenters;
        expect(rows).toHaveLength(model.fanLayout.maximumRows);
        const flange = model.frame.outsideFlangeThickness;
        const low = model.filterLayout.flanges[0].zTop - flange;
        const high = model.filterLayout.flanges[1].zBottom - flange;
        expect(rows[0] - fanDiameter / 2).toBeGreaterThanOrEqual(low + 1 - 1e-6);
        expect(rows[rows.length - 1] + fanDiameter / 2).toBeLessThanOrEqual(high - 1 + 1e-6);
        for (let i = 1; i < rows.length; i += 1) {
          expect(rows[i] - rows[i - 1]).toBeGreaterThanOrEqual(fanDiameter + 10 - 1e-6);
        }
      }
    }
  });

  test("a request the chamber no longer fits falls back instead of overlapping", () => {
    expect(rowsOf({ ...wide, fanRows: 2, fanChamberDepth: 200 })).toHaveLength(1);
    expect(rowsOf({ ...wide, fanRows: 2, fanChamberDepth: -1 })).toHaveLength(1);
    // The other two layouts never take extra rows.
    expect(createLayout({ ...wide, fanRows: 2, tempestArrangement: "single-horizontal-top-filter" }).summary.cadr.fanCount).toBe(
      createLayout({ ...wide, tempestArrangement: "single-horizontal-top-filter" }).summary.cadr.fanCount,
    );
  });

  test("unreadable row counts become one row", () => {
    for (const value of ["", "abc", "-3", "0", "NaN"]) {
      const query = new URLSearchParams(encodeSettings(wide));
      query.set("fanRows", value);
      expect(rowsOf(decodeSettings(query.toString()))).toHaveLength(1);
    }
  });

  test("a fixed count applies to each row", () => {
    expect(createLayout({ ...wide, fanRows: 2, fansLeft: 2, fansRight: 0 }).summary.cadr.fanCount).toBe(4);
  });

  test("print seams never cut a fan in either row", () => {
    for (const bed of [{ width: 180, depth: 180, height: 180 }, { width: 256, depth: 256, height: 256 }, { width: 350, depth: 350, height: 350 }]) {
      for (const chamber of [292, 300, 330, 400]) {
        const model = modelFor({ ...wide, fanRows: 2, fanChamberDepth: chamber, fansTop: -1 });
        const pose = model.printablePose;
        const grid = featureAwarePrintableChunkGrid(model, pose, bed);
        const faces = grillFacesInPose(model, pose);
        expect(faces).toHaveLength(18);
        for (const face of faces) {
          [grid.boundariesX, grid.boundariesY, grid.boundariesZ].forEach((boundaries, axis) => {
            // A seam in the fan's own plane direction splits the wall, not the bore.
            if (face.normal[axis] !== 0) return;
            for (const boundary of boundaries) {
              expect(Math.abs(boundary - face.centre[axis])).toBeGreaterThanOrEqual(70);
            }
          });
        }
      }
    }
  });

  test("a two-row kit is watertight and cuts every extra fan opening", () => {
    // Plain bores keep the hole count readable: one opening and four screw holes per fan.
    const kitFor = (fanRows: number) =>
      createPrintDesignKit(createLayout({ ...wide, fanRows, hexGrill: false, chunkLabels: false, alignmentPinDiameter: 0 }), "unsplit");
    const one = kitFor(1);
    const two = kitFor(2);
    for (const part of two.parts) {
      expect(manifoldReport(part.mesh)).toEqual(cleanManifold);
    }
    const holes = (kit: typeof one): number => kit.parts.reduce((sum, part) => sum + totalGenus(part.mesh), 0);
    expect(holes(two) - holes(one)).toBe(6 * 5);
  });

  test("a cord between two close rows is flagged, and clears once there is room", () => {
    // Fans on the cord's wall: at 300 mm the gap between rows is narrower than the
    // cord hole and a full row cannot shift, so the existing warning has to fire.
    const onFanWall = { ...wide, fanRows: 2, fansTop: -1, cordHoleWall: "back", cordHoleSide: "center" } as const;
    expect(tempestCordFanCollision(modelFor({ ...onFanWall, fanChamberDepth: 300 }))).toBe(true);
    expect(tempestCordFanCollision(modelFor({ ...onFanWall, fanChamberDepth: 320 }))).toBe(false);
    // The original design's cord wall has no fans, so it stays clean.
    expect(tempestCordFanCollision(modelFor({ ...wide, fanRows: 2 }))).toBe(false);
  });

  test("the setting survives the long URL and a share token", () => {
    const query = encodeSettings({ ...wide, fanRows: 2 });
    expect(decodeSettings(query).fanRows).toBe(2);
    expect(decodeSettings(decodeShareToken(encodeShareToken(query))).fanRows).toBe(2);
  });

  test("a laser build carries the setting without using it", () => {
    const laser: RawPurifierSettings = { ...defaultSettings, printDesign: "nukit-open-air", filters: 2, fanChamberDepth: 300 };
    const strip = (raw: RawPurifierSettings) => JSON.stringify(createLayout(raw).fabrication);
    expect(strip({ ...laser, fanRows: 2 })).toBe(strip(laser));
  });
});
