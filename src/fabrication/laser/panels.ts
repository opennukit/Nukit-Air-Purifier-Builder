import { fanRowOffsets, fanRowsToBuild, maxFanRows } from "@/domain/fanRows";
import type { CordHoleWall, PurifierSettings } from "@/domain/purifier/settingsModel";
import type { FilterCount } from "@/domain/purifier/designPresets";
import type { FanCountRequest, FanDiameter } from "@/domain/purifier/fans";
import { createAirPurifierGeometry, fanCenterYForWall, oneSideBackFanBoxDepth, twoFilterFanChamberOverride, type AirPurifierGeometry } from "@/domain/purifier/geometry";
import {
  cutPanelsToDocument,
  handCutLeftMarginMm,
  edgeSections,
  fingerHoleCutsAt,
  layoutCutPanelsInColumn,
  rectangularPanel,
  type CircleCut,
  type CutPanelAssembly,
  type CutPanelDraft,
  type CutFeature,
  type EdgeSection,
  type FilterRailKey,
  type GrillSpec,
  type LaidOutCutPanel,
} from "@/fabrication/laser/cutGeometry";
import type { BoxesDocument } from "@/ports/boxes/cutDocument";

// #######################################
// Public Cut-Sheet API
// #######################################

type AirPurifierCutSheet = {
  panels: LaidOutCutPanel[];
  document: BoxesDocument;
};

type FilterFingerHoleRow = {
  y: number;
  alignment: readonly EdgeSection[];
};

export function createAirPurifierCutSheet(settings: PurifierSettings): AirPurifierCutSheet {
  // Hand-cut sheets carry full reference dimensions on every panel, drawn OUTSIDE
  // the outline (engineering style), so each panel gets clear margins on the left
  // (height dimension) and above (width dimension + hole callout).
  const handCut = settings.design.type === "laser-cut" && settings.design.cutStyle === "hand";
  const gap = handCut ? 104 : boxesPartSpacing(settings);
  const cutPanels = createAirPurifierCutPanels(settings);
  const panels = layoutCutPanelsInColumn(
    cutPanels,
    gap,
    handCut ? Math.max(112, handCutLeftMarginMm(cutPanels)) : 0,
    handCut ? 104 : 0,
  );
  return {
    panels,
    document: cutPanelsToDocument(
      panels,
      settings.cutting.referenceScale,
      settings.cutting.labels,
      settings.cutting.kerfFit,
      handCut,
    ),
  };
}

export function createAirPurifierCutPanels(settings: PurifierSettings): CutPanelDraft[] {
  const geometry = createAirPurifierGeometry(settings);
  const width = geometry.filterDimensions.width;
  const fanDiameter = settings.fan.spec.diameter;
  const thickness = geometry.materialThickness;
  const rim = geometry.rim;
  const workingDepth = geometry.workingDepth;
  const filterHeight = geometry.filterDimensions.thickness;
  const chamberHeight = geometry.chamberHeight;
  const filterCount = settings.filterCount;
  const usesSplitRails = settings.frameConstruction.type === "split-rails";
  // Hand-cut (foamcore) mode: every joint is a plain taped butt edge (no fingers
  // or dovetails), there are no inner/outer filter flanges or rails, and the box
  // is sized snugly to the filter (depth handled in geometry). The filter is held
  // by the box and tape, so the rail/flange panels and filter-tab slots are gone.
  const handCut = settings.design.type === "laser-cut" && settings.design.cutStyle === "hand";
  const structuralEdges = (spec: string): RectPanelEdges =>
    handCut ? edgeSectionsFor("e".repeat(spec.length)) : edgeSectionsFor(spec);
  // One-side "Back" fans: the closed back panel gets a fan grid (the rest of the
  // box is unchanged). 0 = off, -1 = auto fill, >0 = exact count.
  const backPlateFans = settings.design.type === "laser-cut" ? settings.design.backPlateFans : 0;
  // When the one-side Back box sets a Box depth, the chamber (and so the rear wall
  // that covers it) is that deep instead of the fan diameter.
  // The laser rear fan wall only covers the fan band; the hand-cut box is a plain
  // rectangular prism, so its rear (top) panel is the full box face like the sides
  // and bottom.
  // The laser rear ("top") fan wall covers only the fan-clear band between the two
  // filter flanges; the flanges cover the rest of that face. Normally that band is
  // the fan diameter, but a two-filter fan-chamber override widens it, so the wall
  // must grow to match or the top of the box is left open.
  const rearWallHeight = handCut
    ? chamberHeight
    : laserRearWallHeight(settings);
  // Hand-cut lap joints: the top/bottom fan walls wrap OUTSIDE the two side walls,
  // so they run the full outer width (filter width plus one wall thickness at each
  // end) while the side walls fit BETWEEN them at the filter depth. The cavity then
  // equals the filter for a snug press-fit. Finger-jointed (laser) construction
  // keeps its own edge joinery, so its fan walls stay the plain filter width.
  const fanWallWidth = handCut ? width + 2 * thickness : width;
  const panels: CutPanelDraft[] = [];
  const cordCut = (wall: CordHoleWall): CircleCut | null => createCordHoleCut(wall, geometry, settings);
  // Hand cut has no filter rails poking through the walls, so no filter-tab slots.
  const fanWallFilterRows = handCut
    ? []
    : createFilterFingerHoleRows(geometry.filterFingerHoleYs, edgeSections("f"), edgeSections("f"));
  // The side walls carry the front fan wall's joint as FingerHoleEdge ("h")
  // slots set in from their edge by edge_width + thickness/2. So the front fan
  // wall seats that far inside the side walls' front edges, its teeth passing
  // through those slots. This is a placement (lap-joint) offset, not a geometry
  // change. (The rear fan wall mates the "EFE" edge notch and stays flush.)
  const fingerHoleInset = (settings.cutting.joints.finger.holeOffsetMultiplier + 0.5) * thickness;
  const rearFanWallY = rearFanWallCenterY(filterCount, chamberHeight, rearWallHeight);

  // Corner clearance: a fan body projects into the box, so a fan near a corner has
  // to clear the body of any fan on the wall it meets there. The same plan the
  // build summary uses, so the count reported and the openings cut always agree.
  const wallFanPlan = planWallFans(settings, width, workingDepth);
  const insetsFor = (wall: FanWall): FanEndInsets | null => wallFanPlan.insets[wall];

  panels.push(
    createFanWallPanel({
      id: "top-fan-wall",
      name: "Top fan wall",
      width: fanWallWidth,
      height: rearWallHeight,
      requestedFans: settings.fan.banks.top,
      fanEndInsets: insetsFor("top"),
      // Hand cut makes the rear wall span the FULL chamber, so centering the fans
      // on the wall (rearWallHeight / 2) drops them into the filter zone. Center
      // them on the fan-clear zone instead, matching the bottom and side walls. The
      // laser rear wall is only fan-diameter tall and already sits in the fan zone.
      fanCenterY: handCut ? fanCenterYForWall(filterCount, chamberHeight, thickness, filterHeight, fanDiameter, handCut) : rearWallHeight / 2,
      settings,
      edges: structuralEdges("ffff"),
      cordHole: cordCut("back"),
      assembly: {
        type: "placed",
        role: "rear-fan-wall",
        placement: {
          // Hand cut: the rear fan wall wraps OUTSIDE the side walls (its inner face
          // sits at the filter depth), so shift it out by half a thickness. Its ends
          // lap over the side walls' outer faces.
          position: [0, rearFanWallY, handCut ? workingDepth / 2 + thickness / 2 : workingDepth / 2],
          rotation: [0, 0, 0],
        },
      },
    }),
  );

  panels.push(
    createFanWallPanel({
      id: "bottom-fan-wall",
      name: "Bottom fan wall",
      width: fanWallWidth,
      height: chamberHeight,
      requestedFans: settings.fan.banks.bottom,
      fanEndInsets: insetsFor("bottom"),
      fanCenterY: fanCenterYForWall(filterCount, chamberHeight, thickness, filterHeight, fanDiameter, handCut),
      settings,
      edges: structuralEdges("ffff"),
      cuts: createFilterFingerHoleCuts(width, settings, fanWallFilterRows),
      cordHole: cordCut("front"),
      assembly: {
        type: "placed",
        role: "front-fan-wall",
        placement: {
          // Hand cut: the front fan wall also wraps outside the side walls, so shift
          // it out by half a thickness (mirror of the rear wall).
          position: [0, 0, handCut ? -(workingDepth / 2 + thickness / 2) : -workingDepth / 2 + fingerHoleInset],
          rotation: [0, 0, 0],
        },
      },
    }),
  );

  // boxes.py: side walls = [be, "h", te, le]. be = te = "fff" compound (split) or
  // "f"; le = "EFE" (2 filters) / "FE" (1 filter), where the "F" counterpart
  // section spans the chamber (back fan wall) and the "E" plain sections cover the
  // open filter regions. The chamber-clear span is the fan-diameter chamber, or
  // the user's Box depth for the one-side Back box.
  const chamberClear = chamberHeight - filterCount * (filterHeight + thickness);
  const bottomEdge = usesSplitRails ? compound("fff", [rim, workingDepth - 2 * rim, rim]) : edgeSections("f");
  let topEdge = bottomEdge;
  const leftEdge =
    filterCount === 2
      ? compound("EFE", [filterHeight + thickness, chamberClear, filterHeight + thickness])
      : compound("FE", [chamberClear, filterHeight + thickness]);
  if (filterCount === 1) {
    topEdge = edgeSections("f");
  }

  panels.push(
    createSideWallPanel({
      id: "left-side-wall",
      // Named for where it reads in the standing 3D view (this wall sits at -x,
      // which the default camera shows on the right). The id/role keep the
      // geometric -x ("left") sense.
      name: "Right side wall",
      width: workingDepth,
      height: chamberHeight,
      requestedFans: settings.fan.banks.left,
      fanEndInsets: insetsFor("left"),
      edgeSpec: handCut ? edgeSectionsFor("eeee") : [bottomEdge, edgeSections("h"), topEdge, leftEdge],
      settings,
      filterFingerHoleRows: handCut ? [] : createFilterFingerHoleRows(geometry.filterFingerHoleYs, bottomEdge, topEdge),
      // This panel is DISPLAYED as "Right side wall" (the id keeps the geometric
      // -x sense), so the user's "right" cord selection belongs here.
      cordHole: cordCut("right"),
      assembly: {
        type: "placed",
        role: "left-side-wall",
        placement: {
          // Preview only. The two-filter side wall is symmetric, so the 180deg
          // flip reads correctly. The one-filter wall is asymmetric, so it must be
          // a true mirror (reflection) of the right wall — rotation alone can't do
          // that, so reflect it (mirrored) and place it un-flipped.
          // Hand cut: nudge the side wall out by half a thickness so its inner face
          // lands at the filter edge and the fan walls lap over its outer face.
          position: [handCut ? -(width / 2 + thickness / 2) : -width / 2, 0, 0],
          rotation: filterCount === 1 ? [0, -Math.PI / 2, 0] : [Math.PI, -Math.PI / 2, 0],
          mirrored: filterCount === 1,
        },
      },
    }),
  );

  panels.push(
    createSideWallPanel({
      id: "right-side-wall",
      // Named for the view (+x reads on the left at the default camera).
      name: "Left side wall",
      width: workingDepth,
      height: chamberHeight,
      requestedFans: settings.fan.banks.right,
      fanEndInsets: insetsFor("right"),
      edgeSpec: handCut ? edgeSectionsFor("eeee") : [bottomEdge, edgeSections("h"), topEdge, leftEdge],
      settings,
      filterFingerHoleRows: handCut ? [] : createFilterFingerHoleRows(geometry.filterFingerHoleYs, bottomEdge, topEdge),
      // This panel is DISPLAYED as "Left side wall", so the user's "left" cord
      // selection belongs here.
      cordHole: cordCut("left"),
      assembly: {
        type: "placed",
        role: "right-side-wall",
        placement: {
          position: [handCut ? width / 2 + thickness / 2 : width / 2, 0, 0],
          rotation: [0, Math.PI / 2, 0],
        },
      },
    }),
  );

  if (handCut) {
    // No filter flanges or rails in hand-cut mode.
  } else if (usesSplitRails) {
    const longEdge = compound("DeD", [rim, width - 2 * rim, rim]);
    for (let filterIndex = 0; filterIndex < filterCount; filterIndex += 1) {
      const labelPrefix = filterCount === 1 ? "Filter frame" : `Filter ${filterIndex + 1}`;
      // Stable ids keep their original boxes.py rail-key slug; only the display
      // name was re-mapped to the part's position in the 3D view.
      const idBase = slugify(labelPrefix);
      panels.push(
        createRailPanel(
          `${idBase}-front-long-rail`,
          `${labelPrefix} outer top rail`,
          width,
          rim,
          [edgeSections("E"), edgeSections("h"), longEdge, edgeSections("h")],
          settings,
          filterRailAssembly(filterIndex, "front-long"),
        ),
      );
      panels.push(
        createRailPanel(
          `${idBase}-rear-long-rail`,
          `${labelPrefix} outer right rail`,
          workingDepth - 2 * rim,
          rim,
          edgeSectionsFor("hded"),
          settings,
          filterRailAssembly(filterIndex, "rear-long"),
        ),
      );
      panels.push(
        createRailPanel(
          `${idBase}-left-short-rail`,
          `${labelPrefix} outer left rail`,
          workingDepth - 2 * rim,
          rim,
          edgeSectionsFor("hded"),
          settings,
          filterRailAssembly(filterIndex, "left-short"),
        ),
      );
      panels.push(
        createRailPanel(
          `${idBase}-right-short-rail`,
          `${labelPrefix} outer bottom rail`,
          width,
          rim,
          [longEdge, edgeSections("h"), edgeSections("h"), edgeSections("h")],
          settings,
          filterRailAssembly(filterIndex, "right-short"),
        ),
      );

      panels.push(
        createRailPanel(
          `${idBase}-inner-long-rail`,
          `${labelPrefix} inner top rail`,
          width,
          rim,
          [edgeSections("F"), edgeSections("f"), longEdge, edgeSections("f")],
          settings,
          filterRailAssembly(filterIndex, "inner-long"),
        ),
      );
      panels.push(
        createRailPanel(
          `${idBase}-outer-long-rail`,
          `${labelPrefix} inner right rail`,
          workingDepth - 2 * rim,
          rim,
          edgeSectionsFor("fded"),
          settings,
          filterRailAssembly(filterIndex, "outer-long"),
        ),
      );
      panels.push(
        createRailPanel(
          `${idBase}-inner-short-rail`,
          `${labelPrefix} inner left rail`,
          workingDepth - 2 * rim,
          rim,
          edgeSectionsFor("fded"),
          settings,
          filterRailAssembly(filterIndex, "inner-short"),
        ),
      );
      panels.push(
        createRailPanel(
          `${idBase}-outer-short-rail`,
          `${labelPrefix} inner bottom rail`,
          width,
          rim,
          // Inner flange rear rail keeps its fingers (only the OUTER-frame rear
          // flange is plain on the loading side).
          [longEdge, edgeSections("f"), edgeSections("f"), edgeSections("f")],
          settings,
          filterRailAssembly(filterIndex, "outer-short"),
        ),
      );
    }
  } else {
    for (const layer of geometry.filterLayers) {
      panels.push(
        createFullFilterFramePanel(`Filter ${layer.index + 1} front frame`, width, workingDepth, "Ffff", settings, rim, {
          type: "placed",
          role: "filter-frame-panel",
          placement: {
            position: [0, layer.outerFrameY, 0],
            rotation: [Math.PI / 2, 0, 0],
          },
        }),
      );
      panels.push(
        createFullFilterFramePanel(`Filter ${layer.index + 1} rear frame`, width, workingDepth, "Ehhh", settings, rim, {
          type: "placed",
          role: "filter-frame-panel",
          placement: {
            position: [0, layer.innerFrameY, 0],
            rotation: [Math.PI / 2, 0, 0],
          },
        }),
      );
    }
  }

  if (filterCount === 1) {
    // The grid is held clear of any wall that carries fans, which can leave it
    // off center. The plate is a plain rectangle that would mount either way
    // round, so an off-center one says so on the part: the offset is deliberate,
    // and the 3D view shows which way up it goes.
    const backPlateGrid =
      backPlateFans !== 0
        ? createBackPlateFanGrid(width, workingDepth, backPlateFans, settings, wallFanPlan.counts)
        : { cuts: [] as CutFeature[], shifted: false };
    const backPlateName = backPlateGrid.shifted
      ? "Back plate (offset grid)"
      : "Back plate (fans)";
    panels.push(
      rectangularPanel({
        id: "closed-back-panel",
        name: backPlateFans !== 0 ? backPlateName : "Closed back panel",
        width,
        height: workingDepth,
        edges: structuralEdges("hhhh"),
        thickness,
        kerfFit: settings.cutting.kerfFit,
        jointSettings: settings.cutting.joints,
        cuts: backPlateGrid.cuts,
        assembly: {
          type: "placed",
          role: "closed-back",
          placement: {
            position: [0, chamberHeight / 2 - thickness / 2, 0],
            rotation: [Math.PI / 2, 0, 0],
          },
        },
      }),
    );
  }

  return panels;
}

// #######################################
// Back-Plate Fan Grid (one-side "Back" fans)
// #######################################

// A centred grid of fan bores (+ four screw holes each) over the closed back
// panel, kept a fan-radius-plus-wall in from each edge. `requested` < 0 fills the
// grid; a positive count lays out as a centred near-square block. Mirrors the
// 3D-Print bottom-plate grid.
// The most fans the one-side Back plate can fit (maxCols x maxRows), so the UI can
// offer 0..max like the 3D-print bottom plate. Mirrors createBackPlateFanGrid's grid.
export function laserBackPlateFanMax(settings: PurifierSettings): number {
  const geometry = createAirPurifierGeometry(settings);
  const wallCounts = planWallFans(settings, geometry.filterDimensions.width, geometry.workingDepth).counts;
  const limits = backPlateGridLimits(settings, geometry.filterDimensions.width, geometry.workingDepth, wallCounts);
  return limits.x.count * limits.y.count;
}

type BackGridAxis = {
  readonly low: number;
  readonly high: number;
  readonly count: number;
};

type BackGridLimits = {
  readonly pitch: number;
  readonly x: BackGridAxis;
  readonly y: BackGridAxis;
};

// How close a back-plate fan may sit to each edge of the plate. A back fan
// projects its body forward off the plate and a wall fan projects its body inward
// off its wall, so near a wall that carries fans the two bodies share the same
// space unless the grid is held clear. The plate's nominal rectangle IS the box
// cavity, so each edge is the matching wall's inner face and the same corner
// inset the side walls use applies here with no thickness to add.
function backPlateGridLimits(
  settings: PurifierSettings,
  width: number,
  height: number,
  wallCounts: Record<FanWall, number>,
): BackGridLimits {
  const fanDiameter = settings.fan.spec.diameter;
  const plain = settings.cutting.materialThickness + fanDiameter / 2;
  // Thick hand-cut stock can already clear a fan body on its own.
  const corner = Math.max(plain, cornerFanInset(settings));
  const pitch = fanDiameter + repackedFanGap;
  const axis = (length: number, lowFans: number, highFans: number): BackGridAxis => {
    const low = lowFans > 0 ? corner : plain;
    const high = highFans > 0 ? corner : plain;
    if (low === plain && high === plain) {
      // No fanned wall on this axis, so keep the original arithmetic exactly.
      return { low, high, count: backFansPerSide(length, plain, pitch) };
    }
    const span = length - low - high;
    return { low, high, count: span < 0 ? 0 : Math.max(0, Math.floor(1 + (span + 1e-6) / pitch)) };
  };
  // Plate x=0 meets the left wall and x=width the right; y=0 meets the bottom
  // fan wall and y=height the top.
  return {
    pitch,
    x: axis(width, wallCounts.left, wallCounts.right),
    y: axis(height, wallCounts.bottom, wallCounts.top),
  };
}

// How far the whole grid slides along one axis so its outermost fan clears a
// fanned wall. Zero whenever the centered block already clears, which keeps every
// unaffected plate exactly where it was.
function backGridAxisOffset(count: number, length: number, pitch: number, axis: BackGridAxis): number {
  if (count <= 0) {
    return 0;
  }
  const total = count <= 1 ? 0 : (count - 1) * pitch;
  const first = count === 1 ? length / 2 : (length - total) / 2;
  // Symmetric limits mean no fanned wall on this axis, so nothing moves.
  if (axis.low === axis.high) {
    return 0;
  }
  const lowest = axis.low;
  // An exact fit can land a hair under `lowest` through floating point, which
  // would otherwise fall back to the centered block and keep the collision. The
  // count already proved the row fits, so clamp rather than give up.
  const highest = Math.max(lowest, length - axis.high - total);
  return clamp(first, lowest, highest) - first;
}

function createBackPlateFanGrid(
  width: number,
  height: number,
  requested: number,
  settings: PurifierSettings,
  wallCounts: Record<FanWall, number>,
): { cuts: CutFeature[]; shifted: boolean } {
  const fanDiameter = settings.fan.spec.diameter;
  const limits = backPlateGridLimits(settings, width, height, wallCounts);
  const pitch = limits.pitch;
  const maxCols = limits.x.count;
  const maxRows = limits.y.count;
  const maximum = maxCols * maxRows;
  if (maximum <= 0) {
    return { cuts: [], shifted: false };
  }
  const target = requested < 0 ? maximum : Math.min(requested, maximum);
  if (target <= 0) {
    return { cuts: [], shifted: false };
  }

  const centers: { cx: number; cy: number }[] = [];
  let xOffset = 0;
  let yOffset = 0;
  if (target >= maximum) {
    xOffset = backGridAxisOffset(maxCols, width, pitch, limits.x);
    yOffset = backGridAxisOffset(maxRows, height, pitch, limits.y);
    const xs = centeredGridPositions(maxCols, width, pitch);
    const ys = centeredGridPositions(maxRows, height, pitch);
    for (const cy of ys) {
      for (const cx of xs) {
        centers.push({ cx: cx + xOffset, cy: cy + yOffset });
      }
    }
  } else {
    const { rows } = chooseBackGrid(target, maxCols, maxRows);
    const rowCounts = distributeBackRows(target, rows);
    // The block slides as one piece, so the shift comes off the widest row.
    const widest = rowCounts.reduce((most, count) => Math.max(most, count), 0);
    xOffset = backGridAxisOffset(widest, width, pitch, limits.x);
    yOffset = backGridAxisOffset(rows, height, pitch, limits.y);
    const ys = centeredGridPositions(rows, height, pitch);
    rowCounts.forEach((rowCount, rowIndex) => {
      for (const cx of centeredGridPositions(rowCount, width, pitch)) {
        centers.push({ cx: cx + xOffset, cy: ys[rowIndex] + yOffset });
      }
    });
  }

  const kerfFit = settings.cutting.kerfFit;
  const grill = fanGrillSpec(settings);
  const screwOffset = settings.fan.spec.screwSpacing / 2;
  const cuts: CutFeature[] = [];
  for (const { cx, cy } of centers) {
    cuts.push({ type: "circle", cx, cy, radius: kerfCorrectedRadius(Math.max(4, (fanDiameter - 4) / 2), kerfFit), role: "fan", grill });
    for (const dx of [-screwOffset, screwOffset]) {
      for (const dy of [-screwOffset, screwOffset]) {
        cuts.push({ type: "circle", cx: cx + dx, cy: cy + dy, radius: kerfCorrectedRadius(settings.cutting.screwHoleDiameter / 2, kerfFit), role: "screw" });
      }
    }
  }
  const moved = Math.abs(xOffset) > 1e-6 || Math.abs(yOffset) > 1e-6;
  return { cuts, shifted: moved };
}

// The honeycomb fan grill spec for the current design, or undefined when the
// grill is off (plain circular bore). Kerf is folded in by shrinking each hex
// and widening the rib by the same amount, so the cell pitch — and thus the cell
// positions — stay put while the cut holes come out at nominal size.
function fanGrillSpec(settings: PurifierSettings): GrillSpec | undefined {
  // Hand cut has no honeycomb grill (you can't hand-cut a hex field in foamcore):
  // the fan bore is a plain circle.
  if (settings.design.type !== "laser-cut" || !settings.design.hexGrill || settings.design.cutStyle === "hand") {
    return undefined;
  }
  const kerfFit = settings.cutting.kerfFit;
  return {
    hexFlatToFlat: Math.max(0.5, settings.design.hexSize - 2 * kerfFit),
    ribThickness: settings.design.hexSpacing + 2 * kerfFit,
    fullCellsOnly: settings.design.hexFullCellsOnly,
  };
}

function backFansPerSide(length: number, minEdge: number, pitch: number): number {
  const span = length - 2 * minEdge;
  return span < 0 ? 0 : Math.max(0, Math.floor(1 + span / pitch));
}

function centeredGridPositions(count: number, length: number, pitch: number): number[] {
  if (count <= 0) {
    return [];
  }
  const total = count <= 1 ? 0 : (count - 1) * pitch;
  const first = count === 1 ? length / 2 : (length - total) / 2;
  return Array.from({ length: count }, (_, index) => first + index * pitch);
}

// Squarest rows x cols block holding `count` (4 -> 2x2, 6 -> 3x2, 3 -> 1x3),
// preferring more columns than rows on a tie.
function chooseBackGrid(count: number, maxCols: number, maxRows: number): { cols: number; rows: number } {
  let best: { cols: number; rows: number; score: number[] } | null = null;
  for (let cols = 1; cols <= maxCols; cols += 1) {
    for (let rows = 1; rows <= maxRows; rows += 1) {
      if (cols * rows < count) {
        continue;
      }
      const score = [cols * rows - count, Math.abs(cols - rows), -cols, -rows];
      if (best === null || backGridLess(score, best.score)) {
        best = { cols, rows, score };
      }
    }
  }
  return best === null ? { cols: Math.max(1, Math.min(count, maxCols)), rows: 1 } : { cols: best.cols, rows: best.rows };
}

// Split `count` across `rows` evenly, heavier rows symmetric about the centre.
function distributeBackRows(count: number, rows: number): number[] {
  const base = Math.floor(count / rows);
  const counts = new Array<number>(rows).fill(base);
  let remaining = count - base * rows;
  if (remaining % 2 === 1 && rows % 2 === 1) {
    counts[(rows - 1) / 2] += 1;
    remaining -= 1;
  }
  let low = 0;
  let high = rows - 1;
  while (remaining >= 2 && low < high) {
    counts[low] += 1;
    counts[high] += 1;
    low += 1;
    high -= 1;
    remaining -= 2;
  }
  const centreOut = [...counts.keys()].sort((a, b) => Math.abs(a - (rows - 1) / 2) - Math.abs(b - (rows - 1) / 2));
  let index = 0;
  while (remaining > 0) {
    counts[centreOut[index % rows]] += 1;
    remaining -= 1;
    index += 1;
  }
  return counts;
}

function backGridLess(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return a[i] < b[i];
    }
  }
  return false;
}

// #######################################
// Wall Fan Rows
// #######################################

// Clearance one row of fans gets beyond the fan itself, both sides together. The
// laser chamber keeps 2 mm; hand cut keeps the 4 mm per side its fans are seated with.
const laserFanRowHeadroom = 2;
const handCutFanRowHeadroom = 8;

export type WallFanRows = {
  // Rows being cut, already capped at what the chamber fits.
  readonly rows: number;
  // The most the chamber fits, which is what the "Fan rows" control offers.
  readonly maximumRows: number;
  // Each row's center, measured from the center a single row would use.
  readonly offsets: readonly number[];
};

// Extra rows need the two-filter chamber opened with the "Chamber width" override;
// at its automatic width only one row ever fits, and a one-filter box has no such
// chamber.
export function laserWallFanRows(settings: PurifierSettings): WallFanRows {
  const chamber = twoFilterFanChamberOverride(settings);
  if (settings.design.type !== "laser-cut" || chamber === undefined) {
    return { rows: 1, maximumRows: 1, offsets: [0] };
  }
  const headroom = settings.design.cutStyle === "hand" ? handCutFanRowHeadroom : laserFanRowHeadroom;
  const diameter = settings.fan.spec.diameter;
  const maximumRows = maxFanRows(chamber, diameter, headroom);
  const rows = fanRowsToBuild(settings.cutting.fanRows, maximumRows);
  return { rows, maximumRows, offsets: fanRowOffsets(rows, chamber, diameter) };
}

// #######################################
// Fan Wall Panels
// #######################################

// How far a fan center must sit in from each end of its wall. A fan body projects
// into the box behind its opening, so where two fanned walls meet, the fan nearest
// that corner has to clear the neighbor's body. Ends that meet a fan-free wall
// keep the plain edge gap instead. See fanEndInsets.
export type FanEndInsets = {
  readonly low: number;
  readonly high: number;
};

// Plain end: the fan center sits a radius plus the usual 10 mm edge gap in.
export function plainFanInset(fanDiameter: number): number {
  return fanDiameter / 2 + 10;
}

// Clearance left between a fan opening and the neighboring fan's body (mm),
// matching the 3D print back-fan-to-wall-fan allowance.
const fanBodyClearance = 1;

// Corner end: the neighbor fan's body depth plus this fan's own radius. Measured
// from the panel's nominal end, which already sits at the neighbor's inner face,
// so unlike the 3D print frame there is no wall thickness to add.
export function cornerFanInset(settings: PurifierSettings): number {
  return settings.fan.spec.bodyDepth + settings.fan.spec.diameter / 2 + fanBodyClearance;
}

// Which wall each end of a given wall runs into. The two fan walls run left to
// right, so their low end meets the left side wall; the two side walls run top to
// bottom, so their low end meets the top fan wall. Verified against the assembly
// placements, which rotate the side walls a quarter turn.
const fanWallNeighbors = {
  top: { low: "left", high: "right" },
  bottom: { low: "left", high: "right" },
  left: { low: "top", high: "bottom" },
  right: { low: "top", high: "bottom" },
} as const;

export type FanWall = keyof typeof fanWallNeighbors;

function wallSpan(wall: FanWall, settings: PurifierSettings, filterWidth: number, workingDepth: number): number {
  if (wall !== "top" && wall !== "bottom") {
    return workingDepth;
  }
  // Hand cut fan walls lap outside the side walls, so they run wider than the
  // filter. Matches fanWallWidth in createAirPurifierCutSheet.
  const handCut = settings.design.type === "laser-cut" && settings.design.cutStyle === "hand";
  return handCut ? filterWidth + 2 * settings.cutting.materialThickness : filterWidth;
}

// End insets for one wall, given which of its neighbors actually carry fans.
// Null when neither neighbor has fans, which leaves the original even spread in
// place so a wall that meets no fan at either corner is completely untouched.
export function fanEndInsets(
  wall: FanWall,
  settings: PurifierSettings,
  neighborHasFans: (neighbor: FanWall) => boolean,
): FanEndInsets | null {
  // Two fans meeting at a corner collide only when BOTH sit within a body depth
  // of it, so clearing one of the pair is enough. Only the side walls move, which
  // also stops two short walls from insetting each other down to no fans at all.
  if (wall === "top" || wall === "bottom") {
    return null;
  }
  const neighbors = fanWallNeighbors[wall];
  const lowIsCorner = neighborHasFans(neighbors.low);
  const highIsCorner = neighborHasFans(neighbors.high);
  if (!lowIsCorner && !highIsCorner) {
    return null;
  }
  const corner = cornerFanInset(settings);
  const plain = plainFanInset(settings.fan.spec.diameter);
  return {
    low: lowIsCorner ? corner : plain,
    high: highIsCorner ? corner : plain,
  };
}

export type WallFanPlan = {
  // Fans along each wall, per row.
  readonly counts: Record<FanWall, number>;
  readonly insets: Record<FanWall, FanEndInsets | null>;
};

// Fan counts and end insets for all four walls, resolved together so the summary
// and the cut panels can never disagree. The first pass ignores corner clearance
// purely to learn which walls carry fans at all; the insets that implies are then
// used for the real counts AND handed to the panels, so both sides work from the
// same numbers.
export function planWallFans(
  settings: PurifierSettings,
  filterWidth: number,
  workingDepth: number,
): WallFanPlan {
  const diameter = settings.fan.spec.diameter;
  const walls: readonly FanWall[] = ["top", "bottom", "left", "right"];
  const span = (wall: FanWall): number => wallSpan(wall, settings, filterWidth, workingDepth);
  const unconstrained = {} as Record<FanWall, number>;
  for (const wall of walls) {
    unconstrained[wall] = resolveFanCount(settings.fan.banks[wall], span(wall), diameter);
  }
  const insets = {} as Record<FanWall, FanEndInsets | null>;
  const counts = {} as Record<FanWall, number>;
  for (const wall of walls) {
    insets[wall] = fanEndInsets(wall, settings, (neighbor) => unconstrained[neighbor] > 0);
    counts[wall] = resolveFanCount(settings.fan.banks[wall], span(wall), diameter, insets[wall]);
  }
  return { counts, insets };
}

// Every fan on each wall: the plan's per-row counts times the rows being cut.
export function resolveWallFanCounts(
  settings: PurifierSettings,
  filterWidth: number,
  workingDepth: number,
): Record<FanWall, number> {
  const { counts } = planWallFans(settings, filterWidth, workingDepth);
  const { rows } = laserWallFanRows(settings);
  return { top: counts.top * rows, bottom: counts.bottom * rows, left: counts.left * rows, right: counts.right * rows };
}

// Fans that fit between the two end insets at the minimum pitch.
function insetFanCapacity(length: number, fanDiameter: FanDiameter, insets: FanEndInsets): number {
  const span = length - insets.low - insets.high;
  if (span < 0) {
    return 0;
  }
  return Math.floor((span + 1e-6) / (fanDiameter + repackedFanGap)) + 1;
}

export function resolveFanCount(
  requestedFans: FanCountRequest,
  length: number,
  fanDiameter: FanDiameter,
  insets: FanEndInsets | null = null,
): number {
  const evenSpreadMax = Math.max(0, Math.floor((length - 20) / (fanDiameter + 10)));
  // Corner clearance can only ever take a fan away, never add one.
  const maxFans =
    insets === null ? evenSpreadMax : Math.min(evenSpreadMax, insetFanCapacity(length, fanDiameter, insets));
  if (requestedFans.type === "auto") {
    return maxFans;
  }
  return Math.min(maxFans, Math.max(0, requestedFans.count));
}

function createFanWallPanel(input: {
  id: string;
  name: string;
  width: number;
  height: number;
  requestedFans: FanCountRequest;
  fanEndInsets?: FanEndInsets | null;
  fanCenterY: number;
  settings: PurifierSettings;
  edges?: RectPanelEdges;
  cuts?: CutFeature[];
  cordHole?: CircleCut | null;
  assembly: CutPanelAssembly;
}): CutPanelDraft {
  const fanCuts = createFanCuts(input.width, input.height, input.requestedFans, input.settings, input.fanCenterY, input.cordHole, input.fanEndInsets ?? null);
  return rectangularPanel({
    id: input.id,
    name: input.name,
    width: input.width,
    height: input.height,
    edges: input.edges ?? edgeSectionsFor("ffff"),
    thickness: input.settings.cutting.materialThickness,
    kerfFit: input.settings.cutting.kerfFit,
    jointSettings: input.settings.cutting.joints,
    cuts: [...fanCuts, ...(input.cuts ?? []), ...(input.cordHole ? [input.cordHole] : [])],
    assembly: input.assembly,
  });
}

// #######################################
// Side Wall Panels
// #######################################

function createSideWallPanel(input: {
  id: string;
  name: string;
  width: number;
  height: number;
  requestedFans: FanCountRequest;
  fanEndInsets?: FanEndInsets | null;
  edgeSpec: RectPanelEdges;
  settings: PurifierSettings;
  filterFingerHoleRows: readonly FilterFingerHoleRow[];
  cuts?: CutFeature[];
  cordHole?: CircleCut | null;
  assembly: CutPanelAssembly;
}): CutPanelDraft {
  const sideWallHandCut =
    input.settings.design.type === "laser-cut" && input.settings.design.cutStyle === "hand";
  const fanCenterY =
    fanCenterYForWall(
      input.settings.filterCount,
      input.height,
      input.settings.cutting.materialThickness,
      input.settings.filter.thickness,
      input.settings.fan.spec.diameter,
      sideWallHandCut,
    );
  const fanCuts = createFanCuts(input.width, input.height, input.requestedFans, input.settings, fanCenterY, input.cordHole, input.fanEndInsets ?? null);
  return rectangularPanel({
    id: input.id,
    name: input.name,
    width: input.width,
    height: input.height,
    edges: input.edgeSpec,
    thickness: input.settings.cutting.materialThickness,
    kerfFit: input.settings.cutting.kerfFit,
    jointSettings: input.settings.cutting.joints,
    cuts: [
      ...fanCuts,
      ...createFilterFingerHoleCuts(
        input.width,
        input.settings,
        input.filterFingerHoleRows,
      ),
      ...(input.cuts ?? []),
      ...(input.cordHole ? [input.cordHole] : []),
    ],
    assembly: input.assembly,
  });
}

// Power-cord pass-through bore for one wall, mirroring the 3D-print cord rules.
// Returns null unless this wall is the chosen cord wall and the bore is real.
//   - left/right side walls: the hole sits `cornerOffset` along the depth, and
//     "Cord position" (side) slides it vertically inside the fan chamber, clear
//     of the filter flanges (center = chamber midline, left/right = the ends).
//   - front/back fan walls: centred vertically; "Cord position" slides it along
//     the wall width.
function createCordHoleCut(wall: CordHoleWall, geometry: AirPurifierGeometry, settings: PurifierSettings): CircleCut | null {
  const cord = settings.cutting.cordHole;
  if (cord.wall !== wall || cord.diameter <= 0) {
    return null;
  }
  const t = settings.cutting.materialThickness;
  const r = cord.diameter / 2;
  const margin = r + t;
  const radius = kerfCorrectedRadius(r, settings.cutting.kerfFit);
  const width = geometry.filterDimensions.width;
  const workingDepth = geometry.workingDepth;
  const chamberHeight = geometry.chamberHeight;
  const filterHeight = geometry.filterDimensions.thickness;

  if (wall === "left" || wall === "right") {
    // Corner offset is measured from the far (bottom) end of the wall, so the
    // cord defaults to the bottom corner rather than the top.
    const cx = clamp(workingDepth - Math.max(cord.cornerOffset, margin), margin, workingDepth - margin);
    const low = filterHeight + t + r;
    const high = chamberHeight - (settings.filterCount > 1 ? filterHeight + t : t) - r;
    const cy =
      cord.side === "center"
        ? clamp(chamberHeight / 2, Math.min(low, high), Math.max(low, high))
        : cord.side === "left"
          ? Math.min(low, high)
          : Math.max(low, high);
    return { type: "circle", cx, cy, radius, role: "cord" };
  }

  // The "side" (left/center/right) slides the cord along the wall width; the
  // vertical position sits in the fan-clear zone so the cord never runs through
  // the filter. Hand cut makes the front/back walls span the full chamber, so use
  // the fan-clear zone center (aligned with the fans); the laser rear wall
  // already covers just the fan zone, so its own center is right.
  const handCut = settings.design.type === "laser-cut" && settings.design.cutStyle === "hand";
  const cy = handCut
    ? fanCenterYForWall(settings.filterCount, chamberHeight, t, filterHeight, settings.fan.spec.diameter, handCut)
    : (wall === "back" ? rearWallCordSpan(settings, width, workingDepth) : chamberHeight) / 2;
  const along = cord.side === "center" ? width / 2 : cord.side === "left" ? Math.max(cord.cornerOffset, margin) : width - Math.max(cord.cornerOffset, margin);
  const cx = clamp(along, margin, width - margin);
  return { type: "circle", cx, cy, radius, role: "cord" };
}

// The laser rear wall spans the fan chamber: the fan diameter, unless a Box depth or a
// chamber width override sets it.
function laserRearWallHeight(settings: PurifierSettings): number {
  return oneSideBackFanBoxDepth(settings) ?? twoFilterFanChamberOverride(settings) ?? settings.fan.spec.diameter;
}

// The height the laser rear wall centers its cord hole in: the wall itself. The one
// exception is a single row of fans on that wall in an opened chamber. Centering there
// would put the hole in line with the fans, so it keeps its place beside the row.
function rearWallCordSpan(settings: PurifierSettings, width: number, workingDepth: number): number {
  const singleFanRow =
    laserWallFanRows(settings).rows === 1 && planWallFans(settings, width, workingDepth).counts.top > 0;
  return singleFanRow ? settings.fan.spec.diameter : laserRearWallHeight(settings);
}

// Clearance kept between the cord bore and any fan opening on the same wall (mm),
// matching the 3D-print cord/fan anti-collision.
const cordFanClearance = 1;
// Gap left between adjacent fans when they are re-packed to make room for a cord.
const repackedFanGap = 10;

// Fan centers spread evenly between the first and last allowed center, so the
// row sits as far from each end as the insets demand and the leftover room goes
// into the gaps between fans.
function spreadBetween(lo: number, hi: number, fanCount: number): number[] {
  if (fanCount === 1) {
    return [(lo + hi) / 2];
  }
  const pitch = (hi - lo) / (fanCount - 1);
  return Array.from({ length: fanCount }, (_, index) => lo + index * pitch);
}

// Fan-centre positions along a wall. Normally the fans are spread evenly, but if
// they would collide with the cord, they are re-packed closer together (minimum
// spacing, centred) and slid clear of the cord — exactly like the 3D print model
// (which keeps its corner-safe spread, leaving the corner cord untouched). The
// cord itself never moves.
function fanCenterXs(
  length: number,
  fanCount: number,
  fanDiameter: number,
  keepOut: { x: number; reach: number } | null,
  insets: FanEndInsets | null = null,
): number[] {
  // With no corner clearance in play the row keeps its original even spread, so
  // every design that does not meet a fanned wall at a corner is untouched.
  const spread =
    insets === null
      ? (() => {
          const segment = (length - 20) / fanCount;
          return Array.from({ length: fanCount }, (_, index) => 10 + segment / 2 + index * segment);
        })()
      : spreadBetween(insets.low, length - insets.high, fanCount);
  if (keepOut === null || !spread.some((cx) => Math.abs(cx - keepOut.x) < keepOut.reach)) {
    return spread;
  }
  const pitch = fanDiameter + repackedFanGap;
  const groupWidth = (fanCount - 1) * pitch;
  const edge = fanDiameter / 2 + 4;
  const loFirst = insets === null ? edge : insets.low;
  const hiFirst = (insets === null ? length - edge : length - insets.high) - groupWidth;
  if (hiFirst < loFirst) {
    return spread; // not enough room to re-pack; leave the even spread
  }
  const centeredFirst = (length - groupWidth) / 2;
  const positions = (first: number): number[] => Array.from({ length: fanCount }, (_, index) => first + index * pitch);
  const hits = (first: number): boolean => positions(first).some((cx) => Math.abs(cx - keepOut.x) < keepOut.reach);
  const first =
    [centeredFirst, keepOut.x + keepOut.reach, keepOut.x - keepOut.reach - groupWidth]
      .map((value) => clamp(value, loFirst, hiFirst))
      .filter((value) => !hits(value))
      .sort((a, b) => Math.abs(a - centeredFirst) - Math.abs(b - centeredFirst))[0];
  // No repacked start clears the cord (a wall packed to its max fan count). Keep the
  // even spread rather than a bunched min-pitch group that still collides; the
  // cord/fan build warning flags the residual overlap.
  return first === undefined ? spread : positions(first);
}

// #######################################
// Filter Rails and Frames
// #######################################

function createRailPanel(
  id: string,
  name: string,
  width: number,
  height: number,
  edges: RectPanelEdges,
  settings: PurifierSettings,
  assembly: CutPanelAssembly,
): CutPanelDraft {
  return rectangularPanel({
    id,
    name,
    width: Math.max(1, width),
    height: Math.max(1, height),
    edges,
    thickness: settings.cutting.materialThickness,
    kerfFit: settings.cutting.kerfFit,
    jointSettings: settings.cutting.joints,
    assembly,
  });
}

function createFullFilterFramePanel(
  name: string,
  width: number,
  height: number,
  edges: string,
  settings: PurifierSettings,
  rim: number,
  assembly: CutPanelAssembly,
): CutPanelDraft {
  const kerfFit = settings.cutting.kerfFit;
  return rectangularPanel({
    id: slugify(name),
    name,
    width,
    height,
    edges: edgeSectionsFor(edges),
    thickness: settings.cutting.materialThickness,
    kerfFit,
    jointSettings: settings.cutting.joints,
    cuts: [
      {
        type: "rect",
        x: rim / 2 + kerfFit,
        y: rim / 2 + kerfFit,
        width: width - rim - 2 * kerfFit,
        height: height - rim - 2 * kerfFit,
        radius: Math.max(0, 10 - kerfFit),
        role: "window",
      },
    ],
    assembly,
  });
}

// #######################################
// Fan Cuts
// #######################################

function createFanCuts(
  length: number,
  height: number,
  requestedFans: FanCountRequest,
  settings: PurifierSettings,
  centerY: number,
  cord?: CircleCut | null,
  insets: FanEndInsets | null = null,
): CutFeature[] {
  const fanDiameter = settings.fan.spec.diameter;
  const kerfFit = settings.cutting.kerfFit;
  const fanCount = resolveFanCount(requestedFans, length, fanDiameter, insets);
  if (fanCount === 0) {
    return [];
  }

  const cuts: CutFeature[] = [];
  const grill = fanGrillSpec(settings);
  const screwOffset = settings.fan.spec.screwSpacing / 2;
  const minCenter = fanDiameter / 2 + 4;
  const maxCenter = height - fanDiameter / 2 - 4;
  const center = minCenter <= maxCenter ? clamp(centerY, minCenter, maxCenter) : height / 2;
  // Extra rows are only allowed where the chamber already clears them, so they sit at
  // their exact offsets from the midline and need no clamp of their own.
  const { rows, offsets } = laserWallFanRows(settings);
  const rowCenters = rows === 1 ? [center] : offsets.map((offset) => centerY + offset);
  // Only avoid the cord horizontally if it actually shares a fan row's height. The
  // rows move together so the columns stay lined up.
  const reach = fanDiameter / 2 + (cord?.radius ?? 0) + cordFanClearance;
  const keepOut = cord && rowCenters.some((rowCenter) => Math.abs(cord.cy - rowCenter) < reach) ? { x: cord.cx, reach } : null;
  const xs = fanCenterXs(length, fanCount, fanDiameter, keepOut, insets);

  for (const cy of rowCenters) {
    for (const cx of xs) {
      cuts.push({
        type: "circle",
        cx,
        cy,
        radius: kerfCorrectedRadius(Math.max(4, (fanDiameter - 4) / 2), kerfFit),
        role: "fan",
        grill,
      });
      for (const dx of [-screwOffset, screwOffset]) {
        for (const dy of [-screwOffset, screwOffset]) {
          cuts.push({
            type: "circle",
            cx: cx + dx,
            cy: cy + dy,
            radius: kerfCorrectedRadius(settings.cutting.screwHoleDiameter / 2, kerfFit),
            role: "screw",
          });
        }
      }
    }
  }

  return cuts;
}

// #######################################
// Filter Finger Holes
// #######################################

function createFilterFingerHoleCuts(
  width: number,
  settings: PurifierSettings,
  holeRows: readonly FilterFingerHoleRow[],
): CutFeature[] {
  const cuts: CutFeature[] = [];
  const { joints, materialThickness, kerfFit } = settings.cutting;

  for (const row of holeRows) {
    cuts.push(...fingerHoleCutsForAlignedRow(width, row, materialThickness, kerfFit, joints));
  }

  return cuts;
}

function createFilterFingerHoleRows(
  holeYs: readonly number[],
  lowerAlignment: readonly EdgeSection[],
  upperAlignment: readonly EdgeSection[],
): FilterFingerHoleRow[] {
  return holeYs.map((y, index) => ({
    y,
    alignment: index === 0 ? lowerAlignment : upperAlignment,
  }));
}

function fingerHoleCutsForAlignedRow(
  width: number,
  row: FilterFingerHoleRow,
  materialThickness: number,
  kerfFit: number,
  jointSettings: PurifierSettings["cutting"]["joints"],
): CutFeature[] {
  const sections = normalizeAlignmentSections(row.alignment, width);
  const cuts: CutFeature[] = [];
  let cursor = 0;

  for (const section of sections) {
    if (shouldCutFingerHolesForSection(section)) {
      cuts.push(...fingerHoleCutsAt(cursor, row.y, section.length, 0, materialThickness, kerfFit, jointSettings));
    }
    cursor += section.length;
  }

  return cuts;
}

function normalizeAlignmentSections(sections: readonly EdgeSection[], width: number): EdgeSection[] {
  const specifiedLength = sections.reduce((total, section) => total + section.length, 0);
  if (specifiedLength > 0) {
    return [...sections];
  }

  const section = sections.find(shouldCutFingerHolesForSection);
  return section === undefined ? [] : [{ ...section, length: width }];
}

function shouldCutFingerHolesForSection(section: EdgeSection): boolean {
  return section.kind === "finger" || section.kind === "finger-counter" || section.kind === "finger-holes";
}

// #######################################
// Edge Patterns
// #######################################

type RectPanelEdges = readonly [readonly EdgeSection[], readonly EdgeSection[], readonly EdgeSection[], readonly EdgeSection[]];

function edgeSectionsFor(pattern: string): RectPanelEdges {
  if (pattern.length !== 4) {
    throw new Error("edgeSectionsFor: four edge chars required");
  }
  return [
    edgeSections(pattern[0] ?? "e"),
    edgeSections(pattern[1] ?? "e"),
    edgeSections(pattern[2] ?? "e"),
    edgeSections(pattern[3] ?? "e"),
  ];
}

function compound(pattern: string, lengths: readonly number[]): EdgeSection[] {
  return edgeSections(pattern, lengths);
}

// #######################################
// Small Geometry Helpers
// #######################################

function filterRailAssembly(filterIndex: number, railKey: FilterRailKey): CutPanelAssembly {
  return {
    type: "filter-rail",
    filterIndex,
    railKey,
  };
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rearFanWallCenterY(filterCount: FilterCount, chamberHeight: number, fanDiameter: number): number {
  if (filterCount === 1) {
    return (chamberHeight - fanDiameter) / 2;
  }
  return 0;
}

// Upstream boxes.py folds 2*burn into its part spacing because its drawn parts
// grow by burn per side; our panel outlines bake that growth into their own
// bounds, so only the material-based clearance remains here.
function boxesPartSpacing(settings: PurifierSettings): number {
  return settings.cutting.materialThickness * 0.5;
}

function kerfCorrectedRadius(radius: number, kerfFit: number): number {
  return Math.max(0.001, radius - kerfFit);
}
