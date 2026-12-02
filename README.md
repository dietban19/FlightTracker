# FlightTracker

## 3D aircraft

The A320, A350, A380, 737 and 787 models are included in `public/models/`. The 3D radar matches the ADS-B aircraft type to a model family. Variants within a family share a model. Unknown types and assets that are still loading use the existing procedural aircraft.

To add the Piper PA-28 and Eurocopter EC135, run this from the repository root with Node 22 or later:

```sh
npm ci
npm run models:install
npm run dev
```

The installer downloads Flightradar24's `models/pa28.glb` and `models/heli.glb`, converts them to glTF 2.0 and installs them as `public/models/PA28.glb` and `public/models/EC135.glb`. Run the installer before a production build if you want these two aircraft in the deployment.

To restore the five airliners manually, copy `A320_nologo.glb`, `A350_nologo.glb`, `A380_nologo.glb`, `B737_nologo.glb` and `B787_nologo.glb` from [amvlab's models folder](https://github.com/amvlab/aircraft-models/tree/91d835e8e851b2317fe79af291c9fed6153fd525/models) into `public/models/`, keeping the filenames and capitalization. See [aircraft credits](public/models/credits.html) for the licenses.
