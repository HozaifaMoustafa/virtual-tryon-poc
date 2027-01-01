"""Photo handling: background removal and garment detection, on CPU.

Both models are optional. Without them backgrounds are removed by a simple
edge fill, and pieces in inspiration photos have to be marked by hand.
"""

import io
import threading
from functools import lru_cache, wraps
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps, UnidentifiedImageError

from config import get_settings

from .color import dominant_colors, hex_to_lab, rgb_to_lab

CUTOUT_MODEL = "silueta.onnx"
GARMENT_MODEL = "u2net_cloth_seg.onnx"
GARMENT_CLASSES = {1: "top", 2: "bottom", 3: "dress"}
CLASS_FOR_CATEGORY = {"top": 1, "outerwear": 1, "bottom": 2, "dress": 3}
_lock = threading.Lock()


class BadImage(ValueError):
    pass


def load_photo(data: bytes, max_side: int = 1600) -> Image.Image:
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


def _remember(found):
    """Keep a model's answer on the image itself: one photo is often asked about twice."""
    @wraps(found)
    def ask(image: Image.Image) -> np.ndarray:
        if not hasattr(image, key):
            setattr(image, key, found(image))
        return getattr(image, key)

    key = f"_closet_{found.__name__}"
    return ask


@_remember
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


def refine_mask(image: Image.Image, mask: np.ndarray) -> np.ndarray:
    """On a plain backdrop, trim halos and open gaps the model filled in."""
    pixels = np.asarray(image)
    outside = mask < 0.1
    if outside.mean() < 0.05 or not (mask > 0.9).any():
        return mask
    lab = rgb_to_lab(pixels)
    backdrop = np.median(lab[outside], axis=0)
    gap = np.linalg.norm(lab - backdrop, axis=2)
    if np.percentile(gap[outside], 80) > 9:  # patterned or busy backdrop
        return mask
    alike = (gap < 9) & (mask > 0.5)
    # A gap such as the inside of a bag handle: one solid patch, closed in by the piece.
    reach = Image.fromarray(np.where(outside, 255, np.where(alike, 128, 0)).astype(np.uint8))
    solid = np.asarray(Image.fromarray(alike.astype(np.uint8) * 255).filter(ImageFilter.MinFilter(15))) > 0
    enclosed = alike.sum() and solid.sum() > 0.4 * alike.sum() and not _touches(reach, solid)
    ink = (mask > 0.9) & ~alike if enclosed else mask > 0.9
    main = [c for c in dominant_colors(pixels[ink]) if c["share"] > 0.12]
    if all(np.linalg.norm(hex_to_lab(c["hex"]) - backdrop) > 24 for c in main):
        return mask * np.clip((gap - 7) / 12, 0, 1)
    # The piece looks like its backdrop, so only trim what touches the outside.
    near = Image.fromarray(np.where((gap < 5) | outside, 255, 0).astype(np.uint8)).convert("L")
    w, h = near.size
    for point in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        if near.getpixel(point) == 255:
            ImageDraw.floodfill(near, point, 128)
    keep = Image.fromarray(np.where(np.asarray(near) == 128, 0, 255).astype(np.uint8))
    keep = np.asarray(keep.filter(ImageFilter.MedianFilter(5)).filter(ImageFilter.GaussianBlur(1)), np.float32)
    trimmed = mask * keep / 255
    return trimmed if trimmed.sum() > 0.75 * mask.sum() else mask


def _touches(reach: Image.Image, patch: np.ndarray) -> bool:
    """Can the backdrop be reached from the patch without crossing the piece?"""
    ys, xs = np.nonzero(patch)
    before = np.asarray(reach) == 255
    # Widen the outside by a few pixels, because the mask edge is soft.
    near = np.asarray(Image.fromarray(before.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(13))) > 0
    spot = len(ys) // 2
    ImageDraw.floodfill(reach, (int(xs[spot]), int(ys[spot])), 64)
    return bool((near & (np.asarray(reach) == 64)).sum() > 0.02 * patch.sum())


def _bounds(mask: np.ndarray) -> tuple[int, int, int, int] | None:
    ys, xs = np.nonzero(mask)
    if not len(ys):
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


@_remember
def garment_labels(image: Image.Image) -> np.ndarray:
    """Per-pixel class map: 0 none, 1 upper, 2 lower, 3 full body."""
    labels = np.zeros((image.height, image.width), np.uint8)
    if not model_path(GARMENT_MODEL).exists():
        return labels
    # Zoom in on the subject first: small figures are otherwise missed.
    box = _bounds(foreground_mask(image) > 0.5) or (0, 0, image.width, image.height)
    px, py = int((box[2] - box[0]) * 0.12) + 8, int((box[3] - box[1]) * 0.06) + 8
    box = (max(0, box[0] - px), max(0, box[1] - py),
           min(image.width, box[2] + px), min(image.height, box[3] + py))
    crop = image.crop(box)
    x = (np.asarray(crop.resize((768, 768), Image.BICUBIC), np.float32) / 255 - 0.5) / 0.5
    out = _run(GARMENT_MODEL, x).argmax(axis=0).astype(np.uint8)
    out = np.asarray(Image.fromarray(out).resize(crop.size, Image.NEAREST))
    labels[box[1]:box[3], box[0]:box[2]] = out
    return labels


@_remember
def _alone_mask(image: Image.Image) -> np.ndarray:
    """Mask of a piece photographed on its own."""
    # Firm up half-transparent fabric before trimming the edges.
    mask = refine_mask(image, np.clip((foreground_mask(image) - 0.3) / 0.4, 0, 1))
    whole = Image.fromarray((mask * 255).astype(np.uint8))  # close pinholes
    whole = whole.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.MinFilter(9))
    return np.maximum(mask, np.asarray(whole, np.float32) / 255)


def make_cutout(image: Image.Image, mode: str, category: str) -> tuple[Image.Image, list[dict]]:
    """Transparent, tightly cropped picture of the piece, and its main colours.

    mode: object (everything in front of the background), garment (only the piece
    a person is wearing), auto (whichever fits the photo) or none (no cut-out).
    """
    if mode == "auto":
        mode = "garment" if worn_in(image, category) else "object"
    mask = np.ones((image.height, image.width), np.float32)
    if mode != "none":
        mask = foreground_mask(image)
        if mode == "object":
            mask = _alone_mask(image)
        else:
            labels = garment_labels(image)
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
    cutout.thumbnail((1000, 1000), Image.LANCZOS)
    return cutout, colors


def _shares(image: Image.Image) -> tuple[dict[str, float], bool]:
    """How much of the subject each garment class covers, and whether a person is in the photo."""
    subject, labels = foreground_mask(image) > 0.5, garment_labels(image)
    size = max(int(subject.sum()), 1)
    share = {name: float((labels == k).sum()) / size for k, name in GARMENT_CLASSES.items()}
    r, g, b = np.moveaxis(np.asarray(image, np.float32), 2, 0)
    light = 0.299 * r + 0.587 * g + 0.114 * b
    red, blue = (r - light) * 0.713, (b - light) * 0.564
    skin = (red > 9) & (red < 47) & (blue > -48) & (blue < -3) & subject & (labels == 0)
    # Tan cloth also looks like skin, but then it's nearly everything in the photo.
    person = (share["top"] > 0.1 and share["bottom"] > 0.1) or (max(share.values()) < 0.72 and 0.05 < skin.sum() / size < 0.4)
    return share, person


def worn_in(image: Image.Image, category: str) -> bool:
    """Is somebody wearing the piece in this photo?"""
    wanted = GARMENT_CLASSES.get(CLASS_FOR_CATEGORY.get(category))
    if not wanted or not model_path(GARMENT_MODEL).exists():
        return False
    share, person = _shares(image)
    return person and share[wanted] > 0.04


def guess_category(image: Image.Image) -> str:
    if not models_ready():
        return "top"
    share, person = _shares(image)
    best = max(share, key=share.get)
    if person and share[best] > 0.1:
        return best
    return _shape_category(_alone_mask(image) > 0.5) or (best if share[best] > 0.5 else "top")


def _shape_category(mask: np.ndarray) -> str | None:
    """The type of a piece photographed alone, where its outline makes that clear."""
    box = _bounds(mask)
    if not box:
        return None
    mask = mask[box[1]:box[3], box[0]:box[2]]
    height, width = mask.shape
    tall = height / width
    if tall < 0.75:
        edge = [int(mask[int(height * at)].sum()) for at in (0.06, 0.9)]
        # A skirt is a clean shape that widens from the waist.
        return "bottom" if edge[0] > 0.45 * width and edge[1] > edge[0] and mask.mean() > 0.72 else "shoes"
    parts = (np.diff(mask.astype(np.int8), axis=1, prepend=0) == 1).sum(axis=1)
    pair = parts == 2
    if tall > 1.25 and pair[int(height * 0.6):int(height * 0.95)].mean() > 0.7:
        return "shoes" if pair[:int(height * 0.3)].mean() > 0.5 else "bottom"
    if tall < 1 and mask[int(height * 0.06)].sum() > 0.45 * width and mask.mean() > 0.72 and \
            mask[int(height * 0.9)].sum() > 1.15 * mask[int(height * 0.06)].sum():
        return "bottom"
    return "dress" if tall > 1.9 else None


def detect_pieces(image: Image.Image) -> list[dict]:
    """Garments in a photo of a person, as boxes in 0..1 plus colours."""
    labels = garment_labels(image)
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
