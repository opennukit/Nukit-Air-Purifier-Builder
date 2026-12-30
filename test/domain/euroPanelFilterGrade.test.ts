import { describe, expect, test } from "bun:test";

import { BOX_FAN_MODELS, estimateBoxCadr, FILTER_CURVES, cadrInternals, CFM_PER_M3H, type FilterCadrCalibration } from "@/domain/purifier/cadr";
import {
  euroPanelGrades,
  filterSizePresets,
  matchedFilterSizePreset,
  matchedStockCadrPreset,
  resolveFilterMediaGrade,
  stockFilterCadrCalibration,
} from "@/domain/purifier/filterPresets";
import { decodeSettings, encodeSettings } from "@/domain/purifier/settingsCodec";
import { decodeShareToken, encodeShareToken } from "@/domain/purifier/shareLinkCodec";
import { defaultSettings, type RawPurifierSettings } from "@/domain/purifier/settingsModel";
import { createLayout } from "@/fabrication/purifierLayout";

// The 592 x 592 x 48 mm European air handling unit panel is sold in several media
// grades at one footprint, so the grade cannot be measured off the part and rides in
// settings instead. These tests pin the calibration to the published datasheet
// figures and prove the grade reaches the estimate without leaking to other sizes.

const EURO_PANEL_ID = "filter-euro-592x592x48";

const euroPanel: RawPurifierSettings = {
  ...defaultSettings,
  printDesign: "nukit-open-air",
  cutStyle: "laser",
  filters: 2,
  splitFrames: true,
  filterWidth: 592,
  filterDepth: 592,
  filterThickness: 48,
  fanDiameter: 140,
  fanModel: "arctic-p14-max",
  materialThickness: 3,
  fansLeft: 0,
  fansRight: -1,
  fansTop: 0,
  fansBottom: 0,
};

// The pressure drop the model puts across the media at a given volume flow, in Pa.
// Mirrors the estimator: a resistance multiplier on the MERV-13 baseline curve, over
// the filter's own effective area.
function modelPressureDropPa(flowM3h: number, calibration: FilterCadrCalibration): number {
  // Reads the calibration's own area model rather than assuming one, so swapping it
  // for "furnace" fails this test instead of passing quietly on a different fit.
  const areaFt2 = cadrInternals.effAreaFt2({ w: 592, l: 592, t: 48 }, calibration.area ?? "furnace");
  const velocityFpm = (flowM3h * CFM_PER_M3H) / areaFt2;
  const { A, B } = FILTER_CURVES["merv-13"];
  return (calibration.res ?? 1) * (A * velocityFpm * velocityFpm + B * velocityFpm) * cadrInternals.PA_PER_INH2O;
}

describe("European HVAC panel grades", () => {
  test("the size is offered once, carrying both grades", () => {
    const matches = filterSizePresets.filter((preset) => preset.id === EURO_PANEL_ID);
    expect(matches).toHaveLength(1);
    expect(matches[0].grades?.map((grade) => grade.id)).toEqual(["epm1-55", "epm1-80"]);
    // The size's own calibration is the default grade's, so anything reading the
    // preset without asking for a grade still gets a consistent figure.
    expect(matches[0].cadr).toEqual(euroPanelGrades[0].cadr);
  });

  test("each grade reproduces its published rated airflow and initial pressure drop", () => {
    // ePM1 55% (F7) is rated 2900 m3/h at 110 Pa; ePM1 80% (F9) 2500 m3/h at 120 Pa.
    const f7 = euroPanelGrades[0].cadr;
    const f9 = euroPanelGrades[1].cadr;
    expect(modelPressureDropPa(2900, f7)).toBeCloseTo(110, 0);
    expect(modelPressureDropPa(2500, f9)).toBeCloseTo(120, 0);
  });

  test("efficiency is on the same basis as the MERV-13 baseline it is compared against", () => {
    // The baseline's headline figure is the mean of three particle-size bands, so
    // these have to be the mean of their three published ISO figures too. Using the
    // ePM1 figure alone reads as a far worse filter than a 1 inch furnace panel in
    // PC mode, purely from the basis.
    expect(euroPanelGrades[0].cadr.eff).toBeCloseTo((0.55 + 0.65 + 0.85) / 3, 10);
    expect(euroPanelGrades[1].cadr.eff).toBeCloseTo((0.83 + 0.88 + 0.96) / 3, 10);
    // And the published figures stay visible rather than hiding behind the mean.
    expect(euroPanelGrades[1].cadr.breakdown?.map((band) => band.value)).toEqual([0.83, 0.88, 0.96]);
  });

  test("box-fan mode rates the panel on the fine-particle basis the furnace filters use", () => {
    // The box-fan model rates MERV-13 at 0.43 to 0.50 on a PM1/smoke basis, so the
    // three-band mean would put the F7 grade above a 2 inch MERV-13 it should trail.
    const boxCadr = (filter: { w: number; l: number; t: number }, calibration?: FilterCadrCalibration) =>
      estimateBoxCadr({ nFilters: 4, filter, speed: 2, shroud: true, preset: BOX_FAN_MODELS[0], calibration });
    const panel = { w: 592, l: 592, t: 48 };
    const f7 = boxCadr(panel, euroPanelGrades[0].cadr);
    const f9 = boxCadr(panel, euroPanelGrades[1].cadr);
    expect(f7.filterEfficiency).toBe(0.55);
    expect(f9.filterEfficiency).toBe(0.83);
    expect(f7.cadrCfm).toBeLessThan(boxCadr({ w: 495, l: 495, t: 44 }).cadrCfm);
    expect(f9.cadrCfm).toBeGreaterThan(f7.cadrCfm);
  });

  test("the panel does not read as worse than a plain furnace filter", () => {
    const cadrOf = (raw: RawPurifierSettings): number => createLayout(raw).summary.cadr.cadrCfm;
    const furnace = cadrOf({ ...euroPanel, filterWidth: 501, filterDepth: 501, filterThickness: 19, filterGrade: "" });
    // A 48 mm ePM1 80% panel beating a 20 x 20 x 1 MERV-13 is the sanity floor; the
    // reverse would mean the efficiency bases have drifted apart again.
    expect(cadrOf({ ...euroPanel, filterGrade: "epm1-80" })).toBeGreaterThan(furnace);
  });

  test("the direct area model puts the rated point at the standard test velocity", () => {
    // 2900 m3/h across the plain 592 x 592 face is 2.30 m/s, the velocity the
    // datasheet figures are measured at. Getting this right is what makes the face
    // velocity in the Performance view checkable against the datasheet.
    const areaFt2 = cadrInternals.effAreaFt2({ w: 592, l: 592, t: 48 }, "direct");
    const velocityMs = ((2900 * CFM_PER_M3H) / areaFt2) * 0.00508;
    expect(velocityMs).toBeCloseTo(2.3, 2);
  });

  test("an empty or unknown grade resolves to the size's default", () => {
    const preset = matchedFilterSizePreset(592, 592, 48);
    expect(resolveFilterMediaGrade(preset, "")?.id).toBe("epm1-55");
    expect(resolveFilterMediaGrade(preset, "epm1-80")?.id).toBe("epm1-80");
    // An id from a future build, or a hand-edited link, still gets an estimate.
    expect(resolveFilterMediaGrade(preset, "epm1-99")?.id).toBe("epm1-55");
  });

  test("a panel measured a few millimeters off still offers and reports its grade", () => {
    // The estimate matches a stock size within a tolerance, so the grade control has
    // to follow the same tolerance. Matching it exactly instead left 592 x 592 x 47
    // using a grade with no way to see or change it.
    for (const thickness of [47, 45, 50]) {
      const nearMatch = matchedStockCadrPreset(592, 592, thickness);
      expect(nearMatch?.grades).toBeDefined();
      expect(resolveFilterMediaGrade(nearMatch, "epm1-80")?.id).toBe("epm1-80");
      const cadr = createLayout({ ...euroPanel, filterThickness: thickness, filterGrade: "epm1-80" }).summary.cadr;
      expect(cadr.filterClass).toBe("ePM1 80%");
    }
  });

  test("arbitrary text in the grade parameter does not survive into shared links", () => {
    const restored = decodeSettings(encodeSettings({ ...euroPanel, filterGrade: "<script>junk</script>" }));
    expect(restored.filterGrade).toBe("");
    // A real id is kept, so the guard is not simply clearing everything.
    expect(decodeSettings(encodeSettings({ ...euroPanel, filterGrade: "epm1-80" })).filterGrade).toBe("epm1-80");
  });

  test("a grade id cannot leak into a size that has no grades", () => {
    const furnace = matchedFilterSizePreset(501, 501, 19);
    expect(furnace?.grades).toBeUndefined();
    expect(resolveFilterMediaGrade(furnace, "epm1-80")).toBeUndefined();
    // So the furnace filter keeps the MERV-13 baseline whatever the stored grade is.
    expect(stockFilterCadrCalibration(501, 501, 19, "epm1-80")).toBeUndefined();
  });

  test("the selected grade reaches the calibration the estimate uses", () => {
    expect(stockFilterCadrCalibration(592, 592, 48, "")?.cls).toBe("ePM1 55%");
    expect(stockFilterCadrCalibration(592, 592, 48, "epm1-80")?.cls).toBe("ePM1 80%");
    expect(stockFilterCadrCalibration(592, 592, 48, "epm1-80")?.eff).toBeCloseTo((0.83 + 0.88 + 0.96) / 3, 10);
  });

  test("upgrading the grade raises the estimated CADR", () => {
    // The efficiency ratio between the grades always exceeds the worst-case flow
    // penalty their resistance ratio can impose, so the finer grade wins at every
    // operating point, not merely on a large face. This guards the constants: if a
    // future grade is added whose figures do not clear that bar, this fails.
    const f7 = createLayout(euroPanel).summary.cadr;
    const f9 = createLayout({ ...euroPanel, filterGrade: "epm1-80" }).summary.cadr;
    expect(f9.filterClass).toBe("ePM1 80%");
    expect(f7.filterClass).toBe("ePM1 55%");
    expect(f9.cadrCfm).toBeGreaterThan(f7.cadrCfm);
    // The finer media does cost some airflow; it is the capture that more than pays.
    expect(f9.flowM3h).toBeLessThan(f7.flowM3h);
  });

  test("the grade survives a settings query round-trip", () => {
    const restored = decodeSettings(encodeSettings({ ...euroPanel, filterGrade: "epm1-80" }));
    expect(restored.filterGrade).toBe("epm1-80");
  });

  test("the grade round-trips through a v3 share token", () => {
    const params = new URLSearchParams(encodeSettings({ ...euroPanel, filterGrade: "epm1-80" }));
    params.set("previewMode", "cut-sheet");
    params.set("fabricationMethod", "laser-svg");
    const restored = new URLSearchParams(decodeShareToken(encodeShareToken(params.toString())));
    expect(restored.get("filterGrade")).toBe("epm1-80");
  });

  test("v2 tokens (which predate the grade) still decode, defaulting to the base grade", () => {
    // A real token generated before the grade field existed (version byte 2), for a
    // 592 x 592 x 48 panel, so the fallback lands on a size that does have grades.
    const v2Token =
      "AgGA1NIFgNTSBYDMOsDPJAGA86oBAAAAAAAAAYDTDoDTDoDiCaCcAcobASTAuAIBAQAAn5wBAAIGY3VzdG9tAuBdwJoMBQKg4BTAmgwBAcCaDID6AQAAwLlVwLgCAJ-cAQHgiLoEgPEEwKkHwKP3BYDxBMCpB-Dujwegy5gBwI23AYCncMCaDMCaDAGgjQbg1APQD8C4AsC4AgCgnAGgnAHAuAKgnAHAhD0BAQEAAAAACm1hdHRlLWdyYXkBAQGAiXoCAQdiZWQtMjU2gKCcAQ";
    const restored = decodeShareToken(v2Token); // must not throw
    const settings = decodeSettings(restored);
    expect(settings.filterGrade).toBe("");
    expect(settings.filterWidth).toBe(592);
    // And it still earns an estimate, on the default grade.
    expect(stockFilterCadrCalibration(settings.filterWidth, settings.filterDepth, settings.filterThickness, settings.filterGrade)?.cls).toBe(
      "ePM1 55%",
    );
  });
});
