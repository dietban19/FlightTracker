// Model lighting and the sun direction shared by lights and ground shadows.

import { AmbientLight, DirectionalLight, LightingEffect } from "@deck.gl/core";
import { LIGHTING, SUN } from "./config.js";

const RAD = Math.PI / 180;

export const lightingFor = (basemap) => LIGHTING[basemap] ?? LIGHTING.dark;

/**
 * Sun geometry. `direction` is the way sunlight travels (east, north, up), as deck.gl's
 * DirectionalLight expects. `shadowPerMetre` is how far (east, north) a shadow falls from the
 * point below an object, per metre of the object's height.
 */
export function sunGeometry(sun = SUN) {
    const az = sun.azimuthDeg * RAD;
    const el = Math.max(5, sun.elevationDeg) * RAD;
    const toSun = [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
    const reach = 1 / Math.tan(el);
    return {
        direction: [-toSun[0], -toSun[1], -toSun[2]],
        shadowPerMetre: [-Math.sin(az) * reach, -Math.cos(az) * reach]
    };
}

/** Ambient + sun + a weak fill from the opposite side, so the shaded side never goes black. */
export function createLighting(basemap) {
    const l = lightingFor(basemap);
    const { direction } = sunGeometry();
    return new LightingEffect({
        ambient: new AmbientLight({ color: [255, 255, 255], intensity: l.ambient }),
        sun: new DirectionalLight({ color: l.sunColor, intensity: l.sun, direction }),
        fill: new DirectionalLight({
            color: [200, 210, 230],
            intensity: l.fill,
            direction: [-direction[0], -direction[1], -0.4]
        })
    });
}
