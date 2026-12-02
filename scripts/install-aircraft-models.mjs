// Run through npm so conversion uses the same Node/npm installation on all platforms.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const models = fileURLToPath(new URL("../public/models/", import.meta.url));
const base = "https://raw.githubusercontent.com/Flightradar24/fr24-3d-models/dd53267690c6a4ecbb290a3acf0284333a5d68a9";
const sources = path.join(models, "sources");
await mkdir(sources, { recursive: true });
const tmp = await mkdtemp(path.join(models, ".install-"));

async function download(remotePath, sha, destination) {
    const response = await fetch(base + "/" + remotePath);
    if (!response.ok) throw new Error(remotePath + ": HTTP " + response.status);
    const data = Buffer.from(await response.arrayBuffer());
    const hash = createHash("sha1").update("blob " + data.length + "\0").update(data).digest("hex");
    if (hash !== sha) throw new Error("Unexpected contents for " + remotePath);
    await writeFile(destination, data);
}

try {
    for (const [name, upstream, source, glbSha, zipSha, blendSha] of [
        ["PA28", "pa28", "pa28", "d6df621ad5f69f25f1596836bde0aa44b5eed2d0", "1a1a098bd100bbfc0afce67c0ed8dcb284561102", "9d0feb0000b95e46272b40d9f2bde829fda8a866"],
        ["EC135", "heli", "ec135", "6194c8400d47e61e6cbe40273034ab34c2fa459f", "65c737f915cf768d4b9b2ea07866ff07e39526fb", "b58d8c53d1d0f962b87481846d7b69ca1066eb5d"]
    ]) {
        const original = path.join(tmp, upstream + "-original.glb");
        const converted = path.join(tmp, name + ".glb");
        await download("models/" + upstream + ".glb", glbSha, original);
        execFileSync(process.execPath, [process.env.npm_execpath, "exec", "--yes", "--package=gltf-pipeline@4.3.1", "--",
            "gltf-pipeline", "-i", original, "-o", converted], { stdio: "inherit" });
        const glb = await readFile(converted);
        if (glb.toString("ascii", 0, 4) !== "glTF" || glb.readUInt32LE(4) !== 2 || glb.readUInt32LE(8) !== glb.length)
            throw new Error("Invalid converted GLB for " + name);

        // Ship the editable Blender scene and source textures with each converted model.
        for (const [extension, sha] of [["zip", zipSha], ["blend", blendSha]]) {
            const filename = source + "." + extension;
            const staged = path.join(tmp, filename);
            await download("source/" + source + "/" + filename, sha, staged);
            await rename(staged, path.join(sources, filename));
        }
        await rename(converted, path.join(models, name + ".glb"));
        console.log("Installed public/models/" + name + ".glb");
    }
} finally {
    await rm(tmp, { recursive: true, force: true });
}
