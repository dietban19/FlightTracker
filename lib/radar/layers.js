// Builds the deck.gl layer stack for one frame.

import { MODELS, ICONS, ICON_PIXELS } from "./models.js";
import { alignAircraftScene } from "./aircraft-assets.js";
import { ACCENT, SELECTED_COLOR } from "./colors.js";

import { PolygonLayer, PathLayer, LineLayer, ScatterplotLayer, IconLayer, TextLayer } from "@deck.gl/layers";
import { ScenegraphLayer, SimpleMeshLayer } from "@deck.gl/mesh-layers";

const FONT = '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace';
const ON_TOP = { depthWriteEnabled: false, depthCompare: "always" };
const HALO = [8, 9, 11, 170];
const BODY = [232, 233, 235];
const STALE_BODY = [232, 233, 235, 110];
const SELECTED_BODY = [255, 241, 212]; // warm white: the ring and label carry the selection

const alpha = (color, a) => [color[0], color[1], color[2], a];

function colorFor(a, selectedHex) {
    if (a.hex === selectedHex) return SELECTED_COLOR;
    return a.stale ? alpha(a.color, 110) : a.color;
}

/**
 * @param {object} s
 * @param {boolean} s.is3d
 * @param {Array}   s.aircraft      visible aircraft (render state already updated)
 * @param {object}  s.selected      selected aircraft or null
 * @param {string}  s.hoveredHex
 * @param {object}  s.settings      { labels, trails, stems }
 * @param {Array}   s.ring          search-area ring [[lon, lat], ...]
 * @param {object}  s.sizeScale     per model kind
 * @param {Map}     s.aircraftAssets optional GLB layers and their load state
 * @param {number}  s.zoom
 * @param {number}  s.frame         changes every frame (position update trigger)
 * @param {number}  s.trailFrame    changes when trails were rebuilt
 */
export function buildLayers(s) {
    const { is3d, aircraft, selected, hoveredHex, settings, frame, trailFrame } = s;
    const selectedHex = selected?.hex;
    const flying = aircraft.filter((a) => a.kind !== "ground");
    const ground = aircraft.filter((a) => a.kind === "ground");
    const layers = [];

    // Search area
    layers.push(
        new PolygonLayer({
            id: "search-area",
            data: [{ ring: s.ring }],
            getPolygon: (d) => d.ring,
            getFillColor: alpha(ACCENT, 6),
            stroked: true,
            getLineColor: alpha(ACCENT, 110),
            lineWidthUnits: "pixels",
            getLineWidth: 1,
            updateTriggers: { getPolygon: s.ring }
        })
    );

    // Trails
    if (settings.trails) {
        layers.push(
            new PathLayer({
                id: "trails",
                data: flying.filter((a) => a.hex !== selectedHex && a.trailPath?.length > 1),
                getPath: (a) => a.trailPath,
                getColor: (a) => alpha(a.color, 85),
                getWidth: 1.5,
                widthUnits: "pixels",
                jointRounded: true,
                capRounded: true,
                updateTriggers: { getPath: trailFrame, getColor: trailFrame }
            })
        );
    }

    if (selected?.trailSegments?.length) {
        layers.push(
            new LineLayer({
                id: "selected-trail",
                data: selected.trailSegments,
                getSourcePosition: (d) => d.from,
                getTargetPosition: (d) => d.to,
                getColor: (d) => d.color,
                getWidth: 3,
                widthUnits: "pixels",
                updateTriggers: { getSourcePosition: trailFrame, getTargetPosition: trailFrame, getColor: trailFrame }
            })
        );
    }

    // Ground vehicles: small squares in both views
    if (ground.length) {
        layers.push(
            new IconLayer({
                id: "ground-vehicles",
                data: ground,
                billboard: false,
                getIcon: () => ICONS.ground,
                getPosition: (a) => a.groundPosition,
                getSize: ICON_PIXELS.ground,
                getAngle: (a) => -a.heading,
                getColor: (a) => (a.hex === selectedHex ? alpha(ACCENT, 255) : [170, 176, 190, 220]),
                sizeUnits: "pixels",
                pickable: true,
                updateTriggers: { getPosition: frame, getAngle: frame, getColor: selectedHex }
            })
        );
    }

    if (is3d) {
        layers.push(...aircraft3d(s, flying, selectedHex));
    } else {
        layers.push(...aircraft2d(flying, selectedHex, frame));
    }
    layers.push(...aircraftAssetLayers(s, selectedHex));

    // Selection ring
    if (selected) {
        layers.push(
            new ScatterplotLayer({
                id: "selection",
                data: [selected],
                getPosition: (a) => (is3d && a.kind !== "ground" ? a.modelPosition : a.groundPosition),
                getRadius: is3d ? 28 : 21,
                radiusUnits: "pixels",
                billboard: true,
                stroked: true,
                filled: false,
                getLineColor: alpha(ACCENT, 235),
                lineWidthUnits: "pixels",
                getLineWidth: 1.5,
                parameters: ON_TOP,
                updateTriggers: { getPosition: frame }
            })
        );
    }

    // Labels
    if (settings.labels || selected || hoveredHex) {
        const showAll = settings.labels && (s.zoom >= 8.5 || flying.length <= 40);
        const labelled = aircraft.filter((a) => a.hex === selectedHex || a.hex === hoveredHex || (showAll && a.kind !== "ground"));
        layers.push(
            new TextLayer({
                id: "labels",
                data: labelled,
                getText: (a) => a.label,
                getPosition: (a) => (is3d && a.kind !== "ground" ? a.modelPosition : a.groundPosition),
                getPixelOffset: is3d ? [0, -30] : [0, 24],
                getSize: (a) => (a.hex === selectedHex ? 13 : 11),
                getColor: (a) => (a.hex === selectedHex ? [22, 18, 10, 255] : [232, 230, 225, 235]),
                background: true,
                getBackgroundColor: (a) => (a.hex === selectedHex ? alpha(ACCENT, 245) : [18, 19, 21, 205]),
                backgroundPadding: [5, 2, 5, 2],
                fontFamily: FONT,
                fontWeight: 500,
                characterSet: "auto",
                parameters: ON_TOP,
                updateTriggers: { getPosition: frame, getSize: selectedHex, getColor: selectedHex, getBackgroundColor: selectedHex }
            })
        );
    }

    return layers;
}

function aircraft2d(flying, selectedHex, frame) {
    const size = (a) => ICON_PIXELS[a.kind] * a.scale;
    const common = {
        data: flying,
        billboard: false,             // lie flat on the map so headings stay true when the map rotates
        getIcon: (a) => ICONS[a.kind],
        getPosition: (a) => a.groundPosition,
        getAngle: (a) => -a.heading,  // deck.gl angles are counter-clockwise
        sizeUnits: "pixels"
    };

    return [
        new IconLayer({
            ...common,
            id: "aircraft-halo",
            getSize: (a) => size(a) + 6,
            getColor: HALO,
            updateTriggers: { getPosition: frame, getAngle: frame }
        }),
        new IconLayer({
            ...common,
            id: "aircraft-icons",
            getSize: size,
            getColor: (a) => colorFor(a, selectedHex),
            pickable: true,
            autoHighlight: true,
            highlightColor: [255, 255, 255, 120],
            updateTriggers: { getPosition: frame, getAngle: frame, getColor: [frame, selectedHex] }
        })
    ];
}

function aircraft3d(s, flying, selectedHex) {
    const { frame, settings, sizeScale } = s;
    const layers = [];
    const airborne = flying.filter((a) => !a.onGround);

    if (settings.stems && airborne.length) {
        layers.push(
            new LineLayer({
                id: "altitude-stems",
                data: airborne,
                getSourcePosition: (a) => a.groundPosition,
                getTargetPosition: (a) => a.position,
                getColor: (a) => alpha(a.color, a.hex === selectedHex ? 200 : 70),
                getWidth: (a) => (a.hex === selectedHex ? 2 : 1),
                widthUnits: "pixels",
                updateTriggers: { getSourcePosition: frame, getTargetPosition: frame, getColor: selectedHex, getWidth: selectedHex }
            }),
            new ScatterplotLayer({
                id: "ground-shadows",
                data: airborne,
                getPosition: (a) => a.groundPosition,
                getRadius: 2.5,
                radiusUnits: "pixels",
                getFillColor: (a) => alpha(a.color, 150),
                updateTriggers: { getPosition: frame }
            })
        );
    }

    const usingAssets = new Set();
    for (const asset of s.aircraftAssets.values()) {
        if (asset.status === "ready") for (const aircraft of asset.aircraft) usingAssets.add(aircraft);
    }
    const material = { ambient: 0.48, diffuse: 0.58, shininess: 56, specularColor: [39, 43, 48] };
    for (const kind of ["jet", "light", "heli"]) {
        const data = flying.filter((a) => a.kind === kind && !usingAssets.has(a));
        if (!data.length) continue;
        const common = {
            data,
            sizeScale: sizeScale[kind],
            getPosition: (a) => a.modelPosition,
            getOrientation: (a) => a.orientation,
            getScale: (a) => [a.scale, a.scale, a.scale],
            material,
            pickable: true,
            updateTriggers: { getPosition: frame, getOrientation: frame, getScale: s.trailFrame }
        };
        layers.push(
            new SimpleMeshLayer({
                ...common,
                id: `models-${kind}-body`,
                mesh: MODELS[kind].body,
                getColor: (a) => (a.hex === selectedHex ? SELECTED_BODY : a.stale ? STALE_BODY : BODY),
                autoHighlight: true,
                highlightColor: [255, 255, 255, 70],
                updateTriggers: { ...common.updateTriggers, getColor: [s.trailFrame, selectedHex] }
            }),
            new SimpleMeshLayer({
                ...common,
                id: `models-${kind}-livery`,
                mesh: MODELS[kind].livery,
                getColor: (a) => (a.stale ? alpha(a.color, 110) : a.color),
                updateTriggers: { ...common.updateTriggers, getColor: s.trailFrame }
            })
        );
    }

    return layers;
}

function aircraftAssetLayers({ aircraftAssets, frame, trailFrame }, selectedHex) {
    const layers = [];
    for (const [type, asset] of aircraftAssets) {
        if (asset.status === "failed") continue;
        // Keep loaded layers around when changing views or when an aircraft leaves the area.
        layers.push(new ScenegraphLayer({
            id: `aircraft-asset-${type}`,
            data: asset.aircraft,
            visible: asset.aircraft.length > 0,
            scenegraph: `/models/${asset.file}`,
            getScene: (gltf) => alignAircraftScene(gltf, asset),
            _lighting: "flat", // The textures already include shading and stay readable at map scale.
            sizeScale: asset.sizeScale,
            getPosition: (a) => a.modelPosition,
            getOrientation: (a) => a.orientation,
            getColor: (a) => (a.hex === selectedHex ? SELECTED_BODY : a.stale ? STALE_BODY : [255, 255, 255]),
            pickable: true,
            autoHighlight: true,
            highlightColor: [255, 255, 255, 70],
            onFirstDraw: () => { if (asset.status === "loading") asset.status = "ready"; },
            onError: () => {
                asset.status = "failed";
                return true;
            },
            updateTriggers: { getPosition: frame, getOrientation: frame, getColor: [trailFrame, selectedHex] }
        }));
    }
    return layers;
}
