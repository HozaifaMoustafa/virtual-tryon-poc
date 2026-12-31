"""Photo handling: background removal and garment detection, on CPU.

Both models are optional. Without them backgrounds are removed by a simple
edge fill, and pieces in inspiration photos have to be marked by hand.
"""

import io
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps, UnidentifiedImageError

from config import get_settings

from .color import dominant_colors

CUTOUT_MODEL = "silueta.onnx"
GARMENT_MODEL = "u2net_cloth_seg.onnx"
GARMENT_CLASSES = {1: "top", 2: "bottom", 3: "dress"}
CLASS_FOR_CATEGORY = {"top": 1, "outerwear": 1, "bottom": 2, "dress": 3}
_lock = threading.Lock()


class BadImage(ValueError):
    pass


def load_photo(data: bytes, max_side: int = 1200) -> Image.Image:
    try:
        image = Image.open(io.BytesIO(data))
        if image.width * image.height > 60_000_000:
            raise BadImage("That photo is too large. Use one under 60 megapixels.")
        image = ImageOps.exif_transpose(image)
        if image.mode != "RGB":
            rgba = image.convert("RGBA")
            image = Image.new("RGB", rgba.size, "white")
            image.paste(rgba, mask=rgba.getchannel("A"))
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise BadImage("That file isn't a photo we can read. Use JPG, PNG or WebP.") from exc
    image.thumbnail((max_side, max_side), Image.LANCZOS)
    return image


def model_path(name: str) -> Path:
    return Path(get_settings().MODEL_DIR) / name


def models_ready() -> bool:
    return all(model_path(m).exists() for m in (CUTOUT_MODEL, GARMENT_MODEL))


@lru_cache
def _session(path: str):
    import onnxruntime

    return onnxruntime.InferenceSession(path, providers=["CPUExecutionProvider"])


def _run(name: str, tensor: np.ndarray) -> np.ndarray:
    with _lock:
        session = _session(str(model_path(name)))
        batch = tensor.transpose(2, 0, 1)[None].astype(np.float32)
        return session.run(None, {session.get_inputs()[0].name: batch})[0][0]


def _edge_fill_mask(image: Image.Image) -> np.ndarray:
    """Foreground guess for a piece on a plain background."""
    small = image.filter(ImageFilter.GaussianBlur(2))
    marker = (255, 0, 254)
    w, h = small.size
    for point in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1)):
        if small.getpixel(point) != marker:
            ImageDraw.floodfill(small, point, marker, thresh=42)
    mask = np.any(np.asarray(small) != marker, axis=2).astype(np.float32)
    return mask if 0.02 < mask.mean() < 0.95 else np.ones_like(mask)


def foreground_mask(image: Image.Image) -> np.ndarray:
    """Float mask (H, W) in 0..1 of the main subject."""
    if not model_path(CUTOUT_MODEL).exists():
        return _edge_fill_mask(image)
    x = np.asarray(image.resize((320, 320), Image.LANCZOS), np.float32)
    x = (x / max(float(x.max()), 1.0) - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
    out = _run(CUTOUT_MODEL, x)[0]
    out = (out - out.min()) / max(float(out.max() - out.min()), 1e-6)
    mask = Image.fromarray((out * 255).astype(np.uint8)).resize(image.size, Image.LANCZOS)
    return np.asarray(mask, np.float32) / 255


def _bounds(mask: np.ndarray) -> tuple[int, int, int, int] | None:
    ys, xs = np.nonzero(mask)
    if not len(ys):
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def garment_labels(image: Image.Image, foreground: np.ndarray) -> np.ndarray:
    """Per-pixel class map: 0 none, 1 upper, 2 lower, 3 full body."""
    labels = np.zeros((image.height, image.width), np.uint8)
    if not model_path(GARMENT_MODEL).exists():
        return labels
    # Zoom in on the subject first: small figures are otherwise missed.
    box = _bounds(foreground > 0.5) or (0, 0, image.width, image.height)
    px, py = int((box[2] - box[0]) * 0.12) + 8, int((box[3] - box[1]) * 0.06) + 8
    box = (max(0, box[0] - px), max(0, box[1] - py),
           min(image.width, box[2] + px), min(image.height, box[3] + py))
    crop = image.crop(box)
    x = (np.asarray(crop.resize((768, 768), Image.BICUBIC), np.float32) / 255 - 0.5) / 0.5
    out = _run(GARMENT_MODEL, x).argmax(axis=0).astype(np.uint8)
    out = np.asarray(Image.fromarray(out).resize(crop.size, Image.NEAREST))
    labels[box[1]:box[3], box[0]:box[2]] = out
    return labels


def make_cutout(image: Image.Image, mode: str, category: str) -> tuple[Image.Image, list[dict]]:
    """Transparent, tightly cropped picture of the piece, and its main colours."""
    mask = np.ones((image.height, image.width), np.float32)
    if mode != "none":
        mask = foreground_mask(image)
        if mode == "garment":
            labels = garment_labels(image, mask)
            mask = (labels == CLASS_FOR_CATEGORY.get(category, 0)).astype(np.float32)
            if mask.mean() < 0.005:
                raise BadImage("No matching garment found in this photo. Try another cut-out.")
            soft = Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))
            mask = np.asarray(soft, np.float32) / 255
    box = _bounds(mask > 0.3) or (0, 0, image.width, image.height)
    pixels = np.asarray(image)
    solid = mask > 0.85
    colors = dominant_colors(pixels[solid if solid.any() else mask > 0.3])
    rgba = np.dstack([pixels, (mask * 255).astype(np.uint8)])
    cutout = Image.fromarray(rgba, "RGBA").crop(box)
    cutout.thumbnail((700, 700), Image.LANCZOS)
    return cutout, colors


def guess_category(image: Image.Image) -> str:
    mask = foreground_mask(image)
    labels = garment_labels(image, mask)
    counts = {name: int((labels == k).sum()) for k, name in GARMENT_CLASSES.items()}
    best = max(counts, key=counts.get)
    if counts[best] > 0.15 * max((mask > 0.5).sum(), 1):
        return best
    box = _bounds(mask > 0.5)
    wide = box and (box[2] - box[0]) > 1.3 * (box[3] - box[1])
    return "shoes" if models_ready() and wide else "top"


def detect_pieces(image: Image.Image) -> list[dict]:
    """Garments in a photo of a person, as boxes in 0..1 plus colours."""
    labels = garment_labels(image, foreground_mask(image))
    pixels, pieces = np.asarray(image), []
    for k, category in GARMENT_CLASSES.items():
        mask = labels == k
        if mask.mean() < 0.006:
            continue
        ys, xs = np.nonzero(mask)
        # Trim stray pixels so the box hugs the garment.
        x0, x1 = np.percentile(xs, [1, 99])
        y0, y1 = np.percentile(ys, [1, 99])
        pieces.append({
            "category": category,
            "box": [round(float(v), 4) for v in
                    (x0 / image.width, y0 / image.height, x1 / image.width, y1 / image.height)],
            "colors": dominant_colors(pixels[mask]),
        })
    return pieces


def colors_in_box(image: Image.Image, box: list[float]) -> list[dict]:
    """Colours of a hand-marked area, favouring the subject over the background."""
    x0, y0, x1, y1 = box
    dx, dy = (x1 - x0) * 0.1, (y1 - y0) * 0.1
    left, top = int((x0 + dx) * image.width), int((y0 + dy) * image.height)
    right = max(left + 1, int((x1 - dx) * image.width))
    bottom = max(top + 1, int((y1 - dy) * image.height))
    area = np.asarray(image)[top:bottom, left:right].reshape(-1, 3)
    subject = foreground_mask(image)[top:bottom, left:right].reshape(-1) > 0.5
    return dominant_colors(area[subject] if subject.mean() > 0.15 else area)
