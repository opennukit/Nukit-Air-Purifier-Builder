import type { Millimeters } from "@/domain/units";
import type { FilterCadrCalibration } from "@/domain/purifier/cadr";

// A single STARKVIND filter's face. The STARKVIND 1x2 / 2x1 presets are exact
// grids of this unit, so the preview can draw the seams between the filters.
export const starkvindFilterUnit = { width: 365, depth: 285 } as const;

// If a filter footprint is an exact grid of STARKVIND units (in either
// orientation), report how many units span its width and depth so the preview
// can split the media into that many tiles. Returns null for a plain single
// filter or any non-STARKVIND size.
export function starkvindFilterTiling(
  width: Millimeters,
  depth: Millimeters,
): { readonly across: number; readonly down: number } | null {
  const tolerance = 1;
  const grid = (unitWidth: number, unitDepth: number): { across: number; down: number } | null => {
    const across = Math.round(width / unitWidth);
    const down = Math.round(depth / unitDepth);
    if (across < 1 || down < 1) {
      return null;
    }
    if (Math.abs(across * unitWidth - width) > tolerance || Math.abs(down * unitDepth - depth) > tolerance) {
      return null;
    }
    return { across, down };
  };
  const tiling =
    grid(starkvindFilterUnit.width, starkvindFilterUnit.depth) ??
    grid(starkvindFilterUnit.depth, starkvindFilterUnit.width);
  if (tiling === null || (tiling.across <= 1 && tiling.down <= 1)) {
    return null;
  }
  return tiling;
}

// One media grade offered within a single filter size. A size whose grades share
// identical outer dimensions (the European HVAC panel below) cannot be told apart
// by measurement, so the chosen grade is carried in settings instead.
export type FilterMediaGrade = {
  readonly id: string;
  readonly label: string;
  readonly cadr: FilterCadrCalibration;
};

// Stock filters offered by the "Filter size" selector. "Custom" is represented
// by the absence of a match. A preset matches in either orientation so swapping
// width/length keeps it selected.
export type FilterSizePreset = {
  readonly id: string;
  readonly label: string;
  readonly width: Millimeters;
  readonly depth: Millimeters;
  readonly thickness: Millimeters;
  // Present when the filter has its own measured CADR calibration; absent means the
  // MERV-13 furnace baseline is used (all the plain furnace filters below). When
  // grades are present this is the default grade's calibration.
  readonly cadr?: FilterCadrCalibration;
  // Media grades sold in this exact size. The first entry is the default. Omitted
  // for a size sold in one grade only, which is every furnace filter here.
  readonly grades?: readonly FilterMediaGrade[];
};

// STARKVIND is a packaged EPA12 particle filter (~99.5% PM2.5) modeled on its plain
// frontal area (no furnace frame or pleats). res is solved so the measured reference
// box (4x Arctic P14 Max + 2x STARKVIND, 85% build efficiency, eff 0.99) reproduces
// its ~240 CFM CADR against the current measured (Cybenetics) fan data.
const STARKVIND_CADR: FilterCadrCalibration = { cls: "EPA12", eff: 0.99, res: 1.494, area: "direct" };

// The 592 x 592 x 48 mm panel is the common European air handling unit size (filter
// front dimensions per EN 15805), sold in several media grades at one footprint.
// Calibrated from the published rated airflow and initial pressure drop of a pleated
// ABS-framed panel of this size: ePM1 55% (EN779 F7) at 2900 m3/h / 110 Pa, and
// ePM1 80% (F9) at 2500 m3/h / 120 Pa. Figures are from the Camfil EcoPleat G data
// sheet (2024-09-19 revision), which is attribution for where the numbers came from
// and not a product recommendation; any panel of this size and grade should land
// close. Retailer listings for these parts disagree with the manufacturer's own
// figures, so prefer the data sheet when checking them.
//
// area is "direct" because this is a framed panel with its own rated pressure drop,
// not a furnace filter whose media area has to be inferred from the frame. On the
// plain 592 x 592 face the rated flows work out to 2.30 m/s for F7 and 1.98 m/s for F9,
// so the Performance view reports a face velocity that can be checked against the
// datasheet. res is then the multiplier on the MERV-13 baseline curve that lands the
// model on the published drop at that rated flow.
//
// eff is the plain mean of the three published ISO 16890 figures, which is how the
// MERV-13 baseline builds its own headline efficiency (MERV13_EFF averages its three
// particle-size bands). Using the ePM1 figure alone would be a different basis from
// the baseline every other preset here is measured against, and would rank this panel
// far below a 1 inch furnace filter in PC mode. The published figures are kept in
// breakdown so the efficiency tile can show what the mean is made of.
//
// boxEff is the ePM1 figure alone, because the box-fan model rates the furnace filters
// on a PM1/smoke basis (0.43 to 0.50) rather than on the three-band mean. Using the
// mean there ranked the F7 grade above a 2 inch MERV-13 purely from the basis.
//
// Note F9 is finer than the intermediate F8 grade (2900 m3/h / 160 Pa) AND easier
// flowing per unit face velocity, because it carries more media area, so F8 is
// dominated and is not offered.
const EURO_PANEL_EPM1_55: FilterCadrCalibration = {
  cls: "ePM1 55%",
  eff: (0.55 + 0.65 + 0.85) / 3,
  boxEff: 0.55,
  res: 1.77,
  area: "direct",
  breakdown: [
    { label: "ePM1", value: 0.55 },
    { label: "ePM2.5", value: 0.65 },
    { label: "ePM10", value: 0.85 },
  ],
};
const EURO_PANEL_EPM1_80: FilterCadrCalibration = {
  cls: "ePM1 80%",
  eff: (0.83 + 0.88 + 0.96) / 3,
  boxEff: 0.83,
  res: 2.366,
  area: "direct",
  breakdown: [
    { label: "ePM1", value: 0.83 },
    { label: "ePM2.5", value: 0.88 },
    { label: "ePM10", value: 0.96 },
  ],
};

export const euroPanelGrades: readonly FilterMediaGrade[] = [
  { id: "epm1-55", label: "ePM1 55% (F7)", cadr: EURO_PANEL_EPM1_55 },
  { id: "epm1-80", label: "ePM1 80% (F9)", cadr: EURO_PANEL_EPM1_80 },
];

export const filterSizePresets: readonly FilterSizePreset[] = [
  { id: "starkvind", label: "STARKVIND (365 x 285 x 35 mm)", width: 365, depth: 285, thickness: 35, cadr: STARKVIND_CADR },
  { id: "starkvind-1x2", label: "STARKVIND 1x2 (730 x 285 x 35 mm)", width: 730, depth: 285, thickness: 35, cadr: STARKVIND_CADR },
  { id: "starkvind-2x1", label: "STARKVIND 2x1 (365 x 570 x 35 mm)", width: 365, depth: 570, thickness: 35, cadr: STARKVIND_CADR },
  { id: "filter-10x10x1", label: '10" x 10" x 1" (241 x 241 x 19 mm)', width: 241, depth: 241, thickness: 19 },
  { id: "filter-16x24x1", label: '16" x 24" x 1" (394 x 597 x 19 mm)', width: 394, depth: 597, thickness: 19 },
  { id: "filter-16x25x1", label: '16" x 25" x 1" (394 x 622 x 19 mm)', width: 394, depth: 622, thickness: 19 },
  { id: "filter-20x20x1", label: '20" x 20" x 1" (501 x 501 x 19 mm)', width: 501, depth: 501, thickness: 19 },
  { id: "filter-20x20x2", label: '20" x 20" x 2" (495 x 495 x 44 mm)', width: 495, depth: 495, thickness: 44 },
  { id: "filter-14x30x1", label: '14" x 30" x 1" (350 x 757 x 19 mm)', width: 350, depth: 757, thickness: 19 },
  { id: "filter-20x25x1", label: '20" x 25" x 1" (500 x 622 x 19 mm)', width: 500, depth: 622, thickness: 19 },
  { id: "filter-24x24x1", label: '24" x 24" x 1" (603 x 603 x 19 mm)', width: 603, depth: 603, thickness: 19 },
  { id: "filter-20x30x1", label: '20" x 30" x 1" (495 x 749 x 19 mm)', width: 495, depth: 749, thickness: 19 },
  {
    id: "filter-euro-592x592x48",
    label: "European HVAC panel (592 x 592 x 48 mm)",
    width: 592,
    depth: 592,
    thickness: 48,
    cadr: EURO_PANEL_EPM1_55,
    grades: euroPanelGrades,
  },
];

// The grade a preset uses for a stored grade id: the matching grade, or the preset's
// default (its first) when the id is empty, unknown, or the preset has no grades. An
// unknown id resolves to the default rather than dropping the calibration, so an old
// or hand-edited link still gets an estimate.
export function resolveFilterMediaGrade(
  preset: FilterSizePreset | undefined,
  gradeId: string,
): FilterMediaGrade | undefined {
  const grades = preset?.grades;
  if (grades === undefined || grades.length === 0) {
    return undefined;
  }
  return grades.find((grade) => grade.id === gradeId) ?? grades[0];
}

// The preset whose dimensions match the measured filter (either orientation), or
// undefined for a custom size. toleranceMm widens the match: 0 (the default, used by
// the "Filter size" selector) means exact to the millimeter; a positive value counts
// a near-standard size as that preset.
export function matchedFilterSizePreset(
  width: Millimeters,
  depth: Millimeters,
  thickness: Millimeters,
  toleranceMm = 0,
): FilterSizePreset | undefined {
  const w = Math.round(width);
  const d = Math.round(depth);
  const t = Math.round(thickness);
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= toleranceMm;
  return filterSizePresets.find(
    (preset) =>
      near(t, preset.thickness) &&
      ((near(w, preset.width) && near(d, preset.depth)) || (near(w, preset.depth) && near(d, preset.width))),
  );
}

// The CADR model is calibrated for the stock filters, so a size within this tolerance
// of a stock preset counts as that filter for the estimate. Wider than the exact
// selector match so a standard filter (like the 495 x 495 x 44 Tempest default)
// measured a millimeter or two off still gets an estimate; a wildly off size
// (e.g. a 109 mm thick filter) stays custom and shows no estimate.
const STOCK_FILTER_CADR_TOLERANCE_MM = 6;

export function filterHasStockCadrData(width: Millimeters, depth: Millimeters, thickness: Millimeters): boolean {
  return matchedFilterSizePreset(width, depth, thickness, STOCK_FILTER_CADR_TOLERANCE_MM) !== undefined;
}

// The stock preset (carrying its CADR calibration, if any) that an entered filter
// matches for the estimate, using the same tolerance as filterHasStockCadrData.
export function matchedStockCadrPreset(
  width: Millimeters,
  depth: Millimeters,
  thickness: Millimeters,
): FilterSizePreset | undefined {
  return matchedFilterSizePreset(width, depth, thickness, STOCK_FILTER_CADR_TOLERANCE_MM);
}

// Every grade id any preset offers. Used to reject an id that no filter defines, so a
// hand-edited or malformed URL cannot carry arbitrary text back into every link the
// user then shares.
const knownFilterMediaGradeIds: ReadonlySet<string> = new Set(
  filterSizePresets.flatMap((preset) => (preset.grades ?? []).map((grade) => grade.id)),
);

export function canonicalFilterMediaGradeId(value: string): string {
  return knownFilterMediaGradeIds.has(value) ? value : "";
}

// The CADR calibration an entered filter should use: the selected media grade's
// figures when the matched stock size offers grades, otherwise the size's own
// calibration. Undefined for a custom size, which falls back to the MERV-13 furnace
// baseline in the estimator.
export function stockFilterCadrCalibration(
  width: Millimeters,
  depth: Millimeters,
  thickness: Millimeters,
  gradeId = "",
): FilterCadrCalibration | undefined {
  const preset = matchedStockCadrPreset(width, depth, thickness);
  return resolveFilterMediaGrade(preset, gradeId)?.cadr ?? preset?.cadr;
}
