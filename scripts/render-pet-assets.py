"""Render the desktop pet frames (pet-assets/*.png) from the input pet's pixel sprite.

Usage: node -e "import('./agy-capsule/sidecars/agy_capsule/input_pet.mjs').then(m=>console.log(JSON.stringify(m.SPRITE_ART)))" | python scripts/render-pet-assets.py
Each frame is a 160x160 transparent PNG; the sprite is drawn at 5px per pixel, centred near the bottom.
"""
import json, os, sys
from PIL import Image

art = json.load(sys.stdin)
rows, layers, palette = art['rows'], art['layers'], art['palette']
OUT = os.path.join(os.path.dirname(__file__), '..', 'agy-capsule', 'sidecars', 'agy_capsule', 'pet-assets')
SCALE, CANVAS = 5, 160
W, H = len(rows[0]), len(rows)
hexrgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (1, 3, 5)) + (255,)

def frame(face, extras=(), dy=0, hands_dy=0):
    im = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
    ox = (CANVAS - W * SCALE) // 2
    oy = (CANVAS - H * SCALE) // 2 + 2 * SCALE
    def put(x, y, color, shift):
        X, Y = ox + x * SCALE, oy + (y + shift) * SCALE
        if 0 <= X and X + SCALE <= CANVAS and 0 <= Y and Y + SCALE <= CANVAS:
            im.paste(color, (X, Y, X + SCALE, Y + SCALE))
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c != '.':
                put(x, y, hexrgb(palette[c]), dy)
    for name in list(face) + list(extras):
        for c, pts in layers[name].items():
            for x, y in pts:
                put(x, y, hexrgb(palette[c]), 0 if name in ('zz', 'heart', 'spark') else dy)
    return im

def save(name, im):
    im.save(os.path.join(OUT, name + '.png'), optimize=True)

os.makedirs(OUT, exist_ok=True)
for f in os.listdir(OUT):
    if f.endswith('.png'):
        os.remove(os.path.join(OUT, f))
calm = ('open', 'mouth')
save('idle', frame(calm))
save('queued-01', frame(calm))
save('queued-02', frame(calm, dy=-1))
for i, (dy, spark) in enumerate([(0, True), (-1, False), (0, False), (-1, True)], 1):
    save(f'running-{i:02d}', frame(calm, ('spark',) if spark else (), dy=dy))
for i, dy in enumerate([0, -2, -3, -1, 0], 1):
    save(f'completed-{i:02d}', frame(('happy', 'mouth'), ('heart',) if i >= 3 else (), dy=dy))
save('failed', frame(('half', 'frown'), ('drop',)))
save('interrupted', frame(('half', 'frown')))
print('wrote', sorted(os.listdir(OUT)))
