# Decisions

- **Deliverable:** game-kind live scene (no player): a 30-gallon aquarium that runs forever in a browser tab. Single file `dist/aquarium.html`.
- **Frame:** 480x216 (36x16 in front glass = 2.25:1, ~13.3 px per inch). Smallest thing that must read: a tetra, 26 px long (12 % of the short side). Output scale: largest whole number that fits. Camera locked.
- **Input:** words only. Subject: a planted community tank, side-on, lit from a hood.
- **Planes:** sky = water gradient; far = back rock wall; mid = rock piles; play = gravel, driftwood, and ALL living things (fish, plants, bubbles, food, drawn through the Batch with a per-primitive depth from tank Z); fore = two framing stones.
- **Shapes:** water, 2 back rocks, 2 rock piles, driftwood, gravel + 3 mounds/patches, 2 front stones.
- **Forms:** rocks relief; gravel plane to a horizon + relief mounds; driftwood round (cylinderX).
- **Materials:** rock cells (chip edges), gravel clumps (cell .022), wood grain.
- **Light:** hood key from above (az 90, el 72, cool white), low fill, teal haze, parallel god-ray shafts at .2, water-surface band, drifting caustic dashes on the gravel. Real-clock day/night via grade exposure/tint.
- **Motion:** tank.js. Fish: 3D body frame (heading, pitch, bank), travelling tail wave, perspective projection, boids schooling (tetras), patrol (angels), gravel foraging + surface dashes (corydoras), food seeking. Plants: buoyant verlet chains in a breathing current, pushed by fish. Bubbles, motes, food.
- **Palette:** plan ramps + 17 living-thing ramps, 151 colours.
- **Sound:** none.
- **Anchor:** none
- **Out of scope:** breeding/evolution (next step), fish casting shadows, fish behind the mid-plane rocks.
