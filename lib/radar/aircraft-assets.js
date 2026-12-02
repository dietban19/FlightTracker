// Optional amvlab exterior models. Lengths are in metres.
export const AIRCRAFT_ASSETS = new Map([
    ["A320", { file: "A320_nologo.glb", length: 37.57 }],
    ["A359", { file: "A350_nologo.glb", length: 66.8 }],
    ["A388", { file: "A380_nologo.glb", length: 72.7 }],
    ["B738", { file: "B737_nologo.glb", length: 39.5 }],
    ["B788", { file: "B787_nologo.glb", length: 56.7 }]
]);

export function alignAircraftScene(gltf, asset) {
    if (!gltf) return null;
    const scene = gltf.scenes[0];
    const bounds = scene?.getBounds();
    const length = bounds && bounds[1][0] - bounds[0][0];
    if (!(length > 0) || !bounds.every((point) => point.every(Number.isFinite))) {
        gltf.destroy();
        throw new Error(`Aircraft model ${asset.file} has invalid bounds`);
    }

    const [min, max] = bounds;
    const scale = asset.length / length;
    // amvlab's GLBs point along +X with +Y up. The radar uses +Z up.
    scene.setMatrixComponents({
        position: [-(min[0] + max[0]) * scale / 2, (min[2] + max[2]) * scale / 2, 0],
        rotation: [Math.PI / 2, 0, 0],
        scale: [scale, scale, scale]
    });
    asset.lift = Math.max(0, -min[1] * scale);
    return scene;
}
