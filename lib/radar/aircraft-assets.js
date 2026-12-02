// Source GLBs use Y-up. The radar's aircraft frame is nose +X and up +Z.
import { load } from "@loaders.gl/core";
import { GLTFLoader } from "@loaders.gl/gltf";

function airframe(file, kind, types, { length, centerX, centerZ, minY, scale = 1, noseAlongX = true }) {
    const s = scale;
    // Values are measured in the full source scene, after the authoring transforms.
    const matrix = noseAlongX
        ? [s, 0, 0, 0, 0, 0, s, 0, 0, -s, 0, 0, -centerX * s, centerZ * s, 0, 1]
        : [0, -s, 0, 0, 0, 0, s, 0, -s, 0, 0, 0, centerZ * s, centerX * s, 0, 1];
    return { file, kind, types, length: length * scale, lift: -minY * scale, matrix };
}

const AIRFRAMES = [
    airframe("A320_nologo", "jet", ["A320", "A20N"], { length: 37.681, centerX: -3.056, centerZ: -0.038, minY: -2.821 }),
    airframe("A350_nologo", "jet", ["A350", "A359", "A35K"], { length: 67.412, centerX: 0, centerZ: 0.028, minY: -4.072 }),
    // The upstream A380 is about 2.42 times life size.
    airframe("A380_nologo", "jet", ["A380", "A388"], { length: 175.951, centerX: -9.549, centerZ: 0, minY: -9.15, scale: 72.72 / 175.951 }),
    airframe("B737_nologo", "jet", ["B736", "B737", "B738", "B739", "B37M", "B38M", "B39M", "B3XM"],
        { length: 37.872, centerX: -0.689, centerZ: 0.002, minY: -2.692 }),
    airframe("B787_nologo", "jet", ["B787", "B788", "B789", "B78X"], { length: 56.582, centerX: -2.499, centerZ: -0.001, minY: -4.388 }),
    airframe("PA28", "light", ["PA28", "P28A", "P28B", "P28R", "P28T", "P28U"],
        { length: 7.154, centerX: -0.125, centerZ: 1.034, minY: -0.033, noseAlongX: false }),
    airframe("EC135", "heli", ["EC35", "EC135", "H135"],
        { length: 11.835, centerX: -0.071, centerZ: 1.943, minY: -0.077, noseAlongX: false })
];

const byType = new Map(AIRFRAMES.flatMap(model => model.types.map(type => [type, model])));

// The render loop draws the existing procedural mesh until the asset is decoded.
export class AircraftAssetCache {
    entries = new Map();

    get(type, now) {
        const model = byType.get(typeof type === "string" ? type.trim().toUpperCase() : "");
        if (!model) return null;
        const cached = this.entries.get(model);
        if (cached && now < cached.retryAt) return cached.asset;

        const entry = { asset: null, retryAt: Infinity };
        this.entries.set(model, entry);
        load("/models/" + model.file + ".glb", GLTFLoader).then(gltf => {
            const scene = gltf.json.scenes[gltf.json.scene ?? 0];
            const root = { name: "Radar aircraft frame", matrix: model.matrix, children: scene.nodes };
            scene.nodes = [gltf.json.nodes.push(root) - 1];
            entry.asset = { ...model, scenegraph: gltf, onError: error => {
                console.warn("Unable to render aircraft model", model.file, error);
                entry.asset = null;
                entry.retryAt = performance.now() + 60_000;
                return true;
            } };
        }).catch(error => {
            console.warn("Unable to load aircraft model", model.file, error);
            entry.retryAt = performance.now() + 60_000;
        });
        return null;
    }
}
