# Aquarium

A 30-gallon pixel-art tank that lives in a browser tab. Built on the pixelcore engine (copied into `engine/`).

- Open `dist/aquarium.html` in Chrome (double-click; it is one self-contained file).
- Click the tank to drop fish food. The tank autosaves every 10 s and resumes after a refresh.
- Lighting follows your local clock (dim blue moonlight at night). `?hour=13` forces an hour, `?cycle=2` runs a day in 2 minutes, `?seed=N` is a different tank.
- Dev: `node <pixelcore>/scripts/serve.mjs --port 8137`, then edit `tank.js` (creatures, plants) / `brief.json` (the still life; regenerate `plan.json` with `refkit.mjs plan --brief brief.json --out plan.json`); rebuild the single file with `build-single.mjs index.html --out dist/aquarium.html`.
