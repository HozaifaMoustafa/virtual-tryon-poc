"""Colour extraction, naming and comparison in CIELAB space."""

import numpy as np

NAMED = {
    "black": "#17171a", "charcoal": "#3d4045", "grey": "#85888c", "light grey": "#c4c7ca",
    "white": "#f6f6f4", "cream": "#efe6cf", "beige": "#d3bd99", "tan": "#b98d5b",
    "brown": "#6b452c", "burgundy": "#6b1a2c", "red": "#c62828", "coral": "#ef7a63",
    "orange": "#e67a1f", "mustard": "#cf9a22", "yellow": "#f1d23c", "olive": "#6b6b35",
    "green": "#2f8548", "sage": "#8ba88f", "dark brown": "#35231c", "dark green": "#1f4531", "mint": "#a9dcc3", "teal": "#1f7a80",
    "light blue": "#a5c8e4", "blue": "#2d66b8", "denim blue": "#4a6685", "navy": "#1c2745",
    "purple": "#6a3d94", "lilac": "#c3b0de", "pink": "#efb3c6", "hot pink": "#d93680",
}


def rgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    c = np.asarray(rgb, dtype=np.float64) / 255
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    xyz = c @ np.array(
        [[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]]
    )
    xyz = xyz / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack(
        [116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])],
        axis=-1,
    )


def hex_to_lab(value: str) -> np.ndarray:
    return rgb_to_lab(np.array([int(value[i : i + 2], 16) for i in (1, 3, 5)]))


NAMED_LAB = {name: hex_to_lab(value) for name, value in NAMED.items()}


def color_name(value: str) -> str:
    lab = hex_to_lab(value)
    return min(NAMED_LAB, key=lambda n: float(np.linalg.norm(NAMED_LAB[n] - lab)))


def dominant_colors(pixels: np.ndarray, k: int = 4) -> list[dict]:
    """Up to k main colours of an (N, 3) RGB array, largest share first."""
    if len(pixels) == 0:
        return [{"hex": "#85888c", "share": 1.0}]
    if len(pixels) > 3000:
        pixels = pixels[np.linspace(0, len(pixels) - 1, 3000).astype(int)]
    pixels = pixels.astype(np.float64)
    lab = rgb_to_lab(pixels)

    # Farthest-point start keeps the result repeatable for the same photo.
    centers = [np.median(lab, axis=0)]
    while len(centers) < k:
        gap = np.min([np.linalg.norm(lab - c, axis=1) for c in centers], axis=0)
        centers.append(lab[gap.argmax()])
    centers = np.array(centers)
    for _ in range(12):
        label = np.linalg.norm(lab[:, None] - centers[None], axis=2).argmin(axis=1)
        for i in range(k):
            if (label == i).any():
                centers[i] = lab[label == i].mean(axis=0)

    groups: list[dict] = []
    for i in sorted(range(k), key=lambda i: -(label == i).sum()):
        chosen = pixels[label == i]
        share = len(chosen) / len(pixels)
        if share < 0.06:
            continue
        near = next((g for g in groups if np.linalg.norm(g["lab"] - centers[i]) < 12), None)
        if near:
            near["share"] += share
            continue
        rgb = chosen.mean(axis=0).round().astype(int)
        groups.append({"hex": "#%02x%02x%02x" % tuple(rgb), "share": share, "lab": centers[i]})
    total = sum(g["share"] for g in groups)
    groups.sort(key=lambda g: -g["share"])
    return [{"hex": g["hex"], "share": round(g["share"] / total, 3)} for g in groups]


def palette_distance(a: list[dict], b: list[dict]) -> float:
    """0 = same colours. Lightness counts less, because photos differ in exposure."""
    weight = np.array([0.7, 1.0, 1.0])

    def one_way(src, dst):
        targets = [hex_to_lab(c["hex"]) * weight for c in dst]
        return sum(
            c["share"] * min(float(np.linalg.norm(hex_to_lab(c["hex"]) * weight - t)) for t in targets)
            for c in src
        )

    main = float(np.linalg.norm((hex_to_lab(a[0]["hex"]) - hex_to_lab(b[0]["hex"])) * weight))
    return 0.5 * main + 0.25 * one_way(a, b) + 0.25 * one_way(b, a)
