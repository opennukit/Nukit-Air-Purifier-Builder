<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    normalizePurifierDraft,
    printDesignIdForPurifierDraft,
    serializePurifierDraft,
  } from "@/domain/purifier/airPurifier";
  import { decodePurifierDraftSettings, encodeSettings } from "@/domain/purifier/settingsCodec";
  import { decodeShareToken, encodeShareToken } from "@/domain/purifier/shareLinkCodec";
  import {
    applyTempestArrangement,
    applyTempestDesign,
    reconcileTempestDesign,
    defaultSettings,
    boxExhaustDiametersForWidth,
    cordHoleSides,
    cordHoleWalls,
    previewMaterialColorPresets,
    tempestDesigns,
    tempestDesignLabels,
    applyNukitLaserDesign,
    matchedNukitLaserDesign,
    nukitLaserDesigns,
    nukitLaserDesignLabels,
    type CordHoleSide,
    type CordHoleWall,
    type FilterSlotWall,
    type NukitLaserDesign,
    type PreviewMaterialColorId,
    type PurifierDraft,
    type RawPurifierSettings,
    type TempestDesign,
  } from "@/domain/purifier/settingsModel";
  import {
    defaultThreeDimensionalPrintDesignId,
    isPublicThreeDimensionalPrintDesignId,
    isStaticReferencePrintDesignId,
    type TempestArrangementPreset,
  } from "@/domain/purifier/designPresets";
  import {
    automaticFanCount,
    fanAppearanceForColor,
    fanColors,
    fixedFanCountOptions,
    type FanColor,
  } from "@/domain/purifier/fans";
  import { BOX_FAN_MODELS, CFM_PER_M3H, CUSTOM_FAN_ID, M3H_PER_CFM, pcFanModelsForGroup, type FanGroup, type CadrEstimate } from "@/domain/purifier/cadr";
  import { resolveFanModelId, type CadrFanMode } from "@/domain/purifier/buildCadr";
  import {
    filterHasStockCadrData,
    filterSizePresets,
    matchedFilterSizePreset,
    matchedStockCadrPreset,
    resolveFilterMediaGrade,
  } from "@/domain/purifier/filterPresets";
  import {
    advancedJointControls,
    cordHoleInfo,
    donutFilterDimensionControls,
    fanPlacementControls,
    filterDimensionControls,
    generatedGeometryControls,
    nukitPanelFitControls,
    tempestArrangementOptions,
    tempestBoxExhaustControls,
    tempestFitControls,
    tempestHexGrillControls,
    type BooleanSettingName,
    type DonutFilterDimensionName,
    type DonutNumberSettingName,
    type FanCountSettingName,
    type FilterDimensionName,
    type NumericSettingName,
  } from "@/app/controls/controlMetadata";
  import {
    fanSizeChoiceForSettings,
    recommendedFanDiameterOptions,
    type FanSizeChoice,
  } from "@/app/controls/fanSelection";
  import {
    readCheckboxInput,
    readFanCountControlValue,
    readNumberInput,
    requireSelect,
  } from "@/app/controls/inputReaders";
  import { createActivePrintSheetPlan } from "@/app/printSheetPlans";
  import { LruMap } from "@/app/lruMap";
  import { createPrintKitChannel } from "@/fabrication/printing/worker/kitWorkerClient";
  import { evaluateActiveExportDiagnostics, summarizeActiveBuildReadiness } from "@/app/diagnostics";
  import { staticReferenceFilesUrl } from "@/app/externalLinks";
  import { fabricationMethodLabel, fanColorLabels, previewMaterialColorLabel, swatchColor } from "@/app/labels";
  import {
        createPartsListItems,
    createPreviewSummaryItems,
    type PartsListItem,
    type SummaryItem,
  } from "@/app/summaries";
  import type { PreviewMode } from "@/app/workbench/previewMode";
  import {
    createPrintDesignSettingsMemory,
    rememberPrintDesignSettings,
    switchPrintDesignSettings,
    type PrintDesignSettingsMemory,
  } from "@/app/state/printDesignSettingsMemory";
  import {
    decodeWorkbenchState,
    encodeWorkbenchState,
    withFabricationMethod,
    withPreviewMode,
    withPrintVolumePreset,
    type WorkbenchState,
  } from "@/app/workbench/workbenchState";
  import {
    createWorkbenchViewModel,
    normalizeWorkbenchSession,
    normalizeWorkbenchStateForSettings,
    type WorkbenchControlPanels,
    type WorkbenchDesignContext,
    type WorkbenchFabricationPreview,
    type WorkbenchViewModel,
  } from "@/app/workbench/workbenchViewModel";
  import { exportBlockingDiagnostics, summarizeBuildReadiness, type BuildDiagnostic } from "@/fabrication/buildDiagnostics";
  import { createLaserDxf, createLaserSvg, createLayout, type LayoutResult } from "@/fabrication/purifierLayout";
  import { createTempestModel } from "@/domain/designs/tempest/model";
  import { createTempestSettingsFromLayout } from "@/fabrication/printing/designs/tempest/settings";
  import {
    createPrintableSheetPlanFromKit,
    exportFormats as fabricationMethods,
    findPrintVolumePreset,
    isCutSheetExportFormat,
    printVolumePresets,
    type ExportFormat,
    type PrintableSheetPlan,
    type PrintVolumePresetId,
  } from "@/fabrication/printing/printableKit";
  import { createPrintDesignStlZipFromKit, createPrintDesignThreeMfZipFromKit, printKitCacheKey, DOWNLOAD_BASE_NAME } from "@/fabrication/printing/printDesignKit";
  import type { PrintSheetThreePreviewPlan } from "@/rendering/three/printSheetThreePreview";
  import PurifierPreview from "@/app/svelte/PurifierPreview.svelte";
  import PrintSheetPreview from "@/app/svelte/PrintSheetPreview.svelte";

  // #######################################
  // State Model
  // #######################################

  type FabricationMethod = ExportFormat;
  type TransientButtonKey = "copy-top" | "copy-mobile" | "export-main" | "export-mobile";
  type TransientButtonLabels = Partial<Record<TransientButtonKey, string>>;

  // The print kit behind the generated sheet plan builds in a worker; the
  // "ready" state lives in the plan cache itself, so this tracks the build in
  // flight and the last failure (which keeps the previous plan on screen).
  // Both carry the cache key they answer, so a key is requested at most once:
  // not re-posted while building, and not retried after failing until the
  // settings change or the user retries (retryFailedPreviewBuild).
  type PrintKitBuildState =
    | { readonly type: "idle" }
    | { readonly type: "building"; readonly key: string }
    | { readonly type: "failed"; readonly key: string; readonly message: string };

  // The result of asking for the current settings' plan. "superseded" is a
  // normal outcome (the settings changed mid-build), distinct from a real
  // "failed" — the Download path must not show an error for it.
  type PlanRequestOutcome =
    | { readonly type: "ready"; readonly plan: PrintableSheetPlan }
    | { readonly type: "failed" }
    | { readonly type: "superseded" };

  // #######################################
  // Svelte State
  // #######################################

  // ##############################
  // Initial Session
  // ##############################

  // The site loads with the current Nukit Tempest Euro build by default (a print-3mf
  // tempest sandwich). It is generated from the Euro preset so it always tracks the
  // preset (fan model, fan banks, colour, etc.) rather than a stale hard-coded copy.
  // A shared link with its own params always wins; only a bare URL falls back here.
  const DEFAULT_SESSION_QUERY = `${encodeSettings(
    applyTempestDesign({ ...defaultSettings, printDesign: "nukit-tempest" }, "nukit-tempest-original"),
  )}&previewMode=enclosure&fabricationMethod=print-3mf&printVolume=bed-256`;
  // A compact shared link carries everything in a single `d` token; expand it back
  // to the canonical query string. Any other URL (legacy long links, hand-edited
  // params, or none) takes the original path unchanged. A malformed token falls
  // back to the default session rather than breaking the load.
  const rawInitialQuery = window.location.search.replace(/^\?/, "");
  const rawInitialParams = new URLSearchParams(rawInitialQuery);
  let initialSearch: string;
  if (rawInitialParams.has("d")) {
    try {
      initialSearch = decodeShareToken(rawInitialParams.get("d") ?? "");
    } catch {
      initialSearch = DEFAULT_SESSION_QUERY;
    }
  } else {
    initialSearch = rawInitialQuery.length > 0 ? rawInitialQuery : DEFAULT_SESSION_QUERY;
  }
  const initialUrlParams = new URLSearchParams(initialSearch);

  // Reduced-motion users get a still model by default; an explicit autoRotate
  // URL param is a deliberate choice in a shared link, so it still wins.
  function applyReducedMotionAutoRotateDefault(draft: PurifierDraft): PurifierDraft {
    const autoRotateIsExplicit = initialUrlParams.has("autoRotate");
    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (autoRotateIsExplicit || !prefersReducedMotion) {
      return draft;
    }
    return {
      ...draft,
      preview: {
        ...draft.preview,
        enclosure: { ...draft.preview.enclosure, autoRotate: false },
      },
    };
  }

  const initialSession = normalizeWorkbenchSession(
    applyReducedMotionAutoRotateDefault(decodePurifierDraftSettings(initialSearch)),
    decodeWorkbenchState(initialUrlParams),
  );
  let draft: PurifierDraft = initialSession.settings;
  let settings: RawPurifierSettings = serializePurifierDraft(draft);
  let workbenchState: WorkbenchState = initialSession.workbenchState;
  let workbenchView: WorkbenchViewModel = createWorkbenchViewModel(draft, workbenchState);
  let printDesignSettingsMemory: PrintDesignSettingsMemory = createPrintDesignSettingsMemory(draft);
  let transientButtonLabels: TransientButtonLabels = {};
  const transientLabelTimers = new Map<TransientButtonKey, number>();
  // A few warm plans, keyed like the assembled-kit cache, so toggling between
  // bed presets (or settings the user just left) re-renders without a rebuild.
  const generatedPrintSheetPlanCache = new LruMap<string, PrintableSheetPlan>(4);
  const printSheetKitChannel = createPrintKitChannel();
  let printSheetKitBuild: PrintKitBuildState = { type: "idle" };
  // In-flight split-plan builds keyed by cacheKey, so a second caller for the
  // same key (e.g. a Download click during a background build) awaits the same
  // build instead of starting a redundant one. Cleared when the build settles.
  const inFlightPlanByCacheKey = new Map<string, Promise<PlanRequestOutcome>>();
  // Reported up by PurifierPreview about its assembled tempest kit build.
  type AssembledBuildPhase = "idle" | "building" | "failed";
  let assembledPreviewBuildPhase: AssembledBuildPhase = "idle";
  // Flips true the first time the assembled preview reports a rendered model
  // ("idle"). The split plan only background-builds after this, so it never
  // competes with the initial unsplit build for the worker.
  let assembledFirstRenderDone = false;
  let purifierPreview: PurifierPreview | undefined;
  // First load shows a centered "Building model…" state until the first build
  // SUCCEEDS; after that, rebuilds only show the corner pill over the old
  // model. A failed first build stays in-progress, so the next attempt builds
  // front and center again instead of behind a pill over a blank canvas.
  type FirstPreviewBuild = "not-started" | "in-progress" | "done";
  let firstPreviewBuild: FirstPreviewBuild = "not-started";

  // ##############################
  // Derived View State
  // ##############################

  let previewMode: PreviewMode = workbenchView.previewMode;
  let fabricationMethod: FabricationMethod = workbenchView.fabricationMethod;
  // The Performance view is a UI-only overlay (not a 3D preview mode): it replaces
  // the canvas + toolbar + summary tiles with the estimated-results panel.
  let performanceView = false;
  let printVolumePresetId: PrintVolumePresetId = workbenchView.printVolumePresetId;
  let layout: LayoutResult = createLayout(draft);
  let exportDiagnostics: readonly BuildDiagnostic[] = [];
  let exportReadiness: BuildDiagnostic = summarizeBuildReadiness(layout);
  let previewSummaryItems: readonly SummaryItem[] = [];
  let partsItems: readonly PartsListItem[] = [];
  let generatedPrintSheetPlan: PrintableSheetPlan | null = null;
  let activePrintSheetPlan: PrintSheetThreePreviewPlan | null = null;
  let activeDesignContext: WorkbenchDesignContext = workbenchView.design;
  let activeFabricationPreview: WorkbenchFabricationPreview = workbenchView.fabricationPreview;
  let activeControlPanels: WorkbenchControlPanels = workbenchView.controlPanels;
  let isFourFilterTower = false;
  let showTempestWallFanControls = false;
  // The tempest "Advanced" accordion is collapsed by default; it reveals the
  // box/exhaust option and its variables, hex size/spacing, fan screw holes,
  // material thickness, and the cord wall/position/offset controls.
  let showTempestAdvanced = false;
  // The Laser Cut "Advanced" (joint tuning) accordion, collapsed by default to
  // match the 3D Print Advanced layout.
  let showLaserAdvanced = false;
  // Download file format per mode (a download-time choice, not a design setting):
  // laser exports SVG by default with DXF as an alternative; 3D print exports a
  // per-chunk 3MF ZIP by default with a per-chunk STL ZIP as an alternative.
  let laserDownloadFormat: "svg" | "dxf" = "svg";
  let printDownloadFormat: "3mf" | "stl" = "3mf";
  const laserFingerJointControls = advancedJointControls.filter((control) => control.name.startsWith("finger"));
  const laserDovetailControls = advancedJointControls.filter((control) => control.name.startsWith("dovetail"));
  // Laser Cut: "Filter rim" and "Fan screw size" live under Advanced; the main
  // "Material and fit" section keeps just material thickness and fit allowance.
  const laserAdvancedFrameControls = [
    ...nukitPanelFitControls.filter((control) => control.name === "rim"),
    ...generatedGeometryControls.filter((control) => control.name === "screwHoleDiameter"),
  ];
  const laserMaterialControls = generatedGeometryControls.filter((control) => control.name !== "screwHoleDiameter");
  // "Fit allowance" (kerf) only matters for laser cutting; hand-cut foamcore has no
  // kerf, so drop it there. "Filter fit clearance" renders under Parts > Filter
  // (shared with 3D print), not here.
  $: laserPanelFitControls = nukitPanelFitControls.filter(
    (control) => control.name !== "rim" && !(settings.cutStyle === "hand" && control.name === "kerfFit"),
  );
  // Chunk-label deboss is parked: hide its control until the placement is reworked.
  const SHOW_CHUNK_LABELS_CONTROL = true;
  let showBoxExhaustOption = false;
  let selectedFanSizeChoice: FanSizeChoice = fanSizeChoiceForSettings(settings.fanDiameter, settings.topExhaust);
  let isStaticReferenceControlsActive = false;
  let showCutSheetPreviewMode = false;
  let showPrintSheetsPreviewMode = true;
  let isDonutControlsActive = false;
  let isTempestControlsActive = false;
  // Honeycomb grill only applies to PC-fan exhausts; box/exhaust mode has no grill.
  let showHexGrillControls = false;
  let isNukitControlsActive = true;
  let showPrintSetupControls = true;
  let showAdvancedControls = true;
  let layoutSectionTitleText = "Fan placement";
  let partsSectionTitleText = "Filter and fan";
  let exportActionText = "Download print kit";
  let copyTopButtonText = "Copy URL";
  let copyMobileButtonText = "Copy URL";
  let exportMainButtonText = "Download print kit";
  let exportMobileButtonText = "Download print kit";

  // ##############################
  // Reactive Derivations
  // ##############################

  $: settings = serializePurifierDraft(draft);
  $: workbenchView = createWorkbenchViewModel(draft, workbenchState);
  $: previewMode = workbenchView.previewMode;
  $: fabricationMethod = workbenchView.fabricationMethod;
  $: printVolumePresetId = workbenchView.printVolumePresetId;
  $: layout = createLayout(draft);
  $: generatedPrintSheetPlan = resolveGeneratedPrintSheetPlan(layout, fabricationMethod, printVolumePresetId, previewMode, assembledFirstRenderDone);
  // The sheet-plan half only counts for 3D printing: the laser path renders
  // synchronously, so no pill or overlay belongs there even if a print build
  // is still settling in the background.
  $: isPreviewUpdating =
    (fabricationMethod === "print-3mf" && printSheetKitBuild.type === "building") ||
    assembledPreviewBuildPhase === "building";
  $: hasPreviewBuildFailure =
    (fabricationMethod === "print-3mf" && printSheetKitBuild.type === "failed") ||
    assembledPreviewBuildPhase === "failed";
  $: if (isPreviewUpdating && firstPreviewBuild === "not-started") {
    firstPreviewBuild = "in-progress";
  }
  $: if (firstPreviewBuild === "in-progress" && !isPreviewUpdating && !hasPreviewBuildFailure) {
    firstPreviewBuild = "done";
  }
  // The single source for the preview build status: one persistent live region
  // announces it, and the visual overlay/pill below render the same text.
  $: previewStatusText = isPreviewUpdating
    ? firstPreviewBuild === "done"
      ? "Updating…"
      : "Building model…"
    : hasPreviewBuildFailure
      ? "Couldn't update the model"
      : "";
  $: exportDiagnostics = evaluateActiveExportDiagnostics(layout, fabricationMethod, generatedPrintSheetPlan);
  $: exportReadiness = summarizeActiveBuildReadiness(layout, exportDiagnostics, fabricationMethod);
  $: previewSummaryItems = createPreviewSummaryItems(layout, previewMode, fabricationMethod, printVolumePresetId, generatedPrintSheetPlan);
  $: cadr = layout.summary.cadr;
  // A custom filter (no matched stock size) has no characterized pressure drop, so
  // the MERV-13 CADR model does not apply; the Performance view says so instead of
  // showing extrapolated numbers.
  $: filterIsCustom = !filterHasStockCadrData(settings.filterWidth, settings.filterDepth, settings.filterThickness);
  $: partsItems = createPartsListItems(layout, fabricationMethod, settings, printVolumePresetId, generatedPrintSheetPlan);
  $: activePrintSheetPlan = previewMode === "print-sheets" ? createActivePrintSheetPlan(layout, printVolumePresetId, generatedPrintSheetPlan) : null;
  $: activeDesignContext = workbenchView.design;
  $: activeFabricationPreview = workbenchView.fabricationPreview;
  $: activeControlPanels = workbenchView.controlPanels;
  $: isFourFilterTower = isTempestControlsActive && settings.tempestArrangement === "four-side-filter-tower";
  // The bottom (fifth) filter is only offered for a square tower filter, since its
  // footprint is the filter face laid flat.
  $: isSquareTowerFilter = Math.abs(settings.filterWidth - settings.filterDepth) <= 1;

  // CADR "Fan model" control: PC fans (by size) or a 20" box fan when the tower
  // exhausts through Box/Exhaust. The list + the resolved selection drive both the
  // dropdown and the performance estimate.
  $: cadrFanMode = (isFourFilterTower && settings.topExhaust === "box-exhaust" ? "box" : "pc") as CadrFanMode;
  $: cadrFanGroup = (settings.fanDiameter >= 135 ? "140" : "120") as FanGroup;
  $: cadrFanOptions =
    cadrFanMode === "box"
      ? BOX_FAN_MODELS.map((model) => ({ id: model.id, name: model.name }))
      : pcFanModelsForGroup(cadrFanGroup).map((model) => ({ id: model.id, name: model.name }));
  $: cadrFanModelId = resolveFanModelId(settings.fanModel, cadrFanMode, cadrFanGroup, settings.filterWidth);
  // One-side ("1-filter wall mount") has a solid plate opposite its filter, which
  // can carry the extra "Back" fan grid.
  $: isOneSideFilter = isTempestControlsActive && settings.tempestArrangement === "single-horizontal-top-filter";
  // The one-side box becomes a flat "panel" (with the Box depth control) only when
  // none of the four side-wall fans are selected.
  $: noWallFansSelected =
    settings.fansLeft === 0 && settings.fansRight === 0 && settings.fansTop === 0 && settings.fansBottom === 0;
  $: backFansSelected = isOneSideFilter && settings.backPlateFans !== 0;
  // Laser Cut one-side: the closed back panel can carry the same "Back" fan grid.
  $: isLaserOneSide = isNukitControlsActive && settings.filters === 1;
  $: laserBackFansSelected = isLaserOneSide && settings.backPlateFans !== 0;
  // The Tempest model drives the per-wall fan maxima the Advanced "Fan tuning"
  // selects offer (Auto + 0..max), so a user can request fewer than Auto fills.
  $: tempestFanModel =
    isTempestControlsActive ? createTempestModel(createTempestSettingsFromLayout(layout)) : null;
  $: fanMaxByControl =
    tempestFanModel !== null && tempestFanModel.topology === "sandwich"
      ? {
          // UI mapping: Top -> back wall, Bottom -> front wall.
          fansLeft: tempestFanModel.fanLayout.walls.left.maximumCount,
          fansRight: tempestFanModel.fanLayout.walls.right.maximumCount,
          fansTop: tempestFanModel.fanLayout.walls.back.maximumCount,
          fansBottom: tempestFanModel.fanLayout.walls.front.maximumCount,
        }
      : { fansLeft: 0, fansRight: 0, fansTop: 0, fansBottom: 0 };
  // Rows of wall fans: the most the two-filter chamber fits, and how many the model
  // is using (a request saved from a wider chamber is capped, so show what is built). Laser and
  // hand cut read the same two figures off the layout.
  $: fanRowsMax =
    tempestFanModel !== null && tempestFanModel.topology === "sandwich"
      ? tempestFanModel.fanLayout.maximumRows
      : layout.laserFanRowsMax;
  $: fanRowsUsed =
    tempestFanModel !== null && tempestFanModel.topology === "sandwich"
      ? tempestFanModel.fanLayout.rowVerticalCenters.length
      : layout.summary.fans.type === "wall-banks"
        ? layout.summary.fans.fanRows
        : 1;
  $: backFanMax =
    tempestFanModel !== null && tempestFanModel.topology === "sandwich"
      ? tempestFanModel.fanLayout.bottomPlate.maximumCount
      : 0;
  // Most fans the laser one-side Back plate can fit, so the advanced count offers 0..max.
  $: laserBackFanMax = layout.laserBackFanMax;
  const countOptionsUpTo = (max: number): number[] => Array.from({ length: Math.max(0, max) + 1 }, (_, index) => index);
  // The horizontal layouts (1 top / 2 sandwich) take per-wall fans; the tower
  // exhausts through the top instead.
  $: showTempestWallFanControls = isTempestControlsActive && !isFourFilterTower;
  $: selectedFanSizeChoice = fanSizeChoiceForSettings(
    settings.fanDiameter,
    isFourFilterTower ? settings.topExhaust : "fan-grid",
  );
  $: isStaticReferenceControlsActive = activeDesignContext.type === "static-reference";
  $: showCutSheetPreviewMode = activeFabricationPreview.type === "cut-sheet";
  $: showPrintSheetsPreviewMode = activeFabricationPreview.type === "print-sheets";
  $: isDonutControlsActive = activeDesignContext.type === "donut-filter-adapter";
  $: isTempestControlsActive = activeDesignContext.type === "tempest";
  // Box/exhaust applies only to the four-side tower; show it alongside 120/140 mm
  // whenever that layout is selected (no need to open Advanced).
  $: showBoxExhaustOption = isFourFilterTower;
  // Foot length auto: feetLength -1 = Auto; the resolved concrete height comes from
  // the layout (sized from the bottom fan/filter flow, or 100 mm when neither).
  $: feetLengthIsAuto = settings.feetLength < 0;
  $: resolvedFeetLengthMm = layout.towerFeetLengthMm;
  // Fan-chamber width override (Advanced): the gap between the two inside filter
  // flanges where the fans sit. Two-filter builds only: the laser/hand two-filter
  // box, or the 3D-print dual-horizontal sandwich. -1 = Auto (fan-diameter driven).
  $: isTwoFilterSandwich =
    (isNukitControlsActive && settings.filters === 2) ||
    (isTempestControlsActive && settings.tempestArrangement === "dual-horizontal-sandwich");
  $: fanChamberIsAuto = settings.fanChamberDepth <= 0;
  // The auto value shown as the placeholder: hand-cut keeps 8 mm of clearance, the
  // laser box and 3D-print sandwich keep 2 mm.
  $: fanChamberAutoMm =
    isNukitControlsActive && settings.cutStyle === "hand"
      ? settings.fanDiameter + 8
      : settings.fanDiameter + 2;
  // Tower Top/Bottom fan-count selectors (Advanced): available for PC fans; the
  // bottom count follows the same rules as the bottom fan plate (3D print only,
  // not Box/Exhaust, not while the bottom filter is on).
  $: towerTopFanMax = layout.towerTopFanMax;
  $: towerBottomFanMax = layout.towerBottomFanMax;
  $: showTowerTopFanCount = isFourFilterTower && selectedFanSizeChoice !== "box-exhaust";
  $: showTowerBottomFanCount =
    showTowerTopFanCount && fabricationMethod === "print-3mf" && !(settings.bottomFilter && isSquareTowerFilter);
  // The tower can route the cord out the bottom plate (into the feet standoff) when
  // it has bottom fans or is raised on feet; otherwise it's top-only.
  $: showTowerBottomCord =
    isFourFilterTower && fabricationMethod === "print-3mf" && (settings.fansBottom !== 0 || settings.feetLength !== 0);
  // Fan-placement checkboxes: all four walls for the horizontal layouts; only
  // "Top" for the four-side tower (its other faces are filters), where it
  // toggles the top-panel fan grid.
  // The tower shows Top and Bottom fan-plate checkboxes. Bottom fans are 3D-print
  // only, unavailable in Box/Exhaust, and mutually exclusive with the bottom filter
  // (hidden while it is on; the bottom filter is likewise hidden while bottom fans
  // are on).
  $: fanPlacementCheckboxControls = isFourFilterTower
    ? fanPlacementControls.filter(
        (control) =>
          control.name === "fansTop" ||
          (control.name === "fansBottom" &&
            fabricationMethod === "print-3mf" &&
            settings.topExhaust !== "box-exhaust" &&
            !(settings.bottomFilter && isSquareTowerFilter)),
      )
    : fanPlacementControls;
  $: showHexGrillControls = isTempestControlsActive && selectedFanSizeChoice !== "box-exhaust";
  // Box/exhaust uses its own ring screws, so the PC-fan screw-hole input is hidden.
  $: visibleGeometryControls =
    selectedFanSizeChoice === "box-exhaust"
      ? generatedGeometryControls.filter((control) => control.name !== "screwHoleDiameter")
      : generatedGeometryControls;
  // The tempest Advanced section hides "Material thickness" for now (and the
  // outside-flange field is omitted entirely), leaving just the fan screw holes.
  $: tempestAdvancedGeometryControls = visibleGeometryControls.filter(
    (control) => control.name !== "materialThickness",
  );
  $: isNukitControlsActive = activeDesignContext.type === "nukit";
  // Laser Cut drops "Fan screw size" from the main material section (moved to
  // Advanced); other designs keep their full geometry control list.
  $: geometryMaterialControls = isNukitControlsActive ? laserMaterialControls : visibleGeometryControls;
  $: showPrintSetupControls = fabricationMethod === "print-3mf" && activeControlPanels.setup.type === "available";
  $: showAdvancedControls = activeControlPanels.advanced.type === "available";
  $: layoutSectionTitleText = activeDesignContext.layoutSectionTitle;
  $: partsSectionTitleText = activeDesignContext.partsSectionTitle;
  $: exportActionText = workbenchView.exportActionLabel;
  $: copyTopButtonText = transientButtonLabels["copy-top"] ?? "Copy URL";
  $: copyMobileButtonText = transientButtonLabels["copy-mobile"] ?? "Copy URL";
  $: exportMainButtonText = transientButtonLabels["export-main"] ?? exportActionText;
  $: exportMobileButtonText = transientButtonLabels["export-mobile"] ?? exportActionText;

  // ##############################
  // Lifecycle
  // ##############################

  onDestroy(() => {
    for (const timer of transientLabelTimers.values()) {
      window.clearTimeout(timer);
    }
  });

  // ##############################
  // Manual State Sync
  // ##############################

  function syncDerivedWorkbenchState(): void {
    settings = serializePurifierDraft(draft);
    workbenchView = createWorkbenchViewModel(draft, workbenchState);
    previewMode = workbenchView.previewMode;
    fabricationMethod = workbenchView.fabricationMethod;
    printVolumePresetId = workbenchView.printVolumePresetId;
    activeDesignContext = workbenchView.design;
    activeFabricationPreview = workbenchView.fabricationPreview;
    activeControlPanels = workbenchView.controlPanels;
  }

  // #######################################
  // State Transitions
  // #######################################

  function commitSettings(nextSettings: RawPurifierSettings): void {
    // Editing any field of a selected preset drops the Design back to "Custom";
    // selecting a design re-applies its overrides, so it still matches and stays.
    const normalizedDraft = normalizePurifierDraft(reconcileTempestDesign(nextSettings));
    draft = normalizedDraft;
    settings = serializePurifierDraft(normalizedDraft);
    printDesignSettingsMemory = rememberPrintDesignSettings(printDesignSettingsMemory, normalizedDraft);
    workbenchState = normalizeWorkbenchStateForSettings(workbenchState, normalizedDraft);
    syncDerivedWorkbenchState();
    syncUrl();
  }

  function setWorkbenchState(nextState: WorkbenchState): void {
    workbenchState = normalizeWorkbenchStateForSettings(nextState, draft);
    syncDerivedWorkbenchState();
    syncUrl();
  }

  function applyFabricationMethod(nextMethod: FabricationMethod): void {
    const nextState = withFabricationMethod(workbenchState, nextMethod);
    let nextDraft = draft;
    let nextMemory = printDesignSettingsMemory;
    if (isCutSheetExportFormat(nextMethod) && printDesignIdForPurifierDraft(draft) !== "nukit-open-air") {
      const switched = switchPrintDesignSettings(printDesignSettingsMemory, draft, "nukit-open-air");
      nextDraft = normalizePurifierDraft(switched.settings);
      nextMemory = switched.memory;
    } else if (
      nextMethod === "print-3mf" &&
      !isPublicThreeDimensionalPrintDesignId(printDesignIdForPurifierDraft(draft))
    ) {
      const switched = switchPrintDesignSettings(printDesignSettingsMemory, draft, defaultThreeDimensionalPrintDesignId);
      nextDraft = normalizePurifierDraft(switched.settings);
      nextMemory = switched.memory;
    }
    let nextSettings = serializePurifierDraft(nextDraft);
    // The cut-sheet mode picks the construction style: Hand cut = foamcore (plain
    // taped edges), Laser cut = finger-jointed. 3D print leaves it untouched.
    // Entering Hand cut defaults the material to 5 mm foamcore and drops the filter
    // fit clearance to 0 (the filter is taped in place, so it wants a snug cavity).
    if (isCutSheetExportFormat(nextMethod)) {
      nextSettings = { ...nextSettings, cutStyle: nextMethod === "hand-svg" ? "hand" : "laser" };
      if (nextMethod === "hand-svg") {
        nextSettings = { ...nextSettings, materialThickness: 5, filterFitClearance: 0 };
      }
      nextDraft = normalizePurifierDraft(nextSettings);
    }
    draft = nextDraft;
    settings = nextSettings;
    printDesignSettingsMemory = nextMemory;
    workbenchState = normalizeWorkbenchStateForSettings(nextState, nextDraft);
    syncDerivedWorkbenchState();
    syncUrl();
  }

  // ##############################
  // Form Control Updates
  // ##############################

  function updateFanSizeChoice(choice: FanSizeChoice): void {
    if (choice === "box-exhaust") {
      commitSettings({ ...settings, topExhaust: "box-exhaust" });
      return;
    }
    commitSettings({
      ...settings,
      fanDiameter: choice,
      topExhaust: "fan-grid",
    });
  }

  function updateFanColor(color: FanColor): void {
    commitSettings({
      ...settings,
      fanColor: color,
    });
  }

  function updateTempestArrangement(arrangement: TempestArrangementPreset): void {
    // Switch layout (and reset the per-wall fan banks for the new arrangement)
    // but keep the chosen filter size — applyTempestArrangement leaves the
    // measured dimensions alone, unlike applyTempestArrangementDefaults.
    commitSettings(applyTempestArrangement(settings, arrangement));
  }

  function updateTempestDesign(event: Event): void {
    commitSettings(applyTempestDesign(settings, (event.target as HTMLSelectElement).value as TempestDesign));
  }

  function updateNukitDesign(event: Event): void {
    commitSettings(applyNukitLaserDesign(settings, (event.target as HTMLSelectElement).value as NukitLaserDesign));
  }

  // "Filter slot placement" picks which wall the filter insertion slots open on
  // (the layout/count stays with the "Filter layout" buttons). It's a single
  // wall, so the checkboxes act as a single-select. The preview renders the back
  // wall at the visual top and the front wall at the bottom, so Top -> back and
  // Bottom -> front. The four-side tower always loads from the top plate, so only
  // Top/Bottom are offered there.
  type WallKey = "left" | "right" | "top" | "bottom";
  const wallPlacementControls: readonly { readonly key: WallKey; readonly label: string }[] = [
    { key: "left", label: "Left" },
    { key: "right", label: "Right" },
    { key: "top", label: "Top" },
    { key: "bottom", label: "Bottom" },
  ];
  const filterSlotWallByKey: Record<WallKey, FilterSlotWall> = {
    left: "left",
    right: "right",
    top: "back",
    bottom: "front",
  };

  // Tooltip text for the Advanced controls.
  const advancedControlInfo: Record<string, string> = {
    fansLeft: "Fans on the left wall. Auto fits as many as the wall allows.",
    fansRight: "Fans on the right wall. Auto fits as many as the wall allows.",
    fansTop: "Fans on the top wall. Auto fits as many as the wall allows.",
    fansBottom: "Fans on the bottom wall. Auto fits as many as the wall allows.",
    screwHoleDiameter: "Diameter of each PC-fan mounting screw hole.",
    hexSize: "Honeycomb cell size, measured flat to flat.",
    hexSpacing: "Rib (wall) thickness between honeycomb cells.",
    cordHoleSide: "Where along the wall the cord hole sits.",
    cordHoleCornerOffset: "Distance from the corner to the cord hole.",
    // Laser Cut material, fit, frame, and joint tuning.
    materialThickness: "Thickness of your sheet stock. It drives the finger-joint sizing and every slot width, so set it to your actual material.",
    kerfFit: "Kerf (burn) compensation: how much width the laser removes. Increase if joints come out loose, decrease if they're too tight.",
    filterFitClearance: "Extra gap left around the filter so it slides in without forcing. Larger = looser fit.",
    rim: "Width of the filter-frame border around the air opening.",
    fingerWidthMultiplier: "Finger width, as a multiple of material thickness. Larger = fewer, wider fingers.",
    fingerSpaceMultiplier: "Gap between fingers, as a multiple of material thickness.",
    fingerHoleWidthMultiplier: "Width of the slots that the mating fingers pass through, as a multiple of thickness.",
    fingerHoleOffsetMultiplier: "How far the finger-hole rows sit in from the panel edge, as a multiple of thickness.",
    fingerPlayMultiplier: "Extra play added to finger slots for an easier fit, as a multiple of thickness. 0 = tight press fit. Always kept below Finger space, so there is material left between slots.",
    dovetailSizeMultiplier: "Dovetail tooth size, as a multiple of material thickness.",
    dovetailDepthMultiplier: "How far the dovetails interlock, as a multiple of thickness.",
    dovetailTaper: "Dovetail flare angle in degrees. Steeper locks harder but is tighter to assemble. Small or shallow dovetails can't hold a steep angle, so it is lowered to one that can be cut.",
  };

  $: filterSlotPlacementControls = isFourFilterTower
    ? wallPlacementControls.filter((control) => control.key === "top" || control.key === "bottom")
    : wallPlacementControls;
  // Resolve the selection from the options actually offered, so the tower (which
  // only offers Top/Bottom) falls back to Top when the stored wall isn't shown.
  $: selectedFilterSlotKey = (filterSlotPlacementControls.find(
    (control) => filterSlotWallByKey[control.key] === settings.filterSlotWall,
  )?.key ?? "top") as WallKey;

  function updateFilterSlot(event: Event): void {
    const key = (event.target as HTMLSelectElement).value as WallKey;
    commitSettings({ ...settings, filterSlotWall: filterSlotWallByKey[key] });
  }

  // The selector reflects the current dimensions: it matches a preset in either
  // orientation (so swapping width/length keeps the preset selected), and falls
  // back to "Custom" once a measurement is edited away from a preset.
  $: selectedFilterSize =
    matchedFilterSizePreset(settings.filterWidth, settings.filterDepth, settings.filterThickness)?.id ?? "custom";

  // The grade control only appears for a size sold in several media grades at one
  // footprint; every other size leaves this empty and hides it. Matched on the wider
  // CADR tolerance, not the selector's exact match, so the control is offered wherever
  // the grade actually reaches the estimate. A panel measured a few millimeters off
  // still earns a calibrated estimate, and must stay able to say which grade it is.
  $: matchedFilterPreset = matchedStockCadrPreset(
    settings.filterWidth,
    settings.filterDepth,
    settings.filterThickness,
  );
  $: filterGradeOptions = matchedFilterPreset?.grades ?? [];
  $: selectedFilterGrade = resolveFilterMediaGrade(matchedFilterPreset, settings.filterGrade)?.id ?? "";

  function updateFilterSizePreset(event: Event): void {
    const id = (event.target as HTMLSelectElement).value;
    const preset = filterSizePresets.find((entry) => entry.id === id);
    if (preset === undefined) {
      return; // "Custom" keeps the current measurements.
    }
    commitSettings({
      ...settings,
      filterWidth: preset.width,
      filterDepth: preset.depth,
      filterThickness: preset.thickness,
      // Clear the grade so the new size starts on its own default rather than
      // carrying over an id that belonged to the previous filter.
      filterGrade: "",
      // The width drives the box/exhaust auto sizes, so refresh them too.
      ...boxExhaustDiametersForWidth(preset.width),
    });
  }

  function updateFilterGrade(event: Event): void {
    commitSettings({ ...settings, filterGrade: (event.target as HTMLSelectElement).value });
  }

  // Swap filter width and length to flip the box between wide and tall. The
  // preset stays selected because selectedFilterSize matches either orientation.
  function swapFilterDimensions(): void {
    const width = Math.round(settings.filterDepth);
    const depth = Math.round(settings.filterWidth);
    commitSettings({
      ...settings,
      filterWidth: width,
      filterDepth: depth,
      ...boxExhaustDiametersForWidth(width),
    });
  }

  const filterDimensionNames = new Set<string>(filterDimensionControls.map((control) => control.name));

  function updateMeasuredDimension(
    name: FilterDimensionName | DonutFilterDimensionName,
    event: Event,
  ): void {
    const entered = readNumberInput(event, Number.NaN);
    if (Number.isNaN(entered)) {
      return;
    }
    // All measurements are millimetres (no unit toggle). The rectangular filter
    // dimensions are whole millimetres; the round-shaped donut filter keeps its
    // decimals.
    const value = filterDimensionNames.has(name) ? Math.round(entered) : entered;
    // The box/exhaust sizes auto-populate from the filter width and only change
    // when the width does, so re-derive them here (fan hole 70%, ring 1 80%,
    // ring 2 90%) and the fields show concrete, width-driven numbers.
    const boxExhaustDefaults =
      name === "filterWidth" ? boxExhaustDiametersForWidth(value) : {};
    commitSettings({
      ...settings,
      [name]: value,
      ...boxExhaustDefaults,
    });
  }

  function updateDonutNumberSetting(
    name: DonutNumberSettingName,
    event: Event,
  ): void {
    commitSettings({
      ...settings,
      [name]: readNumberInput(event, settings[name]),
    });
  }

  function updateNumberSetting(name: NumericSettingName, event: Event): void {
    const nextSettings: RawPurifierSettings = {
      ...settings,
      [name]: readNumberInput(event, settings[name]),
    };
    commitSettings(nextSettings);
  }

  // The custom-fan free-air Q₀ field is shown and entered in CFM (the common US fan
  // spec unit), but customFanAirflow is stored in m³/h to match the CADR model and
  // keep existing shared URLs valid, so convert on the way in and out.
  function updateAirflowCfm(event: Event): void {
    const cfm = readNumberInput(event, settings.customFanAirflow * CFM_PER_M3H);
    commitSettings({ ...settings, customFanAirflow: cfm * M3H_PER_CFM });
  }

  function updateCordHoleWall(event: Event): void {
    commitSettings({ ...settings, cordHoleWall: (event.target as HTMLSelectElement).value as CordHoleWall });
  }

  // The upright preview pose stands the box so the back wall reads at the TOP and
  // the front wall at the BOTTOM (matching the Top/Bottom fan-placement labels), so
  // label the cord-wall options to match what the user sees.
  function cordWallLabel(wall: CordHoleWall): string {
    if (wall === "back") {
      return "Top";
    }
    if (wall === "front") {
      return "Bottom";
    }
    return titleCase(wall);
  }

  function updateCordHoleSide(event: Event): void {
    commitSettings({ ...settings, cordHoleSide: (event.target as HTMLSelectElement).value as CordHoleSide });
  }

  function titleCase(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  function updateBooleanSetting(name: BooleanSettingName, event: Event): void {
    const nextSettings: RawPurifierSettings = {
      ...settings,
      [name]: readCheckboxInput(event),
    };
    commitSettings(nextSettings);
  }

  function updateFanModel(event: Event): void {
    commitSettings({ ...settings, fanModel: (event.target as HTMLSelectElement).value });
  }

  function updateCurrencySymbol(event: Event): void {
    commitSettings({ ...settings, currencySymbol: (event.target as HTMLSelectElement).value });
  }

  // Currency symbols offered for the operating-cost estimate (symbol only; no
  // conversion — the price is entered in whatever currency the symbol denotes).
  const currencySymbolOptions = ["$", "€", "£", "¥", "₹", "₩", "R$", "A$", "C$", "kr", "Fr"];

  // ##############################
  // Performance view helpers
  // ##############################

  // A filter rated by several published figures shows what its headline is the mean of,
  // since the badge names only one of them (ePM1 55% beside a 68% headline).
  function efficiencyDetailLine(estimate: CadrEstimate): string {
    const bands = estimate.efficiencyBreakdown;
    if (estimate.filterClass === undefined || estimate.filterClass === "MERV-13" || bands.length < 2) {
      return "single-pass capture";
    }
    return `single-pass, average of ${bands.map((band) => Math.round(band.value * 100)).join(" / ")}%`;
  }

  function achVerdictText(ach: number): string {
    if (ach >= 5) return "excellent (≥5 ACH)";
    if (ach >= 3) return "good (3 to 5 ACH)";
    if (ach >= 1) return "marginal (1 to 3 ACH)";
    return "very low (<1 ACH)";
  }

  // Room volume backed out of CADR ÷ ACH, shown in the room's chosen units.
  function roomVolumeText(estimate: CadrEstimate): string {
    if (estimate.ach === null || estimate.ach <= 0 || estimate.cadrM3h <= 0) {
      return "";
    }
    const volumeM3 = estimate.cadrM3h / estimate.ach;
    if (estimate.roomLabel.endsWith("ft")) {
      return `${Math.round(volumeM3 / 0.0283168).toLocaleString()} ft³`;
    }
    return `${volumeM3.toFixed(1)} m³`;
  }

  // Current/power line: PC fans run on 12 V (current headline), the box fan on
  // 120 V mains (wattage headline), matching the calculator.
  function powerHeadline(estimate: CadrEstimate): string {
    if (estimate.currentA === null || estimate.powerW === null) return "—";
    return estimate.voltage === 12 ? `${estimate.currentA.toFixed(2)} A` : `${Math.round(estimate.powerW)} W`;
  }
  function powerDetailLine(estimate: CadrEstimate): string {
    if (estimate.currentA === null || estimate.powerW === null) return "";
    return estimate.voltage === 12
      ? `≈ ${estimate.powerW.toFixed(1)} W max at 12 V`
      : `≈ ${estimate.currentA.toFixed(2)} A at 120 V`;
  }

  // Cost to run the build continuously (24/7) at its max-power draw, in the chosen
  // currency. 30.44 days/month, 365.25 days/year (matching common usage calculators).
  function operatingCost(estimate: CadrEstimate, span: "month" | "year"): string {
    if (estimate.powerW === null || estimate.powerW <= 0) return "—";
    const kwh = (estimate.powerW / 1000) * 24 * (span === "month" ? 30.44 : 365.25);
    return `${settings.currencySymbol}${(kwh * settings.electricityPrice).toFixed(2)}`;
  }

  // Approximate reduction in long-range airborne infection risk from adding the
  // purifier. The unit delivers its CADR as equivalent clean air; in a well-mixed
  // room the steady-state airborne dose is inversely proportional to the total
  // clean-air rate, so risk drops by CADR / (baseline ventilation + CADR). Working
  // in ACH (purifier ACH ÷ (baselineAch + purifier ACH)) cancels the room volume.
  // Relative estimate only; ignores close-range exposure.
  function infectionRiskReductionPct(estimate: CadrEstimate): number | null {
    if (estimate.ach === null) return null;
    const total = settings.baselineAch + estimate.ach;
    return total > 0 ? (estimate.ach / total) * 100 : null;
  }

  // Room unit toggle: convert the stored width/length/height between feet and
  // metres so the same physical room is preserved when the unit changes.
  function updateRoomUnit(event: Event): void {
    const nextUnit = (event.target as HTMLSelectElement).value === "m" ? "m" : "ft";
    if (nextUnit === settings.roomUnit) {
      return;
    }
    const M_PER_FT = 0.3048;
    const convert = (value: number): number => {
      if (!(value > 0)) {
        return value;
      }
      const metres = settings.roomUnit === "ft" ? value * M_PER_FT : value;
      return Math.round((nextUnit === "ft" ? metres / M_PER_FT : metres) * 100) / 100;
    };
    commitSettings({
      ...settings,
      roomUnit: nextUnit,
      roomWidth: convert(settings.roomWidth),
      roomLength: convert(settings.roomLength),
      roomHeight: convert(settings.roomHeight),
    });
  }

  // Feet only matter for the bottom filter, so toggling it sets a sensible foot
  // length: 100 mm when turned on, 0 when turned off (the user can then tune it).
  // The bottom filter only builds on a SQUARE filter face, so only auto-raise the
  // feet when it will actually be built; on a non-square face the toggle has no
  // geometric effect and must not silently add feet the user then has to remove.
  function updateBottomFilter(event: Event): void {
    const enabled = readCheckboxInput(event);
    // Feet stay on Auto (feetLength -1): with the bottom filter on, Auto sizes the
    // legs from the flow so air can reach the underside; off, Auto is 100 mm.
    commitSettings({ ...settings, bottomFilter: enabled });
  }

  // Auto foot length: -1 means the length is resolved from the bottom fan/filter
  // flow (shown as the resolved value). Unchecking Auto freezes it to that value
  // as a manual number the user can then edit.
  function updateFeetAuto(event: Event): void {
    const auto = readCheckboxInput(event);
    commitSettings({ ...settings, feetLength: auto ? -1 : Math.max(0, layout.towerFeetLengthMm) });
  }

  // Two-filter fan-chamber gap override. A blank field (or a non-positive value)
  // means Auto (-1, fan-diameter driven); a positive number is the manual width.
  function updateFanChamberDepth(event: Event): void {
    const value = readNumberInput(event, -1);
    commitSettings({ ...settings, fanChamberDepth: value > 0 ? value : -1 });
  }

  function updateFanRows(event: Event): void {
    commitSettings({ ...settings, fanRows: Number((event.target as HTMLSelectElement).value) });
  }

  function updatePreviewMaterialColor(color: PreviewMaterialColorId): void {
    commitSettings({
      ...settings,
      previewMaterialColor: color,
    });
  }

  function updateFilterCount(count: 1 | 2): void {
    commitSettings({
      ...settings,
      filters: count,
    });
  }

  function updateFanCountSetting(
    name: FanCountSettingName,
    event: Event,
  ): void {
    commitSettings({
      ...settings,
      [name]: readFanCountControlValue(event),
    });
  }

  // The "Fan placement" checkboxes outside Advanced toggle automatic placement
  // for a wall: checked = Auto, unchecked = none. The per-wall selects in
  // Advanced write the same setting and so override this.
  function updateFanAuto(name: FanCountSettingName, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    commitSettings({ ...settings, [name]: checked ? automaticFanCount : 0 });
    // Feet default to Auto (feetLength -1), which sizes itself from the resolved
    // bottom-fan/filter flow, so toggling the bottom fan needs no feet handling here.
  }

  // The "Back" placement checkbox toggles the bottom-plate fan grid: checked =
  // automatic (fill), unchecked = none. The Advanced "Back" select writes an
  // exact count to the same backPlateFans setting.
  function updateBackFanAuto(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    commitSettings({ ...settings, backPlateFans: checked ? automaticFanCount : 0 });
  }

  function updateBackFanCount(event: Event): void {
    commitSettings({ ...settings, backPlateFans: readFanCountControlValue(event) });
  }

  function toggleAutoRotate(): void {
    commitSettings({
      ...settings,
      autoRotate: !settings.autoRotate,
    });
  }

  // ##############################
  // Info Tips
  // ##############################

  // Tooltips open on hover/keyboard focus via CSS alone; this click-toggled
  // state exists for touch, where iOS Safari taps neither hover nor focus the
  // button. At most one tip is open; the id is the tooltip element's id.
  let openInfoTipId: string | null = null;

  function toggleInfoTip(tipId: string): void {
    openInfoTipId = openInfoTipId === tipId ? null : tipId;
  }

  function closeInfoTip(tipId: string): void {
    if (openInfoTipId === tipId) {
      openInfoTipId = null;
    }
  }

  function handleInfoTipKeydown(tipId: string, event: KeyboardEvent): void {
    if (event.key === "Escape") {
      closeInfoTip(tipId);
    }
  }

  // The "More" link in each tooltip points at the matching section of the help
  // page. Section anchors mirror the tooltip id with the "info-"/"laser-" prefixes
  // stripped (so info-laser-boxDepth -> #boxDepth).
  function helpAnchor(tipId: string): string {
    return tipId.replace(/^info-/, "").replace(/^laser-/, "");
  }

  // Tooltip ids that show a "More" link to their help.html#<anchor> section. Only
  // ids listed here render the link; everything else shows text only. Managed via
  // TOOLTIPS.txt (the per-tooltip "more:" flag). Every id here must have a matching
  // anchor in help.html.
  const tipsWithHelpLink = new Set<string>([
    "info-backPlateFansCount",
    "info-bottomFilter",
    "info-boxFanHoleSize",
    "info-fanSize",
    "info-filterLayout",
    "info-filterSize",
    "info-labels",
    "info-laser-boxDepth",
    "info-laser-cordHoleCornerOffset",
    "info-laser-cordHoleDiameter",
    "info-printVolume",
    "info-referenceScale",
  ]);

  // Tooltip bubbles are position: fixed so they escape the controls-pane scroll
  // container (overflow: auto), which would otherwise crop them at the column edge.
  // Fixed elements need explicit coordinates, so when a tip is shown (hover, focus,
  // or tap) we anchor it above its "i" button and clamp it inside the viewport.
  // One delegated listener handles every tip in the pane.
  function infoTipPositioning(root: HTMLElement) {
    // Mouse: the bubble sits in a gap above the "i" button, so we keep it open
    // while the pointer is over the button OR the bubble, plus a short grace
    // delay to bridge the gap as the pointer travels between them — otherwise it
    // closes before the "More" link can be clicked.
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    function bubbleId(tip: HTMLElement): string | null {
      return tip.querySelector('[role="tooltip"]')?.id ?? null;
    }

    function place(tip: HTMLElement): void {
      const button = tip.querySelector("button");
      const bubble = tip.querySelector<HTMLElement>('[role="tooltip"]');
      if (button === null || bubble === null) {
        return;
      }
      const rect = button.getBoundingClientRect();
      const margin = 8;
      const width = bubble.offsetWidth;
      const height = bubble.offsetHeight;
      let left = Math.min(rect.left - 8, window.innerWidth - width - margin);
      left = Math.max(margin, left);
      let top = rect.top - height - 6;
      if (top < margin) {
        // No room above: drop the bubble below the button instead.
        top = rect.bottom + 6;
      }
      bubble.style.left = `${Math.round(left)}px`;
      bubble.style.top = `${Math.round(top)}px`;
    }

    function cancelClose(): void {
      if (closeTimer !== undefined) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
      }
    }

    function reposition(): void {
      const tip = root.querySelector<HTMLElement>(
        ".info-tip.is-open, .info-tip:focus-within, .info-tip:hover",
      );
      if (tip !== null) {
        place(tip);
      }
    }

    function repositionNextFrame(): void {
      requestAnimationFrame(reposition);
    }

    function onPointerOver(event: PointerEvent): void {
      if (event.pointerType !== "mouse") {
        return;
      }
      const tip = (event.target as Element | null)?.closest?.(".info-tip");
      if (!(tip instanceof HTMLElement)) {
        return;
      }
      const id = bubbleId(tip);
      if (id === null) {
        return;
      }
      cancelClose();
      if (openInfoTipId === id) {
        // Already open and positioned — just keep it alive.
        return;
      }
      openInfoTipId = id;
      place(tip);
    }

    function onPointerOut(event: PointerEvent): void {
      if (event.pointerType !== "mouse") {
        return;
      }
      const tip = (event.target as Element | null)?.closest?.(".info-tip");
      if (!(tip instanceof HTMLElement)) {
        return;
      }
      const related = event.relatedTarget;
      if (related instanceof Node && tip.contains(related)) {
        // Still moving between the button and its own bubble — keep it open.
        return;
      }
      const id = bubbleId(tip);
      if (id === null) {
        return;
      }
      cancelClose();
      closeTimer = setTimeout(() => {
        if (openInfoTipId === id) {
          openInfoTipId = null;
        }
      }, 220);
    }

    function onFocusIn(event: FocusEvent): void {
      const tip = (event.target as Element | null)?.closest?.(".info-tip");
      if (tip instanceof HTMLElement) {
        place(tip);
      }
    }

    root.addEventListener("pointerover", onPointerOver);
    root.addEventListener("pointerout", onPointerOut);
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("click", repositionNextFrame);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);

    return {
      destroy(): void {
        cancelClose();
        root.removeEventListener("pointerover", onPointerOver);
        root.removeEventListener("pointerout", onPointerOut);
        root.removeEventListener("focusin", onFocusIn);
        root.removeEventListener("click", repositionNextFrame);
        window.removeEventListener("scroll", reposition, true);
        window.removeEventListener("resize", reposition);
      },
    };
  }

  // ##############################
  // Workbench Navigation
  // ##############################

  function setPreviewMode(nextMode: PreviewMode): void {
    performanceView = false;
    setWorkbenchState(withPreviewMode(workbenchState, nextMode));
  }

  function setPrintVolume(event: Event): void {
    setWorkbenchState(withPrintVolumePreset(workbenchState, findPrintVolumePreset(requireSelect(event, "setPrintVolume").value).id));
  }

  // #######################################
  // View Availability
  // #######################################

  // #######################################
  // Export and Dialog Actions
  // #######################################

  function exportDrawing(buttonKey: TransientButtonKey): void {
    // Only blocking diagnostics refuse the export; advisories stay visible in
    // the checks list but leave the download available.
    if (exportBlockingDiagnostics(exportDiagnostics).length > 0) {
      flashDownloadButtons("Review checks");
      return;
    }

    if (fabricationMethod === "print-3mf") {
      showTransientButtonLabel(buttonKey, exportPrintKit(layout, generatedPrintSheetPlan, printSheetKitBuild), 1400);
      return;
    }

    if (laserDownloadFormat === "dxf") {
      exportLaserDrawing(createLaserDxf(layout), `${DOWNLOAD_BASE_NAME}.dxf`, "application/dxf");
      showTransientButtonLabel(buttonKey, "Exported DXF", 1400);
      return;
    }
    exportLaserDrawing(createLaserSvg(layout), `${DOWNLOAD_BASE_NAME}.svg`, "image/svg+xml;charset=utf-8");
    showTransientButtonLabel(buttonKey, "Exported SVG", 1400);
  }

  function exportLaserDrawing(content: string, filename: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportPrintKit(
    currentLayout: LayoutResult,
    currentGeneratedPlan: PrintableSheetPlan | null,
    currentKitBuild: PrintKitBuildState,
  ): string {
    if (isStaticReferencePrintDesignId(currentLayout.configuration.printDesign.id)) {
      window.open(staticReferenceFilesUrl(currentLayout), "_blank", "noopener,noreferrer");
      return "Opened source files";
    }
    // Only a fresh plan may be exported. While a rebuild is in flight the
    // cached plan still reflects the previous settings, so ask the user to
    // retry shortly; after a failure there is no plan for these settings at
    // all.
    if (currentKitBuild.type === "building") {
      return "Still updating…";
    }
    if (currentKitBuild.type === "failed") {
      return "Build failed";
    }
    if (currentGeneratedPlan === null) {
      // The plan resolves lazily, so nothing may be building yet (e.g.
      // exporting straight from the assembled view): start the build now and
      // ask the user to retry shortly.
      void ensurePlanForCurrentSettings();
      return "Still updating…";
    }
    const printExport =
      printDownloadFormat === "stl"
        ? createPrintDesignStlZipFromKit(currentLayout, currentGeneratedPlan.kit)
        : createPrintDesignThreeMfZipFromKit(currentLayout, currentGeneratedPlan.kit);
    const blob = new Blob([toArrayBuffer(printExport.bytes)], { type: printExport.mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = printExport.filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return printDownloadFormat === "stl" ? "Downloaded STL kit" : "Downloaded kit";
  }

  function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    return buffer;
  }

  async function copyUrl(buttonKey: TransientButtonKey): Promise<void> {
    const url = new URL(window.location.href);
    // Prefer the compact `d` token; fall back to the full query string if encoding
    // ever fails, so copy always produces a working link.
    try {
      url.search = `d=${encodeShareToken(encodeShareState())}`;
    } catch {
      url.search = encodeShareState();
    }
    try {
      await navigator.clipboard.writeText(url.toString());
      showTransientButtonLabel(buttonKey, "Copied", 1200);
    } catch (error) {
      console.warn("copyUrl: Clipboard write failed", error);
      showTransientButtonLabel(buttonKey, "Copy failed", 1600);
    }
  }

  function flashDownloadButtons(label: string): void {
    showTransientButtonLabel("export-main", label, 1400);
    showTransientButtonLabel("export-mobile", label, 1400);
  }

  function showTransientButtonLabel(key: TransientButtonKey, label: string, durationMs: number): void {
    const previousTimer = transientLabelTimers.get(key);
    if (previousTimer !== undefined) {
      window.clearTimeout(previousTimer);
    }
    transientButtonLabels = {
      ...transientButtonLabels,
      [key]: label,
    };
    const nextTimer = window.setTimeout(() => {
      const { [key]: _removed, ...rest } = transientButtonLabels;
      transientButtonLabels = rest;
      transientLabelTimers.delete(key);
    }, durationMs);
    transientLabelTimers.set(key, nextTimer);
  }

  // #######################################
  // URL and Preview Plans
  // #######################################

  // ##############################
  // Share URL
  // ##############################

  function syncUrl(): void {
    const url = new URL(window.location.href);
    url.search = encodeShareState();
    window.history.replaceState(null, "", url);
  }

  function encodeShareState(): string {
    const params = new URLSearchParams(encodeSettings(draft));
    for (const [key, value] of encodeWorkbenchState(workbenchState)) {
      params.set(key, value);
    }
    return params.toString();
  }

  // ##############################
  // Print Sheet Plans
  // ##############################

  // The assembled preview reports "idle" only once a model is actually on
  // screen (cache hit or finished build), "building" while it waits, "failed"
  // on error. The first "idle" therefore marks the first assembled render as
  // done — the gate that lets the split plan background-build without racing
  // the initial unsplit build for the worker.
  function handleAssembledBuildPhaseChange(phase: AssembledBuildPhase): void {
    assembledPreviewBuildPhase = phase;
    if (phase === "idle") {
      assembledFirstRenderDone = true;
    }
  }

  // Resolves the plan synchronously from the cache when possible. On a cache
  // miss a worker build starts once a view shows the plan (print-sheets mode)
  // or the assembled view has rendered its own model (so the split build never
  // races the initial unsplit build), and the previous plan stays on screen
  // until the new one lands (the "Updating…" indicator covers the gap). The
  // summaries render their pending placeholders until the background build
  // populates them.
  function resolveGeneratedPrintSheetPlan(
    currentLayout: LayoutResult,
    currentFabricationMethod: FabricationMethod,
    currentPrintVolumePresetId: PrintVolumePresetId,
    currentPreviewMode: PreviewMode,
    firstAssembledRenderDone: boolean,
  ): PrintableSheetPlan | null {
    if (currentFabricationMethod !== "print-3mf" || isStaticReferencePrintDesignId(currentLayout.configuration.printDesign.id)) {
      return null;
    }
    const cacheKey = printKitCacheKey(currentLayout.rawSettings, currentPrintVolumePresetId);
    const cachedPlan = generatedPrintSheetPlanCache.get(cacheKey);
    if (cachedPlan !== undefined) {
      // A recorded failure always belongs to some other key (failures never
      // reach the cache), and it is moot once the current key serves from
      // cache — clear it so the export path sees a fresh plan.
      if (printSheetKitBuild.type === "failed") {
        printSheetKitBuild = { type: "idle" };
      }
      return cachedPlan;
    }
    // The print-sheets view shows the plan and so always drives its build; the
    // assembled view drives it too, but only after its own model is on screen,
    // so the split build never competes with the initial unsplit build. Either
    // way the request is deduped per key by ensurePlanForCurrentSettings.
    if (currentPreviewMode !== "print-sheets" && !firstAssembledRenderDone) {
      return null;
    }
    void ensurePlanForCurrentSettings();
    return generatedPrintSheetPlan;
  }

  // The one path that turns the current settings into a plan: serve a warm
  // cache hit, otherwise build through the channel exactly once per key and
  // reuse that in-flight build for any concurrent caller (background resolve
  // and a Download click share it). Warms the cache and, when the key still
  // answers the current settings, puts the plan on screen.
  function ensurePlanForCurrentSettings(): Promise<PlanRequestOutcome> {
    const currentLayout = layout;
    const currentPrintVolumePresetId = printVolumePresetId;
    const cacheKey = printKitCacheKey(currentLayout.rawSettings, currentPrintVolumePresetId);
    const cachedPlan = generatedPrintSheetPlanCache.get(cacheKey);
    if (cachedPlan !== undefined) {
      if (printSheetKitBuild.type === "failed") {
        printSheetKitBuild = { type: "idle" };
      }
      return Promise.resolve({ type: "ready", plan: cachedPlan });
    }
    const inFlight = inFlightPlanByCacheKey.get(cacheKey);
    if (inFlight !== undefined) {
      return inFlight;
    }
    // A recorded failure for this key blocks rebuilds until the user retries
    // (retryFailedPreviewBuild) or the settings change; honor that here too.
    if (printSheetKitBuild.type === "failed" && printSheetKitBuild.key === cacheKey) {
      return Promise.resolve({ type: "failed" });
    }
    printSheetKitBuild = { type: "building", key: cacheKey };
    const build = printSheetKitChannel.request(currentLayout.rawSettings, currentPrintVolumePresetId).then((outcome): PlanRequestOutcome => {
      inFlightPlanByCacheKey.delete(cacheKey);
      // A superseded request was replaced by a newer one that now owns the
      // build state, so it changes nothing here.
      if (outcome.type === "superseded") {
        return { type: "superseded" };
      }
      if (outcome.type === "failed") {
        console.error(`ensurePlanForCurrentSettings: print kit build failed: ${outcome.message}`);
        printSheetKitBuild = { type: "failed", key: cacheKey, message: outcome.message };
        return { type: "failed" };
      }
      const plan = createPrintableSheetPlanFromKit(outcome.kit);
      generatedPrintSheetPlanCache.set(cacheKey, plan);
      printSheetKitBuild = { type: "idle" };
      // The finished build always warms the cache, but it only goes on screen
      // if it still answers the current settings — e.g. switching to the laser
      // method mid-build must keep the plan null, not resurrect a print plan.
      if (fabricationMethod === "print-3mf" && printKitCacheKey(layout.rawSettings, printVolumePresetId) === cacheKey) {
        generatedPrintSheetPlan = plan;
      }
      return { type: "ready", plan };
    });
    inFlightPlanByCacheKey.set(cacheKey, build);
    return build;
  }

  // "Try again" on the failure pill. A failed key is otherwise never retried
  // until the settings change, leaving the pill a dead end. The sheet-plan
  // side clears its build state and drives a fresh build through the shared
  // plan path (the failed key no longer blocks it); the assembled preview
  // retries through its own component, which owns the failed-key memory.
  function retryFailedPreviewBuild(): void {
    if (printSheetKitBuild.type === "failed") {
      printSheetKitBuild = { type: "idle" };
      void ensurePlanForCurrentSettings();
    }
    purifierPreview?.retryFailedAssembledKitBuild();
  }

  workbenchState = normalizeWorkbenchStateForSettings(workbenchState, draft);
  syncDerivedWorkbenchState();
</script>

<main class="app-shell">
  <!-- #######################################
  App Header
  ####################################### -->

  <header class="topbar">
    <div>
      <p class="eyebrow">Parametric design generator</p>
      <h1>Nukit FilterBoxBuilder: DIY clean air</h1>
    </div>
    <div class="topbar-actions">
      <a
        class="icon-link"
        href="https://github.com/opennukit/Nukit-Air-Purifier-Builder"
        target="_blank"
        rel="noreferrer"
        aria-label="View source on GitHub"
        title="View source on GitHub"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
          <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.46-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
        </svg>
      </a>
      <a class="ghost-button" href="help.html" target="_blank" rel="noopener">Help</a>
      <a class="ghost-button" href="contact.html">Contact</a>
      <button class="ghost-button topbar-copy" type="button" onclick={() => void copyUrl("copy-top")}>
        {copyTopButtonText}
      </button>
    </div>
  </header>

  <!-- #######################################
  Workbench
  ####################################### -->

  <section class="method-workbench" aria-label="Manufacturing workspace">
    <fieldset class="fabrication-method-field">
      <legend>Make with</legend>
      <div>
        {#each fabricationMethods as method}
          <label>
            <input
              type="radio"
              name="fabricationMethod"
              value={method}
              checked={fabricationMethod === method}
              onchange={() => applyFabricationMethod(method)}
            />
            <span>{fabricationMethodLabel(method)}</span>
          </label>
        {/each}
      </div>
    </fieldset>

    {#snippet performancePanel()}
      <div class="performance-panel" aria-label="Estimated results">
        <p class="performance-eyebrow">Estimated results</p>
        {#if filterIsCustom}
          <p class="performance-unavailable">
            Estimate not available for this filter. The performance figures assume a standard MERV-13 filter; choose a stock filter size to see an estimate.
          </p>
        {:else}
        <div class="performance-grid">
          <a class="perf-tile perf-tile--hero" href="methodology.html#cadr" target="_blank" rel="noopener">
            <span class="perf-k">Estimated CADR</span>
            <span class="perf-v">{cadr.cadrM3h > 0 ? Math.round(cadr.cadrM3h) : "—"}<small> m³/h</small>{#if cadr.cadrCfm > 0} · {Math.round(cadr.cadrCfm)}<small> CFM</small>{/if}</span>
          </a>
          <a class="perf-tile perf-tile--hero" href="methodology.html#infection-risk" target="_blank" rel="noopener">
            <span class="perf-k">Infection-risk reduction <span class="perf-badge">est.</span></span>
            {#if infectionRiskReductionPct(cadr) === null}
              <span class="perf-v">—</span>
            {:else}
              <span class="perf-v">{Math.round(infectionRiskReductionPct(cadr) ?? 0)}<small> %</small></span>
              <span class="perf-sub">long-range airborne, vs a {settings.baselineAch} ACH room</span>
            {/if}
          </a>
          <a class="perf-tile" href="methodology.html#airflow" target="_blank" rel="noopener">
            <span class="perf-k">Total airflow</span>
            <span class="perf-v">{Math.round(cadr.flowM3h)}<small> m³/h</small> · {Math.round(cadr.flowM3h * 0.588578)}<small> CFM</small></span>
            <span class="perf-sub">through the build</span>
          </a>
          <a class="perf-tile" href="methodology.html#face-velocity" target="_blank" rel="noopener">
            <span class="perf-k">Face velocity</span>
            <span class="perf-v">{cadr.faceVelocityMs.toFixed(2)}<small> m/s</small> · {Math.round(cadr.faceVelocityMs / 0.00508)}<small> FPM</small></span>
            <span class="perf-sub">across filter media</span>
          </a>
          <a class="perf-tile" href="methodology.html#pressure-drop" target="_blank" rel="noopener">
            <span class="perf-k">System pressure drop</span>
            <span class="perf-v">{cadr.pressureDropPa.toFixed(1)}<small> Pa</small></span>
            <span class="perf-sub">at operating point</span>
          </a>
          <a class="perf-tile" href="methodology.html#filter-efficiency" target="_blank" rel="noopener">
            <span class="perf-k">Filter efficiency <span class="perf-badge">{cadr.filterClass ?? "MERV-13"}</span></span>
            <span class="perf-v">{Math.round(cadr.filterEfficiency * 100)}<small> %</small></span>
            <span class="perf-sub">{efficiencyDetailLine(cadr)}</span>
          </a>
          <a class="perf-tile" href="methodology.html#power" target="_blank" rel="noopener">
            <span class="perf-k">Total current draw</span>
            <span class="perf-v">{powerHeadline(cadr)}</span>
            {#if powerDetailLine(cadr) !== ""}<span class="perf-sub">{powerDetailLine(cadr)}</span>{/if}
          </a>
          <a class="perf-tile" href="methodology.html#cost" target="_blank" rel="noopener">
            <span class="perf-k">Cost to run (24/7)</span>
            <span class="perf-v">{operatingCost(cadr, "month")}<small> / month</small></span>
            <span class="perf-sub">{operatingCost(cadr, "year")}/yr at {settings.currencySymbol}{settings.electricityPrice}/kWh</span>
          </a>
          <a class="perf-tile perf-tile--accent" href="methodology.html#ach" target="_blank" rel="noopener">
            <span class="perf-k">Air changes per hour in this room</span>
            <span class="perf-v">{cadr.ach === null ? "—" : cadr.ach.toFixed(1)}<small> ACH</small></span>
            {#if cadr.ach !== null}<span class="perf-sub">{achVerdictText(cadr.ach)} · {roomVolumeText(cadr)} · target 6</span>{/if}
          </a>
          <a class="perf-tile" href="methodology.html#noise" target="_blank" rel="noopener">
            <span class="perf-k">Combined noise · est.</span>
            <span class="perf-v">{cadr.noiseDbA === null ? "—" : cadr.noiseDbA.toFixed(1)}<small> dBA @ 1 m</small></span>
            {#if cadr.noiseRawDbA !== null}<span class="perf-sub">raw spec ≈ {cadr.noiseRawDbA.toFixed(1)} dBA</span>{/if}
          </a>
        </div>
        {/if}
      </div>
    {/snippet}

    <section class="workspace" aria-label="Open air purifier builder">
      <!-- ##############################
      Preview Pane
      ############################## -->

      <section class="preview-pane" aria-label="Live preview">
        <div class="preview-toolbar" aria-label="Preview mode">
          <div class="preview-mode-group">
            <button
              class:is-active={!performanceView && previewMode === "enclosure"}
              class="mode-button"
              type="button"
              onclick={() => setPreviewMode("enclosure")}
            >
              Assembled box
            </button>
            {#if showCutSheetPreviewMode}
              <button
                class:is-active={!performanceView && previewMode === "cut-sheet"}
                class="mode-button"
                type="button"
                onclick={() => setPreviewMode("cut-sheet")}
              >
                {fabricationMethod === "hand-svg" ? "Dimensioned drawing" : "Laser drawing"}
              </button>
            {/if}
            {#if showPrintSheetsPreviewMode}
              <button
                class:is-active={!performanceView && previewMode === "print-sheets"}
                class="mode-button"
                type="button"
                onclick={() => setPreviewMode("print-sheets")}
              >
                Print plates
              </button>
            {/if}
            <button
              class:is-active={performanceView}
              class="mode-button"
              type="button"
              onclick={() => (performanceView = true)}
            >
              Performance
            </button>
          </div>
        </div>

        <div
          class:is-three-preview={!performanceView && previewMode === "enclosure"}
          class:is-print-sheet-three-preview={!performanceView && previewMode === "print-sheets"}
          class:is-sheet-preview={!performanceView && previewMode === "cut-sheet"}
          class:is-performance={performanceView}
          class="preview-stage"
          id="previewStage"
        >
          <span class="sr-only" role="status">{previewStatusText}</span>
          {#if performanceView}
            {@render performancePanel()}
          {:else}
          {#if isPreviewUpdating && firstPreviewBuild !== "done"}
            <div class="preview-loading-overlay" aria-hidden="true">
              <span class="preview-loading-spinner"></span>
              {previewStatusText}
            </div>
          {:else if isPreviewUpdating}
            <span class="preview-updating-indicator" aria-hidden="true">{previewStatusText}</span>
          {:else if hasPreviewBuildFailure}
            <span class="preview-updating-indicator preview-update-failed">
              <span aria-hidden="true">{previewStatusText}</span>
              <button class="preview-retry-button" type="button" onclick={retryFailedPreviewBuild}>Try again</button>
            </span>
          {/if}
          {#if previewMode === "enclosure"}
            <div class="preview-view-controls" data-preview-view-controls>
              <div class="preview-toggle-strip" aria-label="Preview display options">
                <label class="toggle-field preview-toggle-field preview-control-main" title="Filters">
                  <input
                    type="checkbox"
                    name="showFilterMedia"
                    checked={settings.showFilterMedia}
                    onchange={(event) => updateBooleanSetting("showFilterMedia", event)}
                  />
                  <span class="preview-control-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" focusable="false">
                      <path class="preview-icon-soft-fill" d="M5 5h14v14H5z" />
                      <path d="M8 5v14M12 5v14M16 5v14" />
                    </svg>
                  </span>
                  <span class="preview-control-label">Filter</span>
                </label>
                <label class="toggle-field preview-toggle-field preview-control-main" title="Fans">
                  <input
                    type="checkbox"
                    name="showFans"
                    checked={settings.showFans}
                    onchange={(event) => updateBooleanSetting("showFans", event)}
                  />
                  <span class="preview-control-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" focusable="false">
                      <circle class="preview-icon-soft-fill" cx="12" cy="12" r="2.4" />
                      <path d="M12 4c2.7 0 3.9 2.7 2.1 4.5L12 10zM20 12c0 2.7-2.7 3.9-4.5 2.1L14 12zM12 20c-2.7 0-3.9-2.7-2.1-4.5L12 14zM4 12c0-2.7 2.7-3.9 4.5-2.1L10 12z" />
                    </svg>
                  </span>
                  <span class="preview-control-label">Fans</span>
                </label>
                {#if settings.showFans}
                  <div class="preview-color-field" role="group" aria-label="Fan color">
                    {#each fanColors as color}
                      <button
                        class:active-color={settings.fanColor === color}
                        type="button"
                        aria-label={fanColorLabels[color]}
                        aria-pressed={settings.fanColor === color}
                        title={fanColorLabels[color]}
                        onclick={() => updateFanColor(color)}
                      >
                        <span style:--swatch-color={swatchColor(fanAppearanceForColor(color).frameColor)}></span>
                      </button>
                    {/each}
                  </div>
                {/if}
                <span class="preview-toolbar-primary-break" aria-hidden="true"></span>
                <label class="toggle-field preview-toggle-field preview-control-spatial" title="Exploded view">
                  <input
                    type="checkbox"
                    name="explodedView"
                    checked={settings.explodedView}
                    onchange={(event) => updateBooleanSetting("explodedView", event)}
                  />
                  <span class="preview-control-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" focusable="false">
                      <path d="M9 9h6v6H9z" />
                      <path d="M8 8L4 4M4 4h4M4 4v4M16 8l4-4M20 4h-4M20 4v4M8 16l-4 4M4 20h4M4 20v-4M16 16l4 4M20 20h-4M20 20v-4" />
                    </svg>
                  </span>
                  <span class="preview-control-label">Exploded view</span>
                </label>
                <label class="toggle-field preview-toggle-field preview-control-spatial" title="Show dimensions">
                  <input
                    type="checkbox"
                    name="showDimensions"
                    checked={settings.showDimensions}
                    onchange={(event) => updateBooleanSetting("showDimensions", event)}
                  />
                  <span class="preview-control-icon" aria-hidden="true">
                    <span class="preview-control-glyph">mm</span>
                  </span>
                  <span class="preview-control-label">Show dimensions</span>
                </label>
                <label class="toggle-field preview-toggle-field preview-control-spatial" title="Scale reference">
                  <input
                    type="checkbox"
                    name="showBananaScale"
                    checked={settings.showBananaScale}
                    onchange={(event) => updateBooleanSetting("showBananaScale", event)}
                  />
                  <span class="preview-control-icon" aria-hidden="true">
                    <span class="preview-control-glyph preview-control-glyph-wide">1:1</span>
                  </span>
                  <span class="preview-control-label">Scale reference</span>
                </label>
                {#if (fabricationMethod === "print-3mf" || fabricationMethod === "hand-svg") && !isStaticReferenceControlsActive}
                  <div class="preview-color-field" aria-label="Preview color">
                    {#each previewMaterialColorPresets as color}
                      <button
                        class:active-color={settings.previewMaterialColor === color.id}
                        type="button"
                        aria-label={previewMaterialColorLabel(color)}
                        aria-pressed={settings.previewMaterialColor === color.id}
                        title={previewMaterialColorLabel(color)}
                        onclick={() => updatePreviewMaterialColor(color.id)}
                      >
                        <span style:--swatch-color={swatchColor(color.color)}></span>
                      </button>
                    {/each}
                  </div>
                {/if}
              </div>
              <button
                class="preview-rotation-button"
                type="button"
                aria-pressed={settings.autoRotate}
                aria-label={settings.autoRotate ? "Pause auto rotate" : "Start auto rotate"}
                data-tooltip={settings.autoRotate ? "Pause rotation" : "Rotate"}
                title={settings.autoRotate ? "Pause rotation" : "Rotate"}
                onclick={toggleAutoRotate}
              >
                {#if settings.autoRotate}
                  <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                    <path d="M7 5h4v14H7zM13 5h4v14h-4z" />
                  </svg>
                {:else}
                  <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                {/if}
                <span class="sr-only">{settings.autoRotate ? "Pause auto rotate" : "Start auto rotate"}</span>
              </button>
            </div>
            <PurifierPreview
              bind:this={purifierPreview}
              {layout}
              {printVolumePresetId}
              onAssembledBuildPhaseChange={handleAssembledBuildPhaseChange}
            />
          {:else if previewMode === "print-sheets"}
            {#if activePrintSheetPlan !== null}
              <PrintSheetPreview plan={activePrintSheetPlan} />
            {/if}
          {:else if previewMode === "cut-sheet" && isCutSheetExportFormat(fabricationMethod)}
            <div class="sheet-preview laser-sheet-preview">{@html createLaserSvg(layout)}</div>
          {/if}
          {/if}
        </div>

        {#if !performanceView}
          <div class="summary-grid" id="summaryGrid">
            {#each previewSummaryItems as item}
              <div>
                <span>{item.label}</span>
                <strong>{item.value}</strong>
                {#if item.detail}
                  <small class="summary-detail">{item.detail}</small>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </section>

      <!-- ##############################
      Control Sidebar
      ############################## -->

      <aside class="controls-pane" aria-label="Build settings" use:infoTipPositioning>
        <section class="persistent-output-panel" data-persistent-output-panel aria-label="Build output">
          <div class="export-readiness-summary" id="exportReadinessSummary">
            <div class={`diagnostic-item ${exportReadiness.severity}`}>
              <strong>{exportReadiness.title}</strong>
              <span>{exportReadiness.detail}</span>
            </div>
          </div>
          <div class="persistent-export-actions">
            <div class="export-action-menu" data-export-action-menu>
              <button
                class="primary-button export-primary-button"
                type="button"
                data-export-primary
                onclick={() => exportDrawing("export-main")}
              >
                {exportMainButtonText}
              </button>
            </div>
          </div>
          {#if exportDiagnostics.length > 0}
            <ul class="export-diagnostics-list" id="exportDiagnosticsList" aria-label="Export checks">
              {#each exportDiagnostics as diagnostic (diagnostic.id)}
                <li class={`diagnostic-item ${diagnostic.severity}`}>
                  <strong>{diagnostic.title}</strong>
                  <span>{diagnostic.detail}{#if diagnostic.moreUrl} <a class="info-tip-more" href={diagnostic.moreUrl} target="_blank" rel="noopener">More</a>{/if}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        <div class="controls-sections" class:laser-columns={isNukitControlsActive}>
          {#snippet dimensionField(control: (typeof filterDimensionControls)[number])}
            <label class="field">
              <span>{control.label}</span>
              <span class="input-shell">
                <input
                  type="number"
                  name={control.name}
                  step={control.step}
                  max="999"
                  inputmode="numeric"
                  value={Math.round(settings[control.name])}
                  onchange={(event) => updateMeasuredDimension(control.name, event)}
                />
                <small>mm</small>
              </span>
            </label>
          {/snippet}
          {#snippet customFanField(name: NumericSettingName, label: string, value: number, step: number, unit: string)}
            <label class="field">
              <span>{label}</span>
              <span class="input-shell">
                <input
                  type="number"
                  name={name}
                  min="0"
                  step={step}
                  inputmode="decimal"
                  value={value}
                  onchange={(event) => updateNumberSetting(name, event)}
                />
                <small>{unit}</small>
              </span>
            </label>
          {/snippet}
          {#snippet fanModelControls()}
            <label class="field">
              <span>Fan model {@render infoTip("info-fanModel", "The specific fan used for the CADR, noise and power estimate. The list matches your fan size (or Box/Exhaust for the four-side tower); choose 'Custom (enter specs)' to enter your own fan's numbers. We only list fans with independent third-party LW-9266 test data, so their airflow and pressure are measured, not manufacturer claims.")}{#if cadrFanModelId === CUSTOM_FAN_ID} <a class="info-tip-more" href="/fan-gauge/" target="_blank" rel="noopener">Measure</a>{/if}</span>
              <select name="fanModel" onchange={updateFanModel}>
                {#each cadrFanOptions as option}
                  <option value={option.id} selected={cadrFanModelId === option.id}>{option.name}</option>
                {/each}
                <option value={CUSTOM_FAN_ID} selected={cadrFanModelId === CUSTOM_FAN_ID}>Custom (enter specs)</option>
              </select>
            </label>
            {#if cadrFanModelId === CUSTOM_FAN_ID}
              <label class="field">
                <span>Airflow Q₀ (free-air)</span>
                <span class="input-shell">
                  <input
                    type="number"
                    name="customFanAirflow"
                    min="0"
                    step={1}
                    inputmode="decimal"
                    value={Math.round(settings.customFanAirflow * CFM_PER_M3H)}
                    onchange={updateAirflowCfm}
                  />
                  <small>CFM</small>
                </span>
              </label>
              {@render customFanField("customFanPressure", "Static pressure P₀", settings.customFanPressure, 0.1, "mmH₂O")}
              {@render customFanField("customFanNoise", "Noise (optional)", settings.customFanNoise, 0.1, "dBA")}
              {#if cadrFanMode === "box"}
                {@render customFanField("customFanWatts", "Power (optional)", settings.customFanWatts, 1, "W")}
              {:else}
                {@render customFanField("customFanCurrent", "Current (optional)", settings.customFanCurrent, 0.01, "A")}
              {/if}
            {/if}
          {/snippet}
          {#snippet roomControls()}
            <label class="field">
              <span>Room dimension units {@render infoTip("info-roomUnit", "Units for the room width, length and ceiling height used to estimate air changes per hour (ACH).")}</span>
              <select name="roomUnit" onchange={updateRoomUnit}>
                <option value="ft" selected={settings.roomUnit !== "m"}>Feet (ft)</option>
                <option value="m" selected={settings.roomUnit === "m"}>Meters (m)</option>
              </select>
            </label>
            <div class="room-dim-grid">
              {@render customFanField("roomWidth", "Width", settings.roomWidth, 0.1, settings.roomUnit === "m" ? "m" : "ft")}
              {@render customFanField("roomLength", "Length", settings.roomLength, 0.1, settings.roomUnit === "m" ? "m" : "ft")}
              {@render customFanField("roomHeight", "Height", settings.roomHeight, 0.1, settings.roomUnit === "m" ? "m" : "ft")}
            </div>
            <label class="field">
              <span>Room ventilation {@render infoTip("info-baselineAch", "The room's own ventilation in air changes per hour from windows, HVAC and leakage: roughly 0.3 for a sealed room, 1 for a typical home, 3 or more if well ventilated. Used only to estimate how much the purifier lowers long-range airborne infection risk.")} <a class="info-tip-more" href="ach-calculator.html" target="_blank" rel="noopener">Measure</a></span>
              <span class="input-shell">
                <input
                  type="number"
                  name="baselineAch"
                  min="0"
                  step="0.1"
                  inputmode="decimal"
                  value={settings.baselineAch}
                  onchange={(event) => updateNumberSetting("baselineAch", event)}
                />
                <small>ACH</small>
              </span>
            </label>
          {/snippet}
          {#snippet fanRowsControl()}
            {#if fanRowsMax > 1}
              <label class="field">
                <span>Fan rows {@render infoTip("info-fanRows", "Stack more than one row of fans on each fanned wall. Only as many rows as the chamber width fits are offered. The same filters pass all the air, so doubling the fans adds clean air but does not double it, and it adds noise and power draw.")}</span>
                <select name="fanRows" onchange={updateFanRows}>
                  {#each countOptionsUpTo(fanRowsMax).slice(1) as count}
                    <option value={count} selected={fanRowsUsed === count}>{count}</option>
                  {/each}
                </select>
              </label>
            {/if}
          {/snippet}
          {#snippet costControls()}
            <label class="field">
              <span>Currency {@render infoTip("info-currencySymbol", "Currency symbol for the operating-cost estimate. Symbol only, so enter the price in that currency; no conversion is applied.")}</span>
              <select name="currencySymbol" onchange={updateCurrencySymbol}>
                {#each currencySymbolOptions as sym}
                  <option value={sym} selected={settings.currencySymbol === sym}>{sym}</option>
                {/each}
              </select>
            </label>
            <label class="field">
              <span>Electricity price {@render infoTip("info-electricityPrice", "Your electricity rate per kWh, used to estimate the cost to run the build 24/7. The value shown is the approximate US average residential rate; check a recent utility bill for your own.")}</span>
              <span class="input-shell">
                <input
                  type="number"
                  name="electricityPrice"
                  min="0"
                  step="0.01"
                  inputmode="decimal"
                  value={settings.electricityPrice}
                  onchange={(event) => updateNumberSetting("electricityPrice", event)}
                />
                <small>{settings.currencySymbol}/kWh</small>
              </span>
            </label>
          {/snippet}
          {#snippet infoTip(id: string, text: string)}
            <span class="info-tip" class:is-open={openInfoTipId === id}>
              <button
                type="button"
                aria-label="More information"
                aria-describedby={id}
                aria-expanded={openInfoTipId === id}
                onclick={() => toggleInfoTip(id)}
                onblur={() => closeInfoTip(id)}
                onkeydown={(event) => handleInfoTipKeydown(id, event)}
              >i</button>
              <p {id} role="tooltip">{text}{#if tipsWithHelpLink.has(id)} <a class="info-tip-more" href={`help.html#${helpAnchor(id)}`} target="_blank" rel="noopener">More</a>{/if}</p>
            </span>
          {/snippet}
          {#snippet fanSizeSegment()}
            <fieldset class="segmented-field" class:segmented-field-three={showBoxExhaustOption}>
              <legend>Fan size {@render infoTip("info-fanSize", "The nominal diameter of the PC fans you'll mount. This sets the fan openings and sizes the housing around them. For a traditional single-fan filter cube design, select Filter layout-> Four sides-> Box/Exhaust")}</legend>
              <div>
                {#each recommendedFanDiameterOptions as diameter}
                  <label>
                    <input
                      type="radio"
                      name="fanSizeChoice"
                      value={diameter}
                      checked={selectedFanSizeChoice === diameter}
                      onchange={() => updateFanSizeChoice(diameter)}
                    />
                    <span>{diameter} mm</span>
                  </label>
                {/each}
                {#if showBoxExhaustOption}
                  <label>
                    <input
                      type="radio"
                      name="fanSizeChoice"
                      value="box-exhaust"
                      checked={selectedFanSizeChoice === "box-exhaust"}
                      onchange={() => updateFanSizeChoice("box-exhaust")}
                    />
                    <span>Box/<wbr>Exhaust</span>
                  </label>
                {/if}
              </div>
            </fieldset>
          {/snippet}
          {#if !isStaticReferenceControlsActive}
            <section class="control-section layout-section" data-generated-layout-controls>
              <div class="section-heading">
                <p class="eyebrow">Layout</p>
                {#if layoutSectionTitleText}
                  <h2 id="layoutSectionTitle">{layoutSectionTitleText}</h2>
                {/if}
              </div>
              <div class="fan-grid">
                {#if isNukitControlsActive}
                  <div data-nukit-layout>
                    <label class="field compact-field" data-nukit-design>
                      <span>Design {@render infoTip("info-laser-design", "A starting preset for the whole build. It sets sensible defaults for size, fans, and joinery. Pick a design you like, then fine-tune anything below. Actual filter sizes vary between brands so be sure to measure yours before fabrication.")}</span>
                      <select name="nukitDesign" onchange={updateNukitDesign}>
                        {#each nukitLaserDesigns as design}
                          <option value={design} selected={matchedNukitLaserDesign(settings) === design}>{nukitLaserDesignLabels[design]}</option>
                        {/each}
                      </select>
                    </label>
                  </div>
                {/if}

                {#if isDonutControlsActive}
                  <div data-donut-layout>
                    <label class="field">
                      <span>Insert length</span>
                      <span class="input-shell">
                        <input
                          type="number"
                          name="donutAdapterInsertLength"
                          step="0.1"
                          inputmode="decimal"
                          value={settings.donutAdapterInsertLength}
                          onchange={(event) => updateDonutNumberSetting("donutAdapterInsertLength", event)}
                        />
                        <small>mm</small>
                      </span>
                    </label>
                    <label class="toggle-field">
                      <input
                        type="checkbox"
                        name="donutCapEnabled"
                        checked={settings.donutCapEnabled}
                        onchange={(event) => updateBooleanSetting("donutCapEnabled", event)}
                      />
                      <span>Print back cap</span>
                    </label>
                    <label class="field">
                      <span>Back cap rim</span>
                      <span class="input-shell">
                        <input
                          type="number"
                          name="donutCapRim"
                          step="0.1"
                          inputmode="decimal"
                          value={settings.donutCapRim}
                          onchange={(event) => updateDonutNumberSetting("donutCapRim", event)}
                        />
                        <small>mm</small>
                      </span>
                    </label>
                  </div>
                {/if}

                {#if isTempestControlsActive}
                  <div data-tempest-layout>
                    <label class="field compact-field" data-tempest-design>
                      <span>Design {@render infoTip("info-design", "A starting preset for the whole build. It sets sensible defaults for size, fans, and joinery. Pick a design you like, then fine-tune anything below. Actual filter sizes vary between brands so be sure to measure yours before fabrication.")}</span>
                      <select name="tempestDesign" onchange={updateTempestDesign}>
                        {#each tempestDesigns as design}
                          <option value={design} selected={settings.tempestDesign === design}>{tempestDesignLabels[design]}</option>
                        {/each}
                      </select>
                    </label>
                    <fieldset class="segmented-field segmented-field-three">
                      <legend>Filter layout {@render infoTip("info-filterLayout", "How the filters sit in the box: a single side filter for wall or ceiling mount, two filters sandwiched with fans pulling air through both, or a four-sided filter tower.")}</legend>
                      <div>
                        {#each tempestArrangementOptions as option}
                          <label>
                            <input
                              type="radio"
                              name="tempestArrangement"
                              value={option.id}
                              checked={settings.tempestArrangement === option.id}
                              onchange={() => updateTempestArrangement(option.id)}
                            />
                            <span>{option.label}</span>
                          </label>
                        {/each}
                      </div>
                    </fieldset>
                    {#if isFourFilterTower && isSquareTowerFilter && settings.fansBottom === 0}
                      <fieldset class="fan-placement-field" data-tempest-bottom-filter>
                        <legend>Bottom filter {@render infoTip("info-bottomFilter", "Adds a fifth filter on the underside of the tower for extra airflow. Available for square filters only. Raise the box on feet so air can reach it.")}</legend>
                        <div class="fan-placement-checks">
                          <label class="toggle-field">
                            <input
                              type="checkbox"
                              name="bottomFilter"
                              checked={settings.bottomFilter}
                              onchange={(event) => updateBottomFilter(event)}
                            />
                            <span>On</span>
                          </label>
                        </div>
                      </fieldset>
                    {/if}
                  </div>
                {/if}
              </div>
              {#if isNukitControlsActive}
                <div data-nukit-filter-count>
                  <fieldset class="segmented-field">
                    <legend>Filter layout {@render infoTip("info-laser-filterLayout", "How the filters sit in the box: a single side filter for wall or ceiling mount, two filters sandwiched with fans pulling air through both.")}</legend>
                    <div>
                      <label>
                        <input
                          type="radio"
                          name="filters"
                          value="1"
                          checked={settings.filters === 1}
                          onchange={() => updateFilterCount(1)}
                        />
                        <span>One side</span>
                      </label>
                      <label>
                        <input
                          type="radio"
                          name="filters"
                          value="2"
                          checked={settings.filters === 2}
                          onchange={() => updateFilterCount(2)}
                        />
                        <span>Both sides</span>
                      </label>
                    </div>
                  </fieldset>
                </div>
              {/if}
            </section>
          {/if}

          {#if showPrintSetupControls}
            <section class="control-section print-volume-section" data-print-volume-section>
              <div class="section-heading">
                <p class="eyebrow">Printer</p>
                <h2>Print setup</h2>
              </div>
              <div data-print-volume-control>
                <label class="field">
                  <span>Print volume {@render infoTip("info-printVolume", "Your 3D printer's usable bed size. Parts too big for the bed are automatically split into chunks that fit, so pick the volume that matches your machine.")}</span>
                  <select name="printVolume" onchange={setPrintVolume}>
                    {#each printVolumePresets as preset}
                      <option value={preset.id} selected={printVolumePresetId === preset.id}>{preset.label}</option>
                    {/each}
                  </select>
                </label>
              </div>
            </section>
          {/if}

          {#if !isStaticReferenceControlsActive}
            <section class="control-section parts-section">
              <div class="section-heading">
                <p class="eyebrow">Parts</p>
                <h2 id="partsSectionTitle">{isTempestControlsActive ? "Filter" : partsSectionTitleText}</h2>
              </div>
              <p class="section-note">
                Get your filters first, measure them, then enter the numbers here. The nominal size is not the actual size.
              </p>
              <div data-generated-part-controls>
                <!--
                  Measurements are millimetres only — there is intentionally no
                  mm/in unit toggle. Filters are labelled with nominal sizes in
                  inches (a "20x25x1" is really ~622 x 495 x 19 mm), so an inch
                  field invites entering the nominal label instead of the actual
                  measured size. Millimetres push people to measure the real part.
                -->
                {#if !isDonutControlsActive}
                  <div data-rectangular-filter-controls>
                    <label class="field" data-filter-size-preset>
                      <span>Filter size {@render infoTip("info-filterSize", "Choose your filter's nominal size, or pick Custom and enter your own. Nominal sizes aren't the real measurements, and actual filter sizes vary between brands. Be sure to measure yours before fabrication.")}</span>
                      <select name="filterSizePreset" onchange={updateFilterSizePreset}>
                        {#each filterSizePresets as preset}
                          <option value={preset.id} selected={selectedFilterSize === preset.id}>{preset.label}</option>
                        {/each}
                        <option value="custom" selected={selectedFilterSize === "custom"}>Custom</option>
                      </select>
                    </label>
                    {#if filterGradeOptions.length > 0}
                      <label class="field" data-filter-grade>
                        <span>Filter grade {@render infoTip("info-filterGrade", "This size is sold in several media grades at the same outer dimensions, so the grade can't be worked out from your measurements. It changes the performance estimate only, never the cut geometry. A higher grade captures more fine particles for a little more pressure drop, and the extra capture outweighs the lost airflow, so it estimates better.")}</span>
                        <select name="filterGrade" onchange={updateFilterGrade}>
                          {#each filterGradeOptions as grade}
                            <option value={grade.id} selected={selectedFilterGrade === grade.id}>{grade.label}</option>
                          {/each}
                        </select>
                      </label>
                    {/if}
                    <div class="custom-dimensions" data-custom-filter-dimensions>
                      <div class="dimension-swap-row">
                        {@render dimensionField(filterDimensionControls[0])}
                        <button
                          type="button"
                          class="filter-swap"
                          title="Swap width and length"
                          aria-label="Swap filter width and length"
                          onclick={swapFilterDimensions}
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                            <path d="M5 8h12l-3-3M19 16H7l3 3" />
                          </svg>
                        </button>
                        {@render dimensionField(filterDimensionControls[1])}
                      </div>
                      {@render dimensionField(filterDimensionControls[2])}
                    </div>
                    {#if isTempestControlsActive}
                      <label class="field" data-tempest-filter-slot-placement>
                        <span>Filter slot placement {@render infoTip("info-filterSlotPlacement", "Which wall the filter slides in through. The chosen wall gets the open loading slot; the others stay closed.")}</span>
                        <select name="filterSlotPlacement" onchange={updateFilterSlot}>
                          {#each filterSlotPlacementControls as control}
                            <option value={control.key} selected={selectedFilterSlotKey === control.key}>{control.label}</option>
                          {/each}
                        </select>
                      </label>
                    {/if}
                  </div>
                {/if}

                {#if isDonutControlsActive}
                  <div class="donut-filter-controls" data-donut-filter-controls>
                    <div class="donut-filter-dimensions">
                      {#each donutFilterDimensionControls as control}
                        <label class="field">
                          <span>{control.label}</span>
                          <span class="input-shell">
                            <input
                              type="number"
                              name={control.name}
                              step={control.step}
                              inputmode="decimal"
                              value={settings[control.name]}
                              onchange={(event) => updateMeasuredDimension(control.name, event)}
                            />
                            <small>mm</small>
                          </span>
                        </label>
                      {/each}
                    </div>
                  </div>
                {/if}

                {#if isDonutControlsActive}
                  <div class="fan-selection">
                    {@render fanSizeSegment()}
                  </div>
                {/if}

                {#if isTempestControlsActive || isNukitControlsActive}
                  <div data-tempest-fit-controls>
                    {#each tempestFitControls as control}
                      <label class="field">
                        <span>
                          {control.label}
                          {#if control.info !== undefined}
                            <span class="info-tip" class:is-open={openInfoTipId === `info-${control.name}`}>
                              <button
                                type="button"
                                aria-label="What does {control.label} do?"
                                aria-describedby="info-{control.name}"
                                aria-expanded={openInfoTipId === `info-${control.name}`}
                                onclick={() => toggleInfoTip(`info-${control.name}`)}
                                onblur={() => closeInfoTip(`info-${control.name}`)}
                                onkeydown={(event) => handleInfoTipKeydown(`info-${control.name}`, event)}
                              >i</button>
                              <p id="info-{control.name}" role="tooltip">{control.info}</p>
                            </span>
                          {/if}
                        </span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name={control.name}
                            min="0"
                            max="5"
                            step={control.step}
                            inputmode="decimal"
                            value={settings[control.name]}
                            onchange={(event) => updateNumberSetting(control.name, event)}
                          />
                          <small>{control.suffix}</small>
                        </span>
                      </label>
                    {/each}
                  </div>

                {/if}
              </div>
            </section>
          {/if}

          {#if isNukitControlsActive}
            <section class="control-section fan-section" data-nukit-fan-controls>
              <div class="section-heading">
                <p class="eyebrow">Fan</p>
              </div>
              <div class="fan-column">
                <div class="fan-selection">
                  {@render fanSizeSegment()}

                  <fieldset class="fan-placement-field" data-nukit-fan-auto>
                    <legend>Fan placement {@render infoTip("info-fanPlacement", "Choose which walls get fans. 'Auto' fills a wall with as many fans as fit; open Advanced to set an exact count per wall.")}</legend>
                    <div class="fan-placement-checks">
                      {#each fanPlacementCheckboxControls as control}
                        <label class="toggle-field">
                          <input
                            type="checkbox"
                            name={`auto-${control.name}`}
                            checked={settings[control.name] !== 0}
                            onchange={(event) => updateFanAuto(control.name, event)}
                          />
                          <span>{control.label}</span>
                        </label>
                      {/each}
                      {#if isLaserOneSide}
                        <label class="toggle-field">
                          <input
                            type="checkbox"
                            name="backPlateFans"
                            checked={settings.backPlateFans !== 0}
                            onchange={(event) => updateBackFanAuto(event)}
                          />
                          <span>Back</span>
                        </label>
                      {/if}
                    </div>
                  </fieldset>

                  {#if fabricationMethod !== "hand-svg"}
                    <fieldset class="fan-placement-field" data-nukit-hex-grill>
                      <legend>Honeycomb grill {@render infoTip("info-laser-hexGrill", "Cut a honeycomb of hexagons into each fan opening instead of a plain round bore. It looks cleaner and stiffens the face. Tune the cell size and rib spacing in Advanced. Integrated grills are less expensive and minimize parts, wire grills offer higher CADR.")}</legend>
                      <div class="fan-placement-checks">
                        <label class="toggle-field">
                          <input
                            type="checkbox"
                            name="hexGrill"
                            checked={settings.hexGrill}
                            onchange={(event) => updateBooleanSetting("hexGrill", event)}
                          />
                          <span>On</span>
                        </label>
                      </div>
                    </fieldset>
                  {/if}

                  {#if laserBackFansSelected && noWallFansSelected}
                    <label class="field">
                      <span>Box depth {@render infoTip("info-laser-boxDepth", "How deep the box is: the chamber between the filter and the back plate.")}</span>
                      <span class="input-shell">
                        <input
                          type="number"
                          name="boxDepth"
                          min="1"
                          step="1"
                          inputmode="decimal"
                          value={settings.boxDepth}
                          onchange={(event) => updateNumberSetting("boxDepth", event)}
                        />
                        <small>mm</small>
                      </span>
                    </label>
                  {/if}
                </div>
              </div>
            </section>
          {/if}

          {#if !isStaticReferenceControlsActive}
            <section class="control-section geometry-section" data-generated-geometry-controls>
              <div class="section-heading">
                {#if !isTempestControlsActive}
                  <p class="eyebrow">Geometry</p>
                {/if}
                <h2>{isTempestControlsActive ? "Fan" : "Material and fit"}</h2>
              </div>
              {#if !isTempestControlsActive}
                {#each geometryMaterialControls as control}
                  <label class="field">
                    <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                    <span class="input-shell">
                      <input
                        type="number"
                        name={control.name}
                        step={control.step}
                        inputmode="decimal"
                        value={settings[control.name]}
                        onchange={(event) => updateNumberSetting(control.name, event)}
                      />
                      <small>{control.suffix}</small>
                    </span>
                  </label>
                {/each}
              {/if}
              {#if isNukitControlsActive}
                <div data-nukit-panel-fit-controls>
                  {#each laserPanelFitControls as control}
                    <label class="field">
                      <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                      <span class="input-shell">
                        <input
                          type="number"
                          name={control.name}
                          step={control.step}
                          inputmode="decimal"
                          value={settings[control.name]}
                          onchange={(event) => updateNumberSetting(control.name, event)}
                        />
                        <small>{control.suffix}</small>
                      </span>
                    </label>
                  {/each}
                  <label class="field">
                    <span>Cord hole diameter {@render infoTip("info-laser-cordHoleDiameter", "Diameter of the hole the power jack is inserted into or the power cable exits through. The 4-side tower routes it through the top-plate. Set the diameter to 0 for no cord hole.")}</span>
                    <span class="input-shell">
                      <input
                        type="number"
                        name="cordHoleDiameter"
                        min="0"
                        step="1"
                        inputmode="decimal"
                        value={settings.cordHoleDiameter}
                        onchange={(event) => updateNumberSetting("cordHoleDiameter", event)}
                      />
                      <small>mm</small>
                    </span>
                  </label>
                </div>
              {/if}
              {#if isTempestControlsActive}
                <div class="fan-column">
                  <div class="fan-selection">
                    {@render fanSizeSegment()}

                    <!-- Sandwich/one-side layouts choose per-wall fans; the four-side
                         tower instead offers Top and Bottom fan plates (bottom is 3D
                         print only and excluded by Box/Exhaust or the bottom filter,
                         handled in fanPlacementCheckboxControls). Hidden entirely in
                         Box/Exhaust mode, where there is no PC fan grid to place. -->
                    {#if !isFourFilterTower || selectedFanSizeChoice !== "box-exhaust"}
                      <fieldset class="fan-placement-field" data-tempest-fan-auto>
                        <legend>Fan placement {@render infoTip("info-fanPlacement", "Choose which walls get fans. 'Auto' fills a wall with as many fans as fit; open Advanced to set an exact count per wall.")}</legend>
                        <div class="fan-placement-checks">
                          {#each fanPlacementCheckboxControls as control}
                            <label class="toggle-field">
                              <input
                                type="checkbox"
                                name={`auto-${control.name}`}
                                checked={settings[control.name] !== 0}
                                onchange={(event) => updateFanAuto(control.name, event)}
                              />
                              <span>{control.label}</span>
                            </label>
                          {/each}
                          {#if isOneSideFilter}
                            <label class="toggle-field">
                              <input
                                type="checkbox"
                                name="backPlateFans"
                                checked={settings.backPlateFans !== 0}
                                onchange={(event) => updateBackFanAuto(event)}
                              />
                              <span>Back</span>
                            </label>
                          {/if}
                        </div>
                      </fieldset>
                    {/if}

                    {#if backFansSelected && noWallFansSelected}
                      <label class="field">
                        <span>Box depth</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name="boxDepth"
                            min="1"
                            step="1"
                            inputmode="decimal"
                            value={settings.boxDepth}
                            onchange={(event) => updateNumberSetting("boxDepth", event)}
                          />
                          <small>mm</small>
                        </span>
                      </label>
                    {/if}
                  </div>

                  {#if showHexGrillControls}
                    <fieldset class="fan-placement-field" data-tempest-hex-grill>
                      <legend>Honeycomb grill {@render infoTip("info-hexGrill", "Print a honeycomb of hexagons across each fan opening instead of a plain round bore. It looks cleaner and stiffens the face. Tune the cell size and rib spacing in Advanced. Integrated grills are less expensive and minimize parts, wire grills offer higher CADR.")}</legend>
                      <div class="fan-placement-checks">
                        <label class="toggle-field">
                          <input
                            type="checkbox"
                            name="hexGrill"
                            checked={settings.hexGrill}
                            onchange={(event) => updateBooleanSetting("hexGrill", event)}
                          />
                          <span>On</span>
                        </label>
                      </div>
                    </fieldset>
                  {/if}

                  <label class="field">
                    <span>
                      Cord hole diameter
                      <span class="info-tip" class:is-open={openInfoTipId === "info-cordHoleDiameter"}>
                        <button
                          type="button"
                          aria-label="What does the power cord pass-through do?"
                          aria-describedby="info-cordHoleDiameter"
                          aria-expanded={openInfoTipId === "info-cordHoleDiameter"}
                          onclick={() => toggleInfoTip("info-cordHoleDiameter")}
                          onblur={() => closeInfoTip("info-cordHoleDiameter")}
                          onkeydown={(event) => handleInfoTipKeydown("info-cordHoleDiameter", event)}
                        >i</button>
                        <p id="info-cordHoleDiameter" role="tooltip">{cordHoleInfo} Set the diameter to 0 for no cord hole.</p>
                      </span>
                    </span>
                    <span class="input-shell">
                      <input
                        type="number"
                        name="cordHoleDiameter"
                        min="0"
                        max="25"
                        step="0.5"
                        inputmode="decimal"
                        value={settings.cordHoleDiameter}
                        onchange={(event) => updateNumberSetting("cordHoleDiameter", event)}
                      />
                      <small>mm</small>
                    </span>
                  </label>
                </div>
              {/if}
            </section>
          {/if}

          {#if isTempestControlsActive}
            <section class="control-section tempest-advanced-section">
              <button
                type="button"
                class="advanced-accordion-toggle"
                aria-expanded={showTempestAdvanced}
                onclick={() => (showTempestAdvanced = !showTempestAdvanced)}
              >
                <span class="eyebrow">Advanced</span>
                <svg class="advanced-accordion-chevron" class:is-open={showTempestAdvanced} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 10l5 5 5-5z" /></svg>
              </button>
              {#if showTempestAdvanced}
                <div class="advanced-columns advanced-columns-flow" data-tempest-advanced-controls>
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Fan counts</p>
                    {#if showTempestWallFanControls}
                      {#each fanPlacementControls as control}
                        <label class="field compact-field">
                          <span>{control.label} fans{fanRowsUsed > 1 ? " per row" : ""} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name])}</span>
                          <select name={control.name} onchange={(event) => updateFanCountSetting(control.name, event)}>
                            <option value={automaticFanCount} selected={settings[control.name] === automaticFanCount}>Auto</option>
                            {#each countOptionsUpTo(fanMaxByControl[control.name]) as count}
                              <option value={count} selected={settings[control.name] === count}>{count === 0 ? "None" : String(count)}</option>
                            {/each}
                          </select>
                        </label>
                      {/each}
                      {#if backFansSelected}
                        <label class="field compact-field">
                          <span>Back fans {@render infoTip("info-backPlateFansCount", "Number of fans on the back plate. 'Auto' fills it with as many as fit; choose fewer if you prefer.")}</span>
                          <select name="backPlateFansCount" onchange={(event) => updateBackFanCount(event)}>
                            <option value={automaticFanCount} selected={settings.backPlateFans === automaticFanCount}>Auto</option>
                            {#each countOptionsUpTo(backFanMax) as count}
                              <option value={count} selected={settings.backPlateFans === count}>{count === 0 ? "None" : String(count)}</option>
                            {/each}
                          </select>
                        </label>
                      {/if}
                    {/if}
                    {#if showTowerTopFanCount}
                      <label class="field compact-field">
                        <span>Top fans {@render infoTip("info-fansTopCount", "Number of fans on the tower's top plate. Auto fills the grid; pick fewer to place exactly that many, spread evenly.")}</span>
                        <select name="fansTopCount" onchange={(event) => updateFanCountSetting("fansTop", event)}>
                          <option value={automaticFanCount} selected={settings.fansTop === automaticFanCount}>Auto</option>
                          {#each countOptionsUpTo(towerTopFanMax) as count}
                            <option value={count} selected={settings.fansTop === count}>{count === 0 ? "None" : String(count)}</option>
                          {/each}
                        </select>
                      </label>
                    {/if}
                    {#if showTowerBottomFanCount}
                      <label class="field compact-field">
                        <span>Bottom fans {@render infoTip("info-fansBottomCount", "Number of fans on the tower's bottom plate. Auto fills the grid; pick fewer to place exactly that many, spread evenly.")}</span>
                        <select name="fansBottomCount" onchange={(event) => updateFanCountSetting("fansBottom", event)}>
                          <option value={automaticFanCount} selected={settings.fansBottom === automaticFanCount}>Auto</option>
                          {#each countOptionsUpTo(towerBottomFanMax) as count}
                            <option value={count} selected={settings.fansBottom === count}>{count === 0 ? "None" : String(count)}</option>
                          {/each}
                        </select>
                      </label>
                    {/if}
                    {#each tempestAdvancedGeometryControls as control}
                      <label class="field">
                        <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name={control.name}
                            step={control.step}
                            inputmode="decimal"
                            value={settings[control.name]}
                            onchange={(event) => updateNumberSetting(control.name, event)}
                          />
                          <small>{control.suffix}</small>
                        </span>
                      </label>
                    {/each}
                    {#if selectedFanSizeChoice === "box-exhaust"}
                      {#each tempestBoxExhaustControls as control}
                        <label class="field">
                          <span>{control.label}{#if control.name === "boxFanHoleSize"} {@render infoTip("info-boxFanHoleSize", "Set this to the same diameter as your box fan's blade so the top panel forms a shroud around the fan. The shroud seals the gap between the fan and the filters, stops air recirculating around the blade tips, and raises clean-air delivery. Leave at 0 to auto-size it from the filter width.")}{/if}</span>
                          <span class="input-shell">
                            <input
                              type="number"
                              name={control.name}
                              min="0"
                              step={control.step}
                              inputmode="decimal"
                              value={settings[control.name]}
                              onchange={(event) => updateNumberSetting(control.name, event)}
                            />
                            <small>{control.suffix}</small>
                          </span>
                        </label>
                      {/each}
                    {/if}
                  </div>
                  {#if isFourFilterTower}
                    <div class="advanced-group" data-tempest-feet-group>
                      <p class="eyebrow advanced-group-label">Feet</p>
                      <label class="field">
                        <span>Foot length {@render infoTip("info-feetLength", "Length of the four corner feet that lift the tower, in mm. Auto sizes them from the bottom fan or filter airflow so the intake gap around the base doesn't restrict it, and leaves them off when there's no bottom fan or filter. Uncheck Auto to set your own length; 0 removes the feet.")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name="feetLength"
                            min="0"
                            max="500"
                            step="1"
                            inputmode="decimal"
                            value={feetLengthIsAuto ? "" : settings.feetLength}
                            placeholder={feetLengthIsAuto ? `Auto (${resolvedFeetLengthMm})` : ""}
                            disabled={feetLengthIsAuto}
                            onchange={(event) => updateNumberSetting("feetLength", event)}
                          />
                          <small>mm</small>
                        </span>
                      </label>
                      <label class="toggle-field">
                        <input type="checkbox" name="feetAuto" checked={feetLengthIsAuto} onchange={updateFeetAuto} />
                        <span>Auto foot length</span>
                      </label>
                    </div>
                  {/if}
                  {#if isTwoFilterSandwich}
                    <div class="advanced-group" data-fan-chamber-group>
                      <p class="eyebrow advanced-group-label">Fan chamber</p>
                      <label class="field">
                        <span>Chamber width {@render infoTip("info-fanChamberDepth", "The gap between the two inside filter flanges, where the fans sit. Auto sizes it to the fan diameter. Increase it if your vibration-damping fan gaskets are a little larger than the fans. Leave blank for Auto; enter a value to set the exact width. Once it is wide enough for a second row of fans, a Fan rows menu appears here.")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name="fanChamberDepth"
                            min="1"
                            step="1"
                            inputmode="decimal"
                            value={fanChamberIsAuto ? "" : settings.fanChamberDepth}
                            placeholder={fanChamberIsAuto ? `Auto (${fanChamberAutoMm})` : ""}
                            onchange={updateFanChamberDepth}
                          />
                          <small>mm</small>
                        </span>
                      </label>
                      {@render fanRowsControl()}
                    </div>
                  {/if}
                  <div class="advanced-group" data-fan-model-group>
                    <p class="eyebrow advanced-group-label">Performance</p>
                    {@render fanModelControls()}
                  </div>
                  <div class="advanced-group">
                    <p class="eyebrow advanced-group-label">Room (ACH)</p>
                    {@render roomControls()}
                  </div>
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Operating cost</p>
                    {@render costControls()}
                  </div>
                  {#if showHexGrillControls && settings.hexGrill}
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Honeycomb grill</p>
                    {#each tempestHexGrillControls as control}
                      <label class="field">
                        <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name={control.name}
                            min="0"
                            step={control.step}
                            inputmode="decimal"
                            value={settings[control.name]}
                            onchange={(event) => updateNumberSetting(control.name, event)}
                          />
                          <small>{control.suffix}</small>
                        </span>
                      </label>
                    {/each}
                    <label class="toggle-field">
                      <input
                        type="checkbox"
                        name="hexFullCellsOnly"
                        checked={settings.hexFullCellsOnly}
                        onchange={(event) => updateBooleanSetting("hexFullCellsOnly", event)}
                      />
                      <span>Full cells only {@render infoTip("info-hexFullCellsOnly", "Keep only whole honeycomb cells. Off (the default) lets cells at the rim be clipped to the round opening, so the grill fills more of the bore. Full is easier to fabricate, clipped allows higher CADR.")}</span>
                    </label>
                  </div>
                  {/if}
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Cord</p>
                    {#if settings.cordHoleDiameter > 0}
                      <label class="field">
                        <span>Power cord wall {@render infoTip("info-cordHoleWall", "Which face the fan power cables exit through. The 4-side tower routes it through the top plate, or through the bottom plate (into the feet standoff) when it has bottom fans or feet.")}</span>
                        {#if isFourFilterTower}
                          {#if showTowerBottomCord}
                            <select name="cordHoleWall" onchange={updateCordHoleWall}>
                              <option value="right" selected={settings.cordHoleWall !== "bottom"}>Top</option>
                              <option value="bottom" selected={settings.cordHoleWall === "bottom"}>Bottom</option>
                            </select>
                          {:else}
                            <select name="cordHoleWall" disabled>
                              <option value={settings.cordHoleWall} selected>Top</option>
                            </select>
                          {/if}
                        {:else}
                          <select name="cordHoleWall" onchange={updateCordHoleWall}>
                            {#each cordHoleWalls.filter((wall) => wall !== "none" && wall !== "bottom") as wall}
                              <option value={wall} selected={settings.cordHoleWall === wall}>{cordWallLabel(wall)}</option>
                            {/each}
                          </select>
                        {/if}
                      </label>
                      <label class="field">
                        <span>Cord position {@render infoTip("info-cordHoleSide", advancedControlInfo.cordHoleSide)}</span>
                        <select name="cordHoleSide" onchange={updateCordHoleSide}>
                          {#each cordHoleSides as side}
                            <option value={side} selected={settings.cordHoleSide === side}>{titleCase(side)}</option>
                          {/each}
                        </select>
                      </label>
                      <label class="field">
                        <span>Cord corner offset {@render infoTip("info-cordHoleCornerOffset", advancedControlInfo.cordHoleCornerOffset)}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name="cordHoleCornerOffset"
                            min="0"
                            step="1"
                            inputmode="numeric"
                            value={settings.cordHoleCornerOffset}
                            onchange={(event) => updateNumberSetting("cordHoleCornerOffset", event)}
                          />
                          <small>mm</small>
                        </span>
                      </label>
                    {/if}
                    <!-- Chunk-label deboss is parked for now: control hidden and the
                         setting defaults off. Flip SHOW_CHUNK_LABELS_CONTROL to bring it
                         back; the geometry code in printableKit/chunkLabelDeboss stays. -->
                    {#if SHOW_CHUNK_LABELS_CONTROL}
                      <fieldset class="fan-placement-field" data-tempest-chunk-labels>
                        <legend>Chunk labels {@render infoTip("info-chunkLabels", "Debosses a two-letter code on each piece so you can match the printed chunks when gluing. Only affects prints split into multiple pieces.")}</legend>
                        <div class="fan-placement-checks">
                          <label class="toggle-field">
                            <input
                              type="checkbox"
                              name="chunkLabels"
                              checked={settings.chunkLabels}
                              onchange={(event) => updateBooleanSetting("chunkLabels", event)}
                            />
                            <span>On</span>
                          </label>
                        </div>
                      </fieldset>
                    {/if}
                  </div>
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">3D Print</p>
                    <label class="field">
                      <span>Alignment pin size {@render infoTip("info-alignmentPinDiameter", "Diameter of the printed alignment-pin holes along each seam, for short lengths of 1.75 mm filament that key glued chunks together. Set to 0 for no pins. Maximum 2.5 mm.")}</span>
                      <span class="input-shell">
                        <input
                          type="number"
                          name="alignmentPinDiameter"
                          min="0"
                          max="2.5"
                          step="0.1"
                          inputmode="decimal"
                          value={settings.alignmentPinDiameter}
                          onchange={(event) => updateNumberSetting("alignmentPinDiameter", event)}
                        />
                        <small>mm</small>
                      </span>
                    </label>
                    <label class="field">
                      <span>Download format {@render infoTip("info-print-downloadFormat", "File downloaded by the export button. A 3MF ZIP (default) keeps part colors and units; an STL ZIP is the plainer mesh format every slicer reads. Both bundle one file per print chunk.")}</span>
                      <select name="printDownloadFormat" bind:value={printDownloadFormat}>
                        <option value="3mf">3MF (zip)</option>
                        <option value="stl">STL (zip)</option>
                      </select>
                    </label>
                  </div>
                </div>
              {/if}
            </section>
          {/if}


          {#if showAdvancedControls}
            <section class="control-section joint-tuning-section" data-generated-advanced-controls>
              <button
                type="button"
                class="advanced-accordion-toggle"
                aria-expanded={showLaserAdvanced}
                onclick={() => (showLaserAdvanced = !showLaserAdvanced)}
              >
                <span class="eyebrow">Advanced</span>
                <svg class="advanced-accordion-chevron" class:is-open={showLaserAdvanced} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 10l5 5 5-5z" /></svg>
              </button>
              {#if showLaserAdvanced}
                <div class="advanced-columns advanced-columns-flow">
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Fan counts</p>
                    {#each fanPlacementControls as control}
                      <label class="field compact-field">
                        <span>{control.label}{fanRowsUsed > 1 ? " per row" : ""} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "Exact number of fans on this wall. 'Auto' fills the wall with as many as fit.")}</span>
                        <select name={control.name} onchange={(event) => updateFanCountSetting(control.name, event)}>
                          <option value={automaticFanCount} selected={settings[control.name] === automaticFanCount}>Auto</option>
                          {#each fixedFanCountOptions as count}
                            <option value={count} selected={settings[control.name] === count}>{count === 0 ? "None" : String(count)}</option>
                          {/each}
                        </select>
                      </label>
                    {/each}
                    {#if laserBackFansSelected}
                      <label class="field compact-field">
                        <span>Back fans {@render infoTip("info-laserBackPlateFansCount", "Number of fans on the back plate. 'Auto' fills it with as many as fit; choose fewer if you prefer.")}</span>
                        <select name="backPlateFansCount" onchange={(event) => updateBackFanCount(event)}>
                          <option value={automaticFanCount} selected={settings.backPlateFans === automaticFanCount}>Auto</option>
                          {#each countOptionsUpTo(laserBackFanMax) as count}
                            <option value={count} selected={settings.backPlateFans === count}>{count === 0 ? "None" : String(count)}</option>
                          {/each}
                        </select>
                      </label>
                    {/if}
                  </div>
                  {#if isTwoFilterSandwich}
                    <div class="advanced-group" data-fan-chamber-group>
                      <p class="eyebrow advanced-group-label">Fan chamber</p>
                      <label class="field">
                        <span>Chamber width {@render infoTip("info-fanChamberDepth", "The gap between the two inside filter flanges, where the fans sit. Auto sizes it to the fan diameter. Increase it if your vibration-damping fan gaskets are a little larger than the fans. Leave blank for Auto; enter a value to set the exact width. Once it is wide enough for a second row of fans, a Fan rows menu appears here.")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name="fanChamberDepth"
                            min="1"
                            step="1"
                            inputmode="decimal"
                            value={fanChamberIsAuto ? "" : settings.fanChamberDepth}
                            placeholder={fanChamberIsAuto ? `Auto (${fanChamberAutoMm})` : ""}
                            onchange={updateFanChamberDepth}
                          />
                          <small>mm</small>
                        </span>
                      </label>
                      {@render fanRowsControl()}
                    </div>
                  {/if}
                  <div class="advanced-group" data-fan-model-group>
                    <p class="eyebrow advanced-group-label">Performance</p>
                    {@render fanModelControls()}
                  </div>
                  <div class="advanced-group">
                    <p class="eyebrow advanced-group-label">Room (ACH)</p>
                    {@render roomControls()}
                  </div>
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Operating cost</p>
                    {@render costControls()}
                  </div>
                  {#if fabricationMethod !== "hand-svg"}
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Frame</p>
                    {#each laserAdvancedFrameControls as control}
                      <label class="field">
                        <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name={control.name}
                            step={control.step}
                            inputmode="decimal"
                            value={settings[control.name]}
                            onchange={(event) => updateNumberSetting(control.name, event)}
                          />
                          <small>{control.suffix}</small>
                        </span>
                      </label>
                    {/each}
                  </div>
                  {/if}
                  {#if settings.hexGrill && fabricationMethod !== "hand-svg"}
                    <div class="advanced-group is-two-col">
                      <p class="eyebrow advanced-group-label">Honeycomb grill</p>
                      {#each tempestHexGrillControls as control}
                        <label class="field">
                          <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                          <span class="input-shell">
                            <input
                              type="number"
                              name={control.name}
                              min="0"
                              step={control.step}
                              inputmode="decimal"
                              value={settings[control.name]}
                              onchange={(event) => updateNumberSetting(control.name, event)}
                            />
                            <small>{control.suffix}</small>
                          </span>
                        </label>
                      {/each}
                      <label class="toggle-field">
                        <input
                          type="checkbox"
                          name="hexFullCellsOnly"
                          checked={settings.hexFullCellsOnly}
                          onchange={(event) => updateBooleanSetting("hexFullCellsOnly", event)}
                        />
                        <span>Full cells only {@render infoTip("info-laser-hexFullCellsOnly", "Keep only whole honeycomb cells. Off (the default) lets cells at the rim be clipped to the round opening, so the grill fills more of the bore. Full is easier to fabricate, clipped allows higher CADR.")}</span>
                      </label>
                    </div>
                  {/if}
                  {#if fabricationMethod !== "hand-svg"}
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Finger joints</p>
                    {#each laserFingerJointControls as control}
                      <label class="field">
                        <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name={control.name}
                            step={control.step}
                            inputmode="decimal"
                            value={settings[control.name]}
                            onchange={(event) => updateNumberSetting(control.name, event)}
                          />
                          <small>{control.suffix}</small>
                        </span>
                      </label>
                    {/each}
                  </div>
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Dovetails</p>
                    {#each laserDovetailControls as control}
                      <label class="field">
                        <span>{control.label} {@render infoTip(`info-${control.name}`, advancedControlInfo[control.name] ?? "")}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name={control.name}
                            step={control.step}
                            inputmode="decimal"
                            value={settings[control.name]}
                            onchange={(event) => updateNumberSetting(control.name, event)}
                          />
                          <small>{control.suffix}</small>
                        </span>
                      </label>
                    {/each}
                  </div>
                  {/if}
                  {#if settings.cordHoleDiameter > 0}
                  <div class="advanced-group is-two-col">
                    <p class="eyebrow advanced-group-label">Cord pass-through</p>
                      <label class="field">
                        <span>Power cord wall {@render infoTip("info-laser-cordHoleWall", "Selects which wall the hole the power jack or power cable is set. The 4-side tower routes it through the top-plate.")}</span>
                        <select name="cordHoleWall" onchange={updateCordHoleWall}>
                          {#each cordHoleWalls.filter((wall) => wall !== "none") as wall}
                            <option value={wall} selected={settings.cordHoleWall === wall}>{cordWallLabel(wall)}</option>
                          {/each}
                        </select>
                      </label>
                      <label class="field">
                        <span>Cord position {@render infoTip("info-laser-cordHoleSide", advancedControlInfo.cordHoleSide)}</span>
                        <select name="cordHoleSide" onchange={updateCordHoleSide}>
                          {#each cordHoleSides as side}
                            <option value={side} selected={settings.cordHoleSide === side}>{titleCase(side)}</option>
                          {/each}
                        </select>
                      </label>
                      <label class="field">
                        <span>Cord corner offset {@render infoTip("info-laser-cordHoleCornerOffset", advancedControlInfo.cordHoleCornerOffset)}</span>
                        <span class="input-shell">
                          <input
                            type="number"
                            name="cordHoleCornerOffset"
                            min="0"
                            step="1"
                            inputmode="numeric"
                            value={settings.cordHoleCornerOffset}
                            onchange={(event) => updateNumberSetting("cordHoleCornerOffset", event)}
                          />
                          <small>mm</small>
                        </span>
                      </label>
                  </div>
                  {/if}
                  <div class="advanced-group">
                    <p class="eyebrow advanced-group-label">Drawing output</p>
                    <label class="toggle-field">
                      <input
                        type="checkbox"
                        name="labels"
                        checked={settings.labels}
                        onchange={(event) => updateBooleanSetting("labels", event)}
                      />
                      <span>Engrave part labels {@render infoTip("info-labels", "Etches each part's name onto the cut sheet so you can tell the pieces apart when assembling.")}</span>
                    </label>
                    <label class="field">
                      <span>Reference scale {@render infoTip("info-referenceScale", "Length of a reference ruler drawn on the sheet so you can confirm your cut/export is at 1:1 scale.")}</span>
                      <span class="input-shell">
                        <input
                          type="number"
                          name="referenceScale"
                          step="1"
                          inputmode="decimal"
                          value={settings.referenceScale}
                          onchange={(event) => updateNumberSetting("referenceScale", event)}
                        />
                        <small>mm</small>
                      </span>
                    </label>
                  </div>
                  <div class="advanced-group">
                    <p class="eyebrow advanced-group-label">Download</p>
                    <label class="field">
                      <span>Download format {@render infoTip("info-laser-downloadFormat", "File downloaded by the export button. SVG (default) is the vector cut sheet; DXF is the CAD interchange format most laser software imports.")}</span>
                      <select name="laserDownloadFormat" bind:value={laserDownloadFormat}>
                        <option value="svg">SVG</option>
                        <option value="dxf">DXF</option>
                      </select>
                    </label>
                  </div>
                </div>
              {/if}
            </section>
          {/if}

          <section class="control-section parts-list-section">
            <div class="parts-list-card" id="partsList">
              <div class="parts-list-heading">
                <strong>What you need</strong>
                <span>{fabricationMethod === "print-3mf" ? "Print and assemble" : "Cut and build"}</span>
              </div>
              <ul>
                {#each partsItems as item}
                  <li class="parts-list-row">
                    <div>
                      <small>{item.category}</small>
                      <strong>{item.label}</strong>
                      {#if item.detailSegments !== undefined}
                        <span>
                          {#each item.detailSegments as segment}
                            {#if typeof segment === "string"}{segment}{:else}<a
                                href={segment.url}
                                target="_blank"
                                rel="noreferrer">{segment.text}</a>{/if}
                          {/each}
                        </span>
                      {:else}
                        <span>{item.detail}</span>
                      {/if}
                    </div>
                    {#if item.url !== undefined}
                      <a href={item.url} target="_blank" rel="noreferrer">Open</a>
                    {/if}
                  </li>
                {/each}
              </ul>
            </div>
          </section>

        </div>

        <!-- #######################################
        Tools
        ####################################### -->

        <section class="guides-card" aria-label="Tools">
          <strong>Tools</strong>
          <ul>
            <li>
              <a href="ach-calculator.html" target="_blank" rel="noopener">
                Measure room ventilation (ACH)
              </a>
            </li>
            <li>
              <a href="cadr-calculator.html" target="_blank" rel="noopener">
                Measure a filter box's CADR
              </a>
            </li>
            <li>
              <a href="/fan-gauge/" target="_blank" rel="noopener">
                Test a PC fan's pressure and flow (P-Q)
              </a>
            </li>
          </ul>
        </section>

        <!-- #######################################
        Guides
        ####################################### -->

        <section class="guides-card" aria-label="Guides">
          <strong>Guides</strong>
          <ul>
            <li>
              <a href="https://itsairborne.com/choosing-a-pc-fan-for-an-air-purifier-the-only-fans-guide-feaf497af20c" target="_blank" rel="noreferrer">
                Choosing a PC fan for an air purifier
              </a>
            </li>
            <li>
              <a href="https://itsairborne.com/untangling-the-electronics-in-a-pc-fan-air-purifier-33f36b5834e1" target="_blank" rel="noreferrer">
                Untangling the electronics in a PC fan air purifier
              </a>
            </li>
            <li>
              <a href="https://itsairborne.com/building-a-pc-fan-corsi-rosenthal-box-68e7cd1ca570" target="_blank" rel="noreferrer">
                Building a PC-fan box purifier
              </a>
            </li>
            <li>
              <a href="https://itsairborne.com/pc-fan-corsi-rosenthal-guide-a611dabf7e0c" target="_blank" rel="noreferrer">
                PC-fan purifier guide
              </a>
            </li>
          </ul>
        </section>
      </aside>
    </section>
  </section>

  <!-- #######################################
  Mobile Actions
  ####################################### -->

  <nav class="mobile-action-bar" aria-label="Export actions">
    <button class="ghost-button" type="button" onclick={() => void copyUrl("copy-mobile")}>
      {copyMobileButtonText}
    </button>
    <button class="primary-button" type="button" data-export-primary onclick={() => exportDrawing("export-mobile")}>
      {exportMobileButtonText}
    </button>
  </nav>

  <!-- #######################################
  Footer
  ####################################### -->

  <footer class="app-footer">
    <a
      class="cc-badge"
      href="https://creativecommons.org/licenses/by-sa/4.0/"
      target="_blank"
      rel="license noopener"
    >
      <img src="help/by-sa.png" alt="Creative Commons Attribution-ShareAlike 4.0" width="88" height="31" />
    </a>
    <p>
      The Nukit FilterBoxBuilder software is licensed under
      <a href="https://www.gnu.org/licenses/gpl-3.0.html" target="_blank" rel="license noopener">GPL-3.0</a>;
      the designs and files it produces are licensed under
      <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="license noopener">CC BY-SA 4.0</a>.
      Use, share, and adapt the designs freely, including commercially, with credit to Nukit and the same license on derivatives.
      <a href="help.html#license" target="_blank" rel="noopener">More.</a>
    </p>
    <p>
      The laser-cut box geometry is adapted from
      <a href="https://github.com/florianfesti/boxes" target="_blank" rel="noopener">Boxes.py</a>
      by Florian Festi.
    </p>
    <p>
      The CADR, noise, and power estimates are calibrated against in-room measurements published by
      <a href="https://housefresh.com" target="_blank" rel="noopener">HouseFresh</a>.
    </p>
    <p><a href="privacy.html" target="_blank" rel="noopener">Privacy policy</a></p>
  </footer>
</main>
