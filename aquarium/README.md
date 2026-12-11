# Aquarium

A 30-gallon pixel-art tank that lives in a browser tab. Built on the pixelcore engine (copied into `engine/`).

- Open `dist/aquarium.html` in Chrome (double-click; it is one self-contained file).
- Click the tank to drop fish food. The tank autosaves every 10 s and resumes after a refresh.
- Lighting follows your local clock (dim blue moonlight at night). `?hour=13` forces an hour, `?cycle=2` runs a day in 2 minutes, `?seed=N` is a different tank.
- Dev: `node <pixelcore>/scripts/serve.mjs --port 8137`, then edit `tank.js` (creatures, plants) / `brief.json` (the still life; regenerate `plan.json` with `refkit.mjs plan --brief brief.json --out plan.json`); rebuild the single file with `build-single.mjs index.html --out dist/aquarium.html`.

## If the screen is black (GPU shader fails to compile)
Some Windows/Chrome GPU-driver combinations crash while compiling the engine's large lighting shader. The page now detects that
(`[gl] link failed`) and switches by itself to a software renderer (`raster.js`: the same fish/plants drawn in JavaScript over a
captured copy of the lit still life, depth-tested against it). It remembers the choice in localStorage.
`?canvas=1` forces the software renderer, `?gl=1` tries the GPU path again. `backdrop.js` is generated; after editing `brief.json`
regenerate it (see its header).
