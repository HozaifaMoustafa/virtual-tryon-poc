"""Matching closet pieces to an inspiration photo, and outfit advice."""

import math

from .color import color_name, hex_to_lab, palette_distance

CATEGORIES = ["top", "bottom", "dress", "outerwear", "shoes", "bag", "accessory"]
LABELS = {"top": "top", "bottom": "bottom", "dress": "dress", "outerwear": "jacket",
          "shoes": "shoes", "bag": "bag", "accessory": "accessory"}
# Wears before a piece needs washing. 0 = never flagged.
WASH_AFTER = {"top": 1, "bottom": 3, "dress": 1, "outerwear": 8, "shoes": 0, "bag": 0, "accessory": 0}
# A photo can't always tell a shirt from a jacket, so each may stand in for the other.
STAND_INS = {"top": "outerwear", "outerwear": "top"}
GOOD_MATCH = 30.0


def match_piece(piece: dict, items: list[dict], limit: int = 6) -> list[dict]:
    """Closest closet pieces, best first. Ready pieces win a near tie."""
    found = []
    for item in items:
        gap = palette_distance(piece["colors"], item["colors"])
        if item["category"] != piece["category"]:
            if STAND_INS.get(piece["category"]) != item["category"]:
                continue
            gap += 5
        closeness = "very close" if gap < 12 else "close" if gap < 21 else "similar" if gap < GOOD_MATCH else "different"
        found.append({"item_id": item["id"], "distance": round(gap, 1), "closeness": closeness,
                      "ready": item["status"] == "ready"})
    found.sort(key=lambda m: m["distance"] + (0 if m["ready"] else 6))
    return found[:limit]


def compare_look(pieces: list[dict], items: list[dict]) -> dict:
    """Match every piece of a look, pick one item for each, and say what's missing."""
    by_id = {i["id"]: i for i in items}
    used, comments, picks, results = set(), [], [], []
    for piece in pieces:
        matches = match_piece(piece, items)
        pick = next((m for m in matches if m["closeness"] != "different" and m["item_id"] not in used), None)
        wanted = f"{color_name(piece['colors'][0]['hex'])} {LABELS[piece['category']]}"
        if pick:
            used.add(pick["item_id"])
            picks.append(pick["item_id"])
            item = by_id[pick["item_id"]]
            text = f"For the {wanted}, your {item['name']} is a {pick['closeness']} colour match."
            if not pick["ready"]:
                text = text[:-1] + ", but it isn't clean yet."
        else:
            text = f"Nothing in your closet is close to the {wanted}."
        comments.append(text)
        results.append({"matches": matches, "pick": pick["item_id"] if pick else None, "comment": text})
    return {"pieces": results, "picks": picks, "matched": len(picks), "total": len(pieces)}


def _hue(value: str) -> tuple[float, float]:
    _, a, b = hex_to_lab(value)
    return math.hypot(a, b), math.degrees(math.atan2(b, a)) % 360


def outfit_advice(chosen: list[dict], items: list[dict]) -> list[dict]:
    """Short, specific tips. kind: fix (something to change) or good."""
    if not chosen:
        return []
    tips: list[dict] = []
    count = {c: sum(i["category"] == c for i in chosen) for c in CATEGORIES}
    chosen_ids = {i["id"] for i in chosen}

    for item in chosen:
        if item["status"] == "ready":
            continue
        state = "in the wash" if item["status"] == "washing" else "waiting to be washed"
        others = [i for i in items if i["status"] == "ready" and i["id"] not in chosen_ids
                  and i["category"] == item["category"]]
        swap = min(others, key=lambda i: palette_distance(item["colors"], i["colors"]), default=None)
        if swap and palette_distance(item["colors"], swap["colors"]) >= GOOD_MATCH:
            swap = None
        text = f"{item['name']} is {state}."
        if swap:
            text += f" {swap['name']} is similar and ready."
        tips.append({"kind": "fix", "text": text, "remove": item["id"], "add": swap["id"] if swap else None})

    def fix(text):
        tips.append({"kind": "fix", "text": text, "remove": None, "add": None})

    if count["dress"] and count["bottom"]:
        fix("A dress and a separate bottom usually compete. Keep one.")
    if not count["dress"]:
        if not count["bottom"]:
            fix("Add a bottom to finish the outfit.")
        if not count["top"]:
            fix("Add a top" + (" under the jacket." if count["outerwear"] else " to finish the outfit."))
    if not count["shoes"]:
        fix("Pick shoes to finish the outfit.")

    strong = []
    for item in chosen:
        chroma, hue = _hue(item["colors"][0]["hex"])
        if chroma > 28:
            strong.append((item, hue))
    groups: list[float] = []
    for _, hue in strong:
        if all(min(abs(hue - g), 360 - abs(hue - g)) > 35 for g in groups):
            groups.append(hue)
    if len(groups) >= 3:
        names = ", ".join(i["name"] for i, _ in strong)
        fix(f"Several strong colours at once: {names}. Swap one for a neutral.")
    elif len(chosen) >= 2 and not any(t["kind"] == "fix" for t in tips):
        if not strong:
            text = "Every piece is neutral, so these all go together. A bag or accessory can add colour."
        elif len(strong) == 1:
            text = f"{strong[0][0]['name']} stands out and the rest stays neutral. That works well."
        elif len(groups) == 1:
            text = "The strong colours are from the same family, so they sit well together."
        else:
            text = "Two strong colours, balanced. Keep anything you add neutral."
        tips.append({"kind": "good", "text": text, "remove": None, "add": None})
    return tips
