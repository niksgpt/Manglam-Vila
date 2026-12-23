# 3D Home Tour

Turns 2D floor plans into an editable plan and a realistic 3D walkthrough of the whole home that runs in the browser.

- **Plan editor** (`walkthrough/editor.html`): one tab per floor (ground and first). Click any wall, window, door, pillar, railing, wardrobe, terrace, balcony, porch or double-height opening to move, resize, edit or delete it. A north arrow and true compass directions come from the site settings.
- **3D walkthrough** (`walkthrough/index.html`):
  - both floors and the roof terrace, joined by the main stair and by a front stair that runs on to the roof
  - a Start Tour from the road into every room, with a label at each stop (name, area, one selling point), soft background music made in code and a mute button
  - first-person walking with W A S D and the mouse, and a small map with a north arrow
  - a dollhouse view of either floor
  - a time-of-day slider from morning to night, with the sun on its real path for the site and the way the house faces
  - three interior styles (Modern, Scandinavian, Warm luxury) that change the furniture, lights, wall art and fittings
- **Realistic picture**: soft contact shadows, sunlight hanging in the rooms, glowing lamps, light through leaves and curtains, textures with real depth, a garden with trees and grass moving in the wind, a pool, dust in the sunbeams and fireflies at night. Every technique is listed under [Rendering techniques](#rendering-techniques).
- **Your own finishes**: wallpapers, stone, brick, wood veneer, carpet, curtain fabric and TV panels made from the architect's own images.
- **Single file** (`home-walkthrough.html`): the whole walkthrough in one HTML file.
- **Kit** (`_kit/`): the playbook for new clients and a copy of the code to start each job from.

## Run it

Needs Python 3, a browser with WebGL and an internet connection (Three.js loads from a CDN).

```bash
cd walkthrough
python serve.py 8765
```

Then open http://localhost:8765/editor.html to edit the plan (add `?floor=ground` for the ground floor), or http://localhost:8765/index.html to walk through it. The server saves every editor change into the floor's plan file. On Windows, double-click `walkthrough/Start plan editor.bat` instead.

To rebuild the single file after a change:

```bash
python walkthrough/build.py
```

To make a self-contained copy to publish or send, with the plans built in:

```bash
python walkthrough/build.py --share walkthrough-share.html
```

## Speed and picture quality

The picture is drawn at the screen's own sharpness at any display scale. If the computer is slow, the walkthrough lowers the detail by itself while you move and sharpens again when you stand still. The **Effects** button (High, Balanced, Light) sets the level by hand.

Options can be added to the address, for example `index.html?style=modern&tod=1`:

| Option | Values |
|---|---|
| `fx` | `high`, `balanced`, `light`, or `off` for a plain picture without the effects |
| `style` | `modern`, `scandi`, `luxury` |
| `tod` | time of day, from `0` (morning) to `1` (night) |

## Rendering techniques

| Technique | What it does here | Where (`walkthrough/js/` unless noted) |
|---|---|---|
| Ambient occlusion | soft contact shadows in corners, behind curtains and under furniture | `post.js` |
| Subsurface scattering | light passing through leaves, curtains, lamp shades and white marble | `surfaces.js` |
| Emissive lighting | lamps, pendants, downlights and picture lights that give off their own light | `materials.js`, `lighting.js` |
| Emissive bloom | a soft glow around anything brighter than white | `post.js` |
| ACES filmic tone mapping | keeps detail in both bright windows and dark corners, as film does | `post.js` |
| Colour grading | a slightly different mood for day, sunset and night | `post.js` |
| Volumetric light | sunlight visible in the air of the rooms, following the sun's shadows | `post.js` |
| Shadow mapping | sun shadows of the house, furniture and trees, redrawn as the time of day changes | `lighting.js` |
| PBR materials | stone, wood, metal, glass and cloth that reflect light as the real ones do, with relief from their textures | `materials.js`, `surfaces.js` |
| Noise displacement | uneven garden ground, rough bark, rocks, and gusts of wind | `nature.js`, `surfaces.js`, `blender/make_foliage.py` |
| Procedural modelling | trees, shrubs, grass and rocks grown by script in Blender | `blender/make_foliage.py` |
| Instanced foliage | thousands of grass tufts and the trees drawn from a few models, so they cost little | `nature.js` |
| Water shader | ripples, reflections, a tiled floor seen through the water and moving light patterns in the pool | `nature.js` |
| Particle systems | dust that shows only in sunbeams by day, fireflies in the garden at night | `nature.js` |

To keep this quick, hidden surfaces are found first (a depth pre-pass) and each frame is drawn smaller, then built up to full size from the frames before it (temporal upscaling, which also smooths the edges).

## Made in Blender

Models, plants, prints and the sun's path are made by scripts, with Blender 5.x running in the background (no window). Run them from the project folder, then rebuild the single file.

| Script (`walkthrough/blender/`) | Makes | Writes (`walkthrough/js/`) |
|---|---|---|
| `make_furniture.py` | furniture, bedding, potted plants, lamps, curtains, railings, name plate, compass rose | `models-data.js` |
| `make_foliage.py` | trees, shrubs, grass and rocks for the garden | `foliage-data.js` |
| `make_wallpaper.py` | one print from an image (wallpaper, stone, fabric, veneer and so on) | adds to `wallpaper-data.js` |
| `sun_path.py` | the sun's direction through the day, and which way each side of the house faces | `site-data.js` |

```bash
blender --background --factory-startup --python walkthrough/blender/make_furniture.py -- walkthrough/js/models-data.js
```

`make_foliage.py` and `sun_path.py` run the same way with their own output file. Two things to know:

- `make_foliage.py` grows the neem tree a little differently each time it runs.
- For another site, change the latitude, longitude, date and the way the rear of the house faces at the top of `sun_path.py`.

`make_wallpaper.py` also takes the image, a name for the print and the wall's width divided by its height. Give the image and output as full paths:

```bash
blender --background --factory-startup --python walkthrough/blender/make_wallpaper.py -- "C:/full/path/image.jpg" "C:/full/path/walkthrough/js/wallpaper-data.js" guest-bed 1.23 repeat
```

The images used so far are in `walkthrough/blender/wallpaper/`.

## Where things are

| File (`walkthrough/js/`) | What it does |
|---|---|
| `plan-data.js`, `plan-data-ground.js` | the layout: every dimension of the first and ground floors, in feet |
| `plan.js` | reads the layout and works out rooms, railings, roof edges and what blocks walking |
| `shell.js` | walls, floors, stairs, doors, windows, outside finishes and surroundings |
| `furniture.js`, `furniture-ground.js` | the rooms' designs, furniture, curtains and paintings |
| `materials.js`, `styles.js`, `surfaces.js` | colours and textures, the three styles, and how surfaces take the light |
| `lighting.js` | sun, sky, room lamps and the time of day |
| `nature.js` | garden, trees, pool and particles |
| `post.js` | the picture effects and sharpness |
| `tour.js`, `music.js`, `main.js` | the guided tour and walking, the music, start-up and speed control |

The pool is an addition outside the plot and is not on any drawing. Set `POOL = null` in `nature.js` to leave it out.

The original drawings are not stored in this repository.

For a new client, follow `_kit/FLOOR-PLAN-WALKTHROUGH-PLAYBOOK.md`.
