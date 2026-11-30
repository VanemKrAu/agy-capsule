"""Check whole-sprite desk registration and safe framing for Argon's gaze and drag."""
from pathlib import Path
from PIL import Image

atlas = Path(__file__).resolve().parents[1] / "agy-capsule/sidecars/agy_capsule/pet-assets/gemini-argon-v2.png"
with Image.open(atlas) as image:
    if image.mode != "RGBA" or image.size != (1536, 2288):
        raise SystemExit("Expected an RGBA Pets v2 atlas (1536 x 2288).")

    def bbox(row, col):
        x, y = col * 192, row * 208
        alpha = image.crop((x, y, x + 192, y + 208)).getchannel("A")
        bounds = alpha.point(lambda a: 255 if a >= 100 else 0).getbbox()
        if not bounds:
            raise SystemExit(f"Empty frame at {row}, {col}.")
        return bounds

    ground = bbox(0, 0)[3]
    for row in (0, 1, 2, 9, 10):
        for col in range(6 if row == 0 else 8):
            left, top, right, bottom = bbox(row, col)
            if abs(bottom - ground) > 2 or min(left, top, 192 - right) < 2:
                raise SystemExit(f"Desk moved or sprite cropped at {row}, {col}: {(left, top, right, bottom)}")

print("Idle, gaze and drag: consistent desk baseline, all sprites inside the frame.")
