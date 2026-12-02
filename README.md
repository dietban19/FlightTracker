# FlightTracker

## Optional 3D aircraft models

From the project root, create `public/models/`. Download any of these amvlab models into that folder and keep the filenames as shown.

| Aircraft type code | Download | Path from the project root |
| --- | --- | --- |
| `A320` | [Airbus A320](https://raw.githubusercontent.com/amvlab/aircraft-models/91d835e8e851b2317fe79af291c9fed6153fd525/models/A320_nologo.glb) | `public/models/A320_nologo.glb` |
| `A359` | [Airbus A350](https://raw.githubusercontent.com/amvlab/aircraft-models/91d835e8e851b2317fe79af291c9fed6153fd525/models/A350_nologo.glb) | `public/models/A350_nologo.glb` |
| `A388` | [Airbus A380](https://raw.githubusercontent.com/amvlab/aircraft-models/91d835e8e851b2317fe79af291c9fed6153fd525/models/A380_nologo.glb) | `public/models/A380_nologo.glb` |
| `B738` | [Boeing 737](https://raw.githubusercontent.com/amvlab/aircraft-models/91d835e8e851b2317fe79af291c9fed6153fd525/models/B737_nologo.glb) | `public/models/B737_nologo.glb` |
| `B788` | [Boeing 787](https://raw.githubusercontent.com/amvlab/aircraft-models/91d835e8e851b2317fe79af291c9fed6153fd525/models/B787_nologo.glb) | `public/models/B787_nologo.glb` |

Restart the dev server after adding the files, or include them before building for deployment. Reload FlightTracker and select **3D**. The app matches models using the aircraft type code reported by the feed and uses the procedural model while the GLB loads or whenever a matching file is unavailable.

The optional models are copyright © 2026 [amvlab](https://github.com/amvlab/aircraft-models) and licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). FlightTracker adjusts their scale, orientation, and placement at render time. Keep this credit with any redistribution.
