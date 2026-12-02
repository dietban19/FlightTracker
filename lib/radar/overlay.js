// deck.gl canvas drawn over MapLibre with a camera kept in lockstep.
//
// deck.gl's own MapboxOverlay ignores MapLibre's centre elevation unless terrain is on.
// We need it: following an aircraft in 3D orbits the camera around the aircraft at its
// real altitude rather than around the ground below it. This overlay copies the full
// camera, including elevation, on every map render and does picking via the public API.

import { Deck, MapView } from "@deck.gl/core";

export class RadarOverlay {
    constructor(map, { onClick, onHover, pickingRadius = 8 } = {}) {
        this.map = map;
        this.pickingRadius = pickingRadius;
        this.dragging = false;

        const container = document.createElement("div");
        container.className = "deck-overlay";
        const mapContainer = map.getContainer();
        mapContainer.insertBefore(container, mapContainer.querySelector(".maplibregl-control-container"));
        this.container = container;

        this.deck = new Deck({
            parent: container,
            controller: false,
            views: new MapView({ id: "map", repeat: true }),
            viewState: this.viewState(),
            layers: [],
            deviceProps: { createCanvasContext: { pixelSizeSource: "css-dpr" } }
        });

        map.on("render", () => this.sync());
        map.on("resize", () => this.sync());
        map.on("dragstart", () => { this.dragging = true; });
        map.on("dragend", () => { this.dragging = false; });
        map.on("mousemove", (e) => {
            if (!this.dragging) onHover?.(this.pick(e.point));
        });
        map.on("mouseout", () => onHover?.({ object: null }));
        map.on("click", (e) => onClick?.(this.pick(e.point)));
    }

    viewState() {
        const m = this.map;
        const { lng, lat } = m.getCenter();
        return {
            longitude: ((lng + 540) % 360) - 180,
            latitude: lat,
            zoom: m.getZoom(),
            bearing: m.getBearing(),
            pitch: m.getPitch(),
            padding: m.getPadding(),
            position: [0, 0, m.getCenterElevation?.() ?? 0]
        };
    }

    sync() {
        this.deck.setProps({ viewState: this.viewState() });
        if (this.deck.isInitialized) this.deck.redraw();
    }

    pick({ x, y }) {
        const info = this.deck.isInitialized ? this.deck.pickObject({ x, y, radius: this.pickingRadius }) : null;
        return info ?? { x, y, object: null };
    }

    setProps(props) {
        this.deck.setProps(props);
    }

    destroy() {
        this.deck.finalize();
        this.container.remove();
    }
}
