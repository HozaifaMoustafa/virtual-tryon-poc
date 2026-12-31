"""REST API for the closet app, under /api/closet."""

import json
import uuid
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field, field_validator

from config import get_settings

from . import vision
from .color import color_name
from .db import connect, media_path, to_dict
from .pinterest import PinError, fetch_pin
from .styling import LABELS, WASH_AFTER, compare_look, outfit_advice

router = APIRouter(prefix="/api/closet")

Category = Literal["top", "bottom", "dress", "outerwear", "shoes", "bag", "accessory"]
Status = Literal["ready", "dirty", "washing"]
Name = Annotated[str, Field(min_length=1, max_length=60)]
Num = Annotated[float, Field(allow_inf_nan=False)]


class ItemPatch(BaseModel):
    name: Name | None = None
    category: Category | None = None
    wash_after: int | None = Field(None, ge=0, le=100)


class CutoutIn(BaseModel):
    mode: Literal["object", "garment", "none"]


class StatusIn(BaseModel):
    ids: list[int]
    status: Status


class IdsIn(BaseModel):
    ids: list[int]


class ItemState(BaseModel):
    id: int
    status: Status
    wears: int = Field(ge=0)
    last_worn: str | None


class PlacedPiece(BaseModel):
    item_id: int
    x: Num
    y: Num
    w: Num = Field(gt=0)
    r: Num = 0


class Layout(BaseModel):
    aspect: Num = Field(gt=0)
    on_photo: bool = False
    pieces: list[PlacedPiece] = Field(min_length=1, max_length=30)


class OutfitIn(BaseModel):
    name: Name
    layout: Layout


class LookPieceIn(BaseModel):
    category: Category
    box: list[Annotated[float, Field(ge=0, le=1)]] = Field(min_length=4, max_length=4)

    @field_validator("box")
    @classmethod
    def ordered(cls, box):
        if box[2] - box[0] < 0.01 or box[3] - box[1] < 0.01:
            raise ValueError("box is too small")
        return box


class NoteIn(BaseModel):
    note: str = Field(max_length=2000)


# --- helpers ---------------------------------------------------------------

def read_photo(file: UploadFile) -> Image.Image:
    limit = get_settings().MAX_UPLOAD_SIZE_MB
    data = file.file.read(limit * 1024 * 1024 + 1)
    if len(data) > limit * 1024 * 1024:
        raise HTTPException(413, f"That photo is over {limit} MB.")
    return open_photo(data)


def open_photo(data: bytes) -> Image.Image:
    try:
        return vision.load_photo(data)
    except vision.BadImage as exc:
        raise HTTPException(422, str(exc)) from exc


def save_image(image: Image.Image) -> str:
    name = f"{uuid.uuid4().hex}.webp"
    image.save(media_path(name), "WEBP", quality=88)
    return name


def remove_media(*names: str) -> None:
    for name in names:
        media_path(name).unlink(missing_ok=True)


def get_or_404(conn, table: str, row_id: int) -> dict:
    row = conn.execute(f"SELECT * FROM {table} WHERE id = ?", (row_id,)).fetchone()
    if not row:
        raise HTTPException(404, "That's no longer in your closet.")
    return to_dict(row)


def all_rows(conn, table: str) -> list[dict]:
    return [to_dict(r) for r in conn.execute(f"SELECT * FROM {table} ORDER BY id DESC")]


def rows_by_id(conn, ids: list[int]) -> list[dict]:
    marks = ",".join("?" * len(ids))
    return [to_dict(r) for r in conn.execute(f"SELECT * FROM items WHERE id IN ({marks})", ids)]


def states(items: list[dict]) -> list[dict]:
    return [{k: i[k] for k in ("id", "status", "wears", "last_worn")} for i in items]


def with_matches(conn, look: dict) -> dict:
    return {**look, "result": compare_look(look["pieces"], all_rows(conn, "items"))}


# --- everything the app needs at start -------------------------------------

@router.get("")
def overview():
    with connect() as conn:
        profile = conn.execute("SELECT * FROM profile").fetchone()
        return {
            "items": all_rows(conn, "items"),
            "outfits": all_rows(conn, "outfits"),
            "inspirations": all_rows(conn, "inspirations"),
            "profile": to_dict(profile) if profile else None,
            "models_ready": vision.models_ready(),
        }


@router.get("/media/{name}")
def media(name: str):
    path = media_path(name)
    if path.name != name or not path.is_file():
        raise HTTPException(404, "Picture not found.")
    return FileResponse(path, headers={"Cache-Control": "private, max-age=31536000, immutable"})


# --- closet ----------------------------------------------------------------

@router.post("/items", status_code=201)
def add_item(photo: Annotated[UploadFile, File()], category: Annotated[Category | None, Form()] = None):
    image = read_photo(photo)
    category = category or vision.guess_category(image)
    cutout, colors = vision.make_cutout(image, "object", category)
    name = f"{color_name(colors[0]['hex'])} {LABELS[category]}".capitalize()
    with connect() as conn:
        row_id = conn.execute(
            "INSERT INTO items (name, category, photo, cutout, colors, wash_after) VALUES (?, ?, ?, ?, ?, ?)",
            (name, category, save_image(image), save_image(cutout), json.dumps(colors), WASH_AFTER[category]),
        ).lastrowid
        return get_or_404(conn, "items", row_id)


@router.patch("/items/{item_id}")
def edit_item(item_id: int, patch: ItemPatch):
    with connect() as conn:
        item = get_or_404(conn, "items", item_id)
        new = patch.model_dump(exclude_none=True)
        category = new.get("category", item["category"])
        if category != item["category"]:
            # Follow the new category unless the person has set their own values.
            if "wash_after" not in new and item["wash_after"] == WASH_AFTER[item["category"]]:
                new["wash_after"] = WASH_AFTER[category]
            auto = color_name(item["colors"][0]["hex"])
            if "name" not in new and item["name"] == f"{auto} {LABELS[item['category']]}".capitalize():
                new["name"] = f"{auto} {LABELS[category]}".capitalize()
        for key, value in new.items():  # keys come from ItemPatch's fields only
            conn.execute(f"UPDATE items SET {key} = ? WHERE id = ?", (value, item_id))
        return get_or_404(conn, "items", item_id)


@router.post("/items/{item_id}/cutout")
def recut_item(item_id: int, body: CutoutIn):
    with connect() as conn:
        item = get_or_404(conn, "items", item_id)
    with Image.open(media_path(item["photo"])) as stored:
        image = stored.convert("RGB")
    try:
        cutout, colors = vision.make_cutout(image, body.mode, item["category"])
    except vision.BadImage as exc:
        raise HTTPException(422, str(exc)) from exc
    with connect() as conn:
        conn.execute("UPDATE items SET cutout = ?, colors = ? WHERE id = ?",
                     (save_image(cutout), json.dumps(colors), item_id))
        updated = get_or_404(conn, "items", item_id)
    remove_media(item["cutout"])
    return updated


@router.delete("/items/{item_id}", status_code=204)
def delete_item(item_id: int):
    with connect() as conn:
        item = get_or_404(conn, "items", item_id)
        conn.execute("DELETE FROM items WHERE id = ?", (item_id,))
        for outfit in all_rows(conn, "outfits"):
            layout = outfit["layout"]
            kept = [p for p in layout["pieces"] if p["item_id"] != item_id]
            if not kept:
                conn.execute("DELETE FROM outfits WHERE id = ?", (outfit["id"],))
            elif len(kept) < len(layout["pieces"]):
                conn.execute("UPDATE outfits SET layout = ? WHERE id = ?",
                             (json.dumps({**layout, "pieces": kept}), outfit["id"]))
    remove_media(item["photo"], item["cutout"])


# --- laundry ---------------------------------------------------------------

@router.post("/status")
def set_status(body: StatusIn):
    """Move pieces between ready, dirty and washing. Clean pieces start at 0 wears."""
    with connect() as conn:
        before = states(rows_by_id(conn, body.ids))
        for item in before:
            wears = 0 if body.status == "ready" else item["wears"]
            conn.execute("UPDATE items SET status = ?, wears = ? WHERE id = ?", (body.status, wears, item["id"]))
        return {"items": rows_by_id(conn, body.ids), "undo": before}


@router.post("/wear")
def wear(body: IdsIn):
    """Log a wear today. Pieces that reach their limit move to the laundry."""
    today = date.today().isoformat()
    with connect() as conn:
        items = rows_by_id(conn, body.ids)
        for item in items:
            if item["last_worn"] == today:  # tapping twice in a day counts once
                continue
            wears = item["wears"] + 1
            full = item["wash_after"] and wears >= item["wash_after"]
            conn.execute("UPDATE items SET wears = ?, last_worn = ?, status = ? WHERE id = ?",
                         (wears, today, "dirty" if full else item["status"], item["id"]))
        return {"items": rows_by_id(conn, body.ids), "undo": states(items)}


@router.post("/undo")
def undo(body: list[ItemState]):
    with connect() as conn:
        for s in body:
            conn.execute("UPDATE items SET status = ?, wears = ?, last_worn = ? WHERE id = ?",
                         (s.status, s.wears, s.last_worn, s.id))
        return {"items": rows_by_id(conn, [s.id for s in body])}


# --- dressing room ---------------------------------------------------------

@router.post("/advice")
def advice(body: IdsIn):
    with connect() as conn:
        return outfit_advice(rows_by_id(conn, body.ids), all_rows(conn, "items"))


@router.post("/outfits", status_code=201)
def save_outfit(body: OutfitIn):
    with connect() as conn:
        for piece in body.layout.pieces:
            get_or_404(conn, "items", piece.item_id)
        row_id = conn.execute("INSERT INTO outfits (name, layout) VALUES (?, ?)",
                              (body.name, body.layout.model_dump_json())).lastrowid
        return get_or_404(conn, "outfits", row_id)


@router.delete("/outfits/{outfit_id}", status_code=204)
def delete_outfit(outfit_id: int):
    with connect() as conn:
        get_or_404(conn, "outfits", outfit_id)
        conn.execute("DELETE FROM outfits WHERE id = ?", (outfit_id,))


@router.post("/profile")
def set_profile(photo: Annotated[UploadFile, File()]):
    """Your own photo. Where your clothes sit in it is used to place pieces."""
    image = read_photo(photo)
    regions = {p["category"]: p["box"] for p in vision.detect_pieces(image)}
    with connect() as conn:
        old = conn.execute("SELECT photo FROM profile").fetchone()
        conn.execute("INSERT OR REPLACE INTO profile (id, photo, aspect, regions) VALUES (1, ?, ?, ?)",
                     (save_image(image), image.width / image.height, json.dumps(regions)))
        profile = to_dict(conn.execute("SELECT * FROM profile").fetchone())
    if old:
        remove_media(old["photo"])
    return profile


@router.delete("/profile", status_code=204)
def delete_profile():
    with connect() as conn:
        old = conn.execute("SELECT photo FROM profile").fetchone()
        conn.execute("DELETE FROM profile")
    if old:
        remove_media(old["photo"])


# --- inspiration -----------------------------------------------------------

@router.post("/inspirations", status_code=201)
def add_inspiration(photo: Annotated[UploadFile | None, File()] = None,
                    url: Annotated[str | None, Form(max_length=2000)] = None):
    if photo:
        image = read_photo(photo)
    elif url:
        try:
            image = open_photo(fetch_pin(url))
        except PinError as exc:
            raise HTTPException(422, str(exc)) from exc
    else:
        raise HTTPException(422, "Add a photo or a Pinterest link.")
    pieces = [{"id": uuid.uuid4().hex[:8], **p} for p in vision.detect_pieces(image)]
    with connect() as conn:
        row_id = conn.execute("INSERT INTO inspirations (photo, pieces) VALUES (?, ?)",
                              (save_image(image), json.dumps(pieces))).lastrowid
        return with_matches(conn, get_or_404(conn, "inspirations", row_id))


@router.get("/inspirations/{look_id}")
def get_inspiration(look_id: int):
    with connect() as conn:
        return with_matches(conn, get_or_404(conn, "inspirations", look_id))


@router.post("/inspirations/{look_id}/pieces")
def mark_piece(look_id: int, body: LookPieceIn):
    with connect() as conn:
        look = get_or_404(conn, "inspirations", look_id)
    with Image.open(media_path(look["photo"])) as stored:
        colors = vision.colors_in_box(stored.convert("RGB"), body.box)
    piece = {"id": uuid.uuid4().hex[:8], **body.model_dump(), "colors": colors}
    return _change_pieces(look_id, lambda pieces: pieces + [piece])


@router.patch("/inspirations/{look_id}/pieces/{piece_id}")
def change_piece(look_id: int, piece_id: str, category: Category):
    return _change_pieces(look_id, lambda pieces: [
        {**p, "category": category} if p["id"] == piece_id else p for p in pieces])


@router.delete("/inspirations/{look_id}/pieces/{piece_id}")
def remove_piece(look_id: int, piece_id: str):
    return _change_pieces(look_id, lambda pieces: [p for p in pieces if p["id"] != piece_id])


def _change_pieces(look_id: int, change) -> dict:
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        look = get_or_404(conn, "inspirations", look_id)
        conn.execute("UPDATE inspirations SET pieces = ? WHERE id = ?",
                     (json.dumps(change(look["pieces"])), look_id))
        return with_matches(conn, get_or_404(conn, "inspirations", look_id))


@router.put("/inspirations/{look_id}/note", status_code=204)
def set_note(look_id: int, body: NoteIn):
    with connect() as conn:
        get_or_404(conn, "inspirations", look_id)
        conn.execute("UPDATE inspirations SET note = ? WHERE id = ?", (body.note, look_id))


@router.delete("/inspirations/{look_id}", status_code=204)
def delete_inspiration(look_id: int):
    with connect() as conn:
        look = get_or_404(conn, "inspirations", look_id)
        conn.execute("DELETE FROM inspirations WHERE id = ?", (look_id,))
    remove_media(look["photo"])
