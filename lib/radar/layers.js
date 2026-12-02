// Builds the deck.gl layer stack for one frame.

import { MODELS, ICONS, ICON_PIXELS } from './models.js';
import { ACCENT, SELECTED_COLOR } from './colors.js';

import {
  PolygonLayer,
  PathLayer,
  LineLayer,
  ScatterplotLayer,
  IconLayer,
  TextLayer,
} from '@deck.gl/layers';
import { SimpleMeshLayer, ScenegraphLayer } from '@deck.gl/mesh-layers';

// AMVLab model: +X nose, +Y up. Existing procedural meshes are +X nose, +Z up.
const A320_MODEL = '/aircraft/A320.glb';
const A320_SCALE = 1; // Adjust after checking the GLB's dimensions.
const A320_YAW_OFFSET = 0;
const A320_ROLL_OFFSET = 90;

const FONT = '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace';
const ON_TOP = { depthWriteEnabled: false, depthCompare: 'always' };
const HALO = [8, 9, 11, 170];
const BODY = [232, 233, 235];
const STALE_BODY = [232, 233, 235, 110];
const SELECTED_BODY = [255, 241, 212]; // warm white: the ring and label carry the selection

const alpha = (color, a) => [color[0], color[1], color[2], a];

// Ground shadows: each model squashed flat onto the ground (scale 0 on its up axis) under the sun
// direction. All of a shadow's fragments then sit at the same depth, so with a strict depth test
// overlapping parts (wing over fuselage) darken once, not twice. No lighting: plain translucent black.
const SHADOW_PARAMS = { depthWriteEnabled: true, depthCompare: 'less' };
const SHADOW_MATERIAL = { ambient: 1, diffuse: 0, shininess: 1, specularColor: [0, 0, 0] };

function colorFor(a, selectedHex) {
  if (a.hex === selectedHex) return SELECTED_COLOR;
  return a.stale ? alpha(a.color, 110) : a.color;
}

/**
 * @param {object} s
 * @param {boolean} s.is3d
 * @param {Array} s.aircraft visible aircraft (render state already updated)
 * @param {object} s.selected selected aircraft or null
 * @param {string} s.hoveredHex
 * @param {object} s.settings { labels, trails, stems }
 * @param {Array} s.ring search-area ring [[lon, lat], ...]
 * @param {object} s.sizeScale per model kind
 * @param {number} s.zoom
 * @param {number} s.frame changes every frame (position update trigger)
 * @param {number} s.trailFrame changes when trails were rebuilt
 * @param {object} s.history full flight path { segments, version } or null
 */
export function buildLayers(s) {
  const { is3d, aircraft, selected, hoveredHex, settings, frame, trailFrame } =
    s;
  const selectedHex = selected?.hex;
  const flying = aircraft.filter((a) => a.kind !== 'ground');
  const ground = aircraft.filter((a) => a.kind === 'ground');
  const layers = [];

  // Search area
  layers.push(
    new PolygonLayer({
      id: 'search-area',
      data: [{ ring: s.ring }],
      getPolygon: (d) => d.ring,
      getFillColor: alpha(ACCENT, 6),
      stroked: true,
      getLineColor: alpha(ACCENT, 110),
      lineWidthUnits: 'pixels',
      getLineWidth: 1,
      updateTriggers: { getPolygon: s.ring },
    }),
  );

  // Trails
  if (settings.trails) {
    layers.push(
      new PathLayer({
        id: 'trails',
        data: flying.filter(
          (a) => a.hex !== selectedHex && a.trailPath?.length > 1,
        ),
        getPath: (a) => a.trailPath,
        getColor: (a) => alpha(a.color, 85),
        getWidth: 1.5,
        widthUnits: 'pixels',
        jointRounded: true,
        capRounded: true,
        updateTriggers: { getPath: trailFrame, getColor: trailFrame },
      }),
    );
  }

  // Full flight path from a search or "Path"
  const history = s.history;
  if (history?.segments.length) {
    const start = history.segments[0].from;
    layers.push(
      new LineLayer({
        id: 'history-path',
        data: history.segments,
        getSourcePosition: (d) => d.from,
        getTargetPosition: (d) => d.to,
        getColor: (d) => d.color,
        getWidth: 2.5,
        widthUnits: 'pixels',
        updateTriggers: {
          getSourcePosition: history.version,
          getTargetPosition: history.version,
          getColor: history.version,
        },
      }),
      new ScatterplotLayer({
        id: 'history-start',
        data: [start],
        getPosition: (d) => d,
        getRadius: 4.5,
        radiusUnits: 'pixels',
        getFillColor: [18, 19, 21, 235],
        stroked: true,
        getLineColor: alpha(ACCENT, 255),
        lineWidthUnits: 'pixels',
        getLineWidth: 2,
        updateTriggers: { getPosition: history.version },
      }),
    );
  }

  if (selected?.trailSegments?.length) {
    layers.push(
      new LineLayer({
        id: 'selected-trail',
        data: selected.trailSegments,
        getSourcePosition: (d) => d.from,
        getTargetPosition: (d) => d.to,
        getColor: (d) => d.color,
        getWidth: 3,
        widthUnits: 'pixels',
        updateTriggers: {
          getSourcePosition: trailFrame,
          getTargetPosition: trailFrame,
          getColor: trailFrame,
        },
      }),
    );
  }

  // Ground vehicles: small squares in both views
  if (ground.length) {
    layers.push(
      new IconLayer({
        id: 'ground-vehicles',
        data: ground,
        billboard: false,
        getIcon: () => ICONS.ground,
        getPosition: (a) => a.groundPosition,
        getSize: ICON_PIXELS.ground,
        getAngle: (a) => -a.heading,
        getColor: (a) =>
          a.hex === selectedHex ? alpha(ACCENT, 255) : [170, 176, 190, 220],
        sizeUnits: 'pixels',
        pickable: true,
        updateTriggers: {
          getPosition: frame,
          getAngle: frame,
          getColor: selectedHex,
        },
      }),
    );
  }

  if (is3d) {
    layers.push(...aircraft3d(s, flying, selectedHex));
  } else {
    layers.push(...aircraft2d(flying, selectedHex, frame));
  }

  // Selection ring
  if (selected) {
    layers.push(
      new ScatterplotLayer({
        id: 'selection',
        data: [selected],
        getPosition: (a) =>
          is3d && a.kind !== 'ground' ? a.modelPosition : a.groundPosition,
        getRadius: is3d ? 28 : 21,
        radiusUnits: 'pixels',
        billboard: true,
        stroked: true,
        filled: false,
        getLineColor: alpha(ACCENT, 235),
        lineWidthUnits: 'pixels',
        getLineWidth: 1.5,
        parameters: ON_TOP,
        updateTriggers: { getPosition: frame },
      }),
    );
  }

  // Labels
  if (settings.labels || selected || hoveredHex) {
    const showAll = settings.labels && (s.zoom >= 8.5 || flying.length <= 40);
    const labelled = aircraft.filter(
      (a) =>
        a.hex === selectedHex ||
        a.hex === hoveredHex ||
        (showAll && a.kind !== 'ground'),
    );
    layers.push(
      new TextLayer({
        id: 'labels',
        data: labelled,
        getText: (a) => a.label,
        getPosition: (a) =>
          is3d && a.kind !== 'ground' ? a.modelPosition : a.groundPosition,
        getPixelOffset: is3d ? [0, -30] : [0, 24],
        getSize: (a) => (a.hex === selectedHex ? 13 : 11),
        getColor: (a) =>
          a.hex === selectedHex ? [22, 18, 10, 255] : [232, 230, 225, 235],
        background: true,
        getBackgroundColor: (a) =>
          a.hex === selectedHex ? alpha(ACCENT, 245) : [18, 19, 21, 205],
        backgroundPadding: [5, 2, 5, 2],
        fontFamily: FONT,
        fontWeight: 500,
        characterSet: 'auto',
        parameters: ON_TOP,
        updateTriggers: {
          getPosition: frame,
          getSize: selectedHex,
          getColor: selectedHex,
          getBackgroundColor: selectedHex,
        },
      }),
    );
  }

  return layers;
}

function aircraft2d(flying, selectedHex, frame) {
  const size = (a) => ICON_PIXELS[a.kind] * a.scale;
  const common = {
    data: flying,
    billboard: false,
    getIcon: (a) => ICONS[a.kind],
    getPosition: (a) => a.groundPosition,
    getAngle: (a) => -a.heading,
    sizeUnits: 'pixels',
  };

  return [
    new IconLayer({
      ...common,
      id: 'aircraft-halo',
      getSize: (a) => size(a) + 6,
      getColor: HALO,
      updateTriggers: { getPosition: frame, getAngle: frame },
    }),
    new IconLayer({
      ...common,
      id: 'aircraft-icons',
      getSize: size,
      getColor: (a) => colorFor(a, selectedHex),
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 255, 255, 120],
      updateTriggers: {
        getPosition: frame,
        getAngle: frame,
        getColor: [frame, selectedHex],
      },
    }),
  ];
}

function shadowLayers(flying, sizeScale, frame) {
  const layers = [];
  for (const kind of ['jet', 'light', 'heli']) {
    const data = flying.filter((a) => a.kind === kind && a.shadowColor[3] > 0);
    if (!data.length) continue;
    const common = {
      data,
      getPosition: (a) => a.shadowPosition,
      getColor: (a) => a.shadowColor,
      pickable: false,
      parameters: SHADOW_PARAMS,
      updateTriggers: { getPosition: frame, getOrientation: frame, getColor: frame },
    };
    if (kind === 'jet') {
      // GLB is +Y up: flatten Y, then stand it the same way as the model (yaw only).
      layers.push(
        new ScenegraphLayer({
          ...common,
          id: 'shadows-jet',
          scenegraph: A320_MODEL,
          sizeScale: sizeScale.jet * A320_SCALE,
          getOrientation: (a) => [0, 90 - a.heading + A320_YAW_OFFSET, A320_ROLL_OFFSET],
          getScale: (a) => [a.scale, 0, a.scale],
          _lighting: 'flat',
        }),
      );
    } else {
      // Procedural meshes are +Z up. The body includes the wings; the livery adds only thin parts.
      layers.push(
        new SimpleMeshLayer({
          ...common,
          id: `shadows-${kind}`,
          mesh: MODELS[kind].body,
          sizeScale: sizeScale[kind],
          getOrientation: (a) => [0, 90 - a.heading, 0],
          getScale: (a) => [a.scale, a.scale, 0],
          material: SHADOW_MATERIAL,
        }),
      );
    }
  }
  return layers;
}

function aircraft3d(s, flying, selectedHex) {
  const { frame, settings, sizeScale } = s;
  const layers = shadowLayers(flying, sizeScale, frame);
  const airborne = flying.filter((a) => !a.onGround);

  if (settings.stems && airborne.length) {
    layers.push(
      new LineLayer({
        id: 'altitude-stems',
        data: airborne,
        getSourcePosition: (a) => a.groundPosition,
        getTargetPosition: (a) => a.position,
        getColor: (a) => alpha(a.color, a.hex === selectedHex ? 200 : 70),
        getWidth: (a) => (a.hex === selectedHex ? 2 : 1),
        widthUnits: 'pixels',
        updateTriggers: {
          getSourcePosition: frame,
          getTargetPosition: frame,
          getColor: selectedHex,
          getWidth: selectedHex,
        },
      }),
      new ScatterplotLayer({
        id: 'ground-shadows',
        data: airborne,
        getPosition: (a) => a.groundPosition,
        getRadius: 2.5,
        radiusUnits: 'pixels',
        getFillColor: (a) => alpha(a.color, 150),
        updateTriggers: { getPosition: frame },
      }),
    );
  }

  const material = {
    ambient: 0.42,
    diffuse: 0.62,
    shininess: 48,
    specularColor: [80, 80, 80],
  };
  for (const kind of ['jet', 'light', 'heli']) {
    const data = flying.filter((a) => a.kind === kind);
    if (!data.length) continue;

    // Shared live aircraft transforms. One instance per aircraft in data.
    const common = {
      data,
      sizeScale: sizeScale[kind],
      getPosition: (a) => a.modelPosition,
      getOrientation: (a) => a.orientation,
      getScale: (a) => [a.scale, a.scale, a.scale],
      pickable: true,
      updateTriggers: {
        getPosition: frame,
        getOrientation: frame,
        getScale: s.trailFrame,
      },
    };

    // NEW: render every aircraft classified as a jet using the same GLB.
    if (kind === 'jet') {
      layers.push(
        new ScenegraphLayer({
          ...common,
          id: 'models-jet-amv-a320',
          scenegraph: A320_MODEL,
          sizeScale: sizeScale[kind] * A320_SCALE,
          //   getOrientation: (a) => [0, 90 - a.heading, 90],

          getOrientation: (a) => [
            a.orientation[0],
            a.orientation[1] + A320_YAW_OFFSET,
            a.orientation[2] + A320_ROLL_OFFSET,
          ],
          getColor: [255, 255, 255, 255],
          _lighting: 'pbr',
          onError: (error) => {
            console.error('AMVLab A320 failed to load/render:', error);
          },
        }),
      );
      continue; // Skip the old jet body and livery meshes.
    }

    // EXISTING: light aircraft and helicopters retain their procedural meshes.
    layers.push(
      new SimpleMeshLayer({
        ...common,
        material,
        id: `models-${kind}-body`,
        mesh: MODELS[kind].body,
        getColor: (a) =>
          a.hex === selectedHex ? SELECTED_BODY : a.stale ? STALE_BODY : BODY,
        autoHighlight: true,
        highlightColor: [255, 255, 255, 70],
        updateTriggers: {
          ...common.updateTriggers,
          getColor: [s.trailFrame, selectedHex],
        },
      }),
      new SimpleMeshLayer({
        ...common,
        material,
        id: `models-${kind}-livery`,
        mesh: MODELS[kind].livery,
        getColor: (a) => (a.stale ? alpha(a.color, 110) : a.color),
        updateTriggers: { ...common.updateTriggers, getColor: s.trailFrame },
      }),
    );
  }

  return layers;
}
