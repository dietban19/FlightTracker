# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Live flight radar: a 2D map and 3D aircraft view (MapLibre GL + deck.gl) fed by adsb.fi open data. It is built with Next.js 16 (App Router), React 19 and plain JavaScript (no TypeScript). There is no linter config. `npm test` runs the motion tests (`test/`, Node's built-in runner).

`legacy/` holds the original Express and vanilla-JS version this app was converted from. Use it for reference only; it is not part of the build.

## Commands

- `npm run dev`: dev server at http://localhost:3000
- `npm run build`: production build. Run it after changes.
- `npm test`: deterministic tests for `lib/radar/motion.js` and the store. Run them after touching motion code.
- `npm start`: serve the production build
- Requires Node ≥ 20.9.

## Architecture

**API (`app/api/flights/route.js`)** proxies `GET /api/flights?lat&lon&dist` (dist 1–250 NM) to `https://opendata.adsb.fi/api/v3/...`:
- Identical queries share a 2 s cache and in-flight de-duplication.
- All upstream calls are throttled globally to **at most 1 request/second**, because adsb.fi asks for that limit. Keep this throttle on any new upstream call.
- The state is kept on `globalThis`, so it lasts across dev hot reloads but is per-process: on serverless hosts each instance throttles on its own.
- Responses are normalized to `{ now, ac: [] }`.
- `app/api/[...path]` returns a JSON 404 for unknown API paths.

**The engine (`lib/radar/engine.js`) and React share state through one store.** `RadarEngine` owns everything imperative:
- the MapLibre map and the deck.gl overlay
- a `requestAnimationFrame` loop (display refresh rate) that rebuilds the deck.gl layers every frame
- polling with exponential backoff
- selection, follow and camera logic
- persisted settings (localStorage key `flight-radar:settings:v2`)

React never runs per frame. The engine publishes an immutable snapshot (`settings`, `selectedHex`, `selected`, `lost`, `following`, `items`, `dataVersion`, `status`, `searchAreaVisible`, `hover`). Each snapshot field keeps its identity until it changes. Components read single fields through `useRadar(selector)` (`useSyncExternalStore`, in `components/radar/RadarContext.js`) and call engine methods for actions. Rules that follow from this:
- Aircraft objects in `items` and `selected` are **mutated in place**. A component that displays aircraft data must also select `dataVersion` so it re-renders on each poll.
- A `useRadar` selector must return a snapshot field or a primitive. A new object or array on every call re-renders that component on every engine update.
- New UI state that the engine or the render loop needs belongs in the engine and goes out through `publish()`. Purely local UI state (popover open, list filter and sort) stays in React.
- **Camera rule:** the map moves only on user action (picking a location, Centre, Follow, or picking an off-screen aircraft from the list). Data refreshes must never move the camera.

**Client-only rendering:** `app/page.js` renders `ClientRadar`, which loads `FlightRadar` with `next/dynamic({ ssr: false })` because MapLibre and deck.gl need `window` and WebGL. `FlightRadar` creates the engine once (`useState` initializer), calls `engine.mount(container)` in an effect, and calls `destroy()` in its cleanup. Dev-mode Strict Mode mounts, destroys and mounts again, so `destroy()` must fully tear down the rAF loop, timers, listeners, overlay and map.

**Engine modules (`lib/radar/`)**, framework-free:
- `store.js` holds per-aircraft metadata and reported data (`raw`, `fix`, `trail`), keeps aircraft missing from a response for `RETAIN_MISSING_S`, and copies the drawn state from `motion.js` into the render arrays.
- `motion.js` (`MotionTrack`) draws each aircraft slightly in the past (adaptive delay, forward-only display clock) and interpolates between timestamped fixes with cubic Hermite curves, with bounded extrapolation and spring-smoothed reconciliation. Fix times are measurement times on the `performance.now()` clock (`engine.dataTime()` maps the upstream `now`). Tuning lives in `MOTION` in `config.js`. Trails show only reported points the drawn aircraft has passed.
- `layers.js` builds the full deck.gl layer stack with a pure `buildLayers(state)`.
- `overlay.js` holds `RadarOverlay`, a custom `Deck` kept in lockstep with the MapLibre camera, including centre elevation. It is used instead of deck's `MapboxOverlay`, which ignores elevation without terrain, so that 3D follow orbits the aircraft at its real altitude.
- `models.js` builds procedural meshes. The nose points along +X, the left wing +Y and up +Z; orientation is `[−pitch, 90 − track, roll]`.
- `config.js` holds presets and tuning constants. `format.js` has the display formatters used by the components.

**Styling:** a single global stylesheet, `app/globals.css`. Layout state is set as classes on `.app` (`sidebar-hidden`, `has-details`). The IBM Plex fonts load through a Google Fonts `<link>` in `app/layout.js`, not `next/font`, because deck.gl's TextLayer draws labels with the literal family name `"IBM Plex Mono"`.

**Versions:** `maplibre-gl` is pinned to 5.24.1 and the deck.gl packages to 9.4.2, the versions the original app used. Test camera behaviour (`transformCameraUpdate`, `setCenterClampedToGround`, centre elevation) before upgrading either.
