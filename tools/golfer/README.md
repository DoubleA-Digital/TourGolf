# Building the golfer

The game only needs `models/golfer/golfer.glb`; nothing here runs in the browser. These scripts are how that file was made, for the next time it needs a change.

1. Get the CC0 MakeHuman data: `pip download --no-deps anny`, unzip it, and note the folder `anny/data/mpfb2`.
2. `pip install bpy scipy numpy pillow` (Python 3.13).
3. `python clothes.py <mpfb2 folder> <work folder> shirt` and again with `slacks`: drapes the cloth. About a minute each.
4. `python outfit.py <mpfb2 folder> <work folder> ../../models/golfer/golfer.glb`: adds face, cap, collar, belt, glove and shoes and writes the model. About ten seconds.

- `body.py`: body shape and the 61 bone rig.
- `grip.py`: solves the two-handed grip; the finger poses are stored inside the model.
- `stance.json`: the address stance the cloth is draped in, taken from `tour/golfer.js`. If the stance there changes a lot, drape the clothes again.
