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
from .store import StoreError, category_from_name, fetch_picture, read_product
from .styling import LABELS, WASH_AFTER, compare_look, outfit_advice, suggest_looks

router = APIRouter(prefix="/api/closet")

Category = Literal["top", "bottom", "dress", "outerwear", "shoes", "bag", "accessory"]
Status = Literal["ready", "dirty", "washing"]
Name = Annotated[str, Field(min_length=1, max_length=60)]
Short = Annotated[str, Field(max_length=60)]
Link = Annotated[str, Field(max_length=2000, pattern=r"^(https://.*)?$")]


class ItemPatch(BaseModel):
    name: Name | None = None
    category: Category | None = None
    wash_after: int | None = Field(None, ge=0, le=100)
    favourite: bool | None = None
    brand: Short | None = None
    price: Short | None = None
    store_url: Link | None = None


class CutoutIn(BaseModel):
    mode: Literal["auto", "object", "garment", "none"]


class PhotoIn(BaseModel):
    photo: str


class BackIn(BaseModel):
    photo: str | None


class StoreIn(BaseModel):
    url: Annotated[str, Field(min_length=4, max_length=2000)]


class StoreItemIn(BaseModel):
    url: Link
    name: Short = ""
    brand: Short = ""
    price: Short = ""
    category: Category | None = None
    images: list[Link] = Field(min_length=1, max_length=8)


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


class OutfitIn(BaseModel):
    name: Name
    ids: list[int] = Field(min_length=1, max_length=30)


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


def remove_media(*names: str | None) -> None:
    for name in filter(None, names):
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


def cut(image: Image.Image, mode: str, category: str):
    try:
        return vision.make_cutout(image, mode, category)
    except vision.BadImage as exc:
        raise HTTPException(422, str(exc)) from exc


def stored(name: str) -> Image.Image:
    with Image.open(media_path(name)) as image:
        return image.convert("RGB")


def own_photo(item: dict, name: str) -> None:
    if name != item["photo"] and name not in item["photos"]:
        raise HTTPException(404, "That picture is no longer on this piece.")


def auto_name(colors: list[dict], category: str) -> str:
    return f"{color_name(colors[0]['hex'])} {LABELS[category]}".capitalize()


def create_item(images: list[Image.Image], category: str | None, name: str = "", **extra) -> dict:
    """Save a new piece. The first picture is the one cut out and worn."""
    category = category or vision.guess_category(images[0])
    cutout, colors = cut(images[0], "auto", category)
    row = {"name": name or auto_name(colors, category), "category": category,
           "photo": save_image(images[0]), "cutout": save_image(cutout), "colors": json.dumps(colors),
           "wash_after": WASH_AFTER[category], "photos": json.dumps([save_image(i) for i in images[1:]]), **extra}
    with connect() as conn:  # column names come from this function's callers only
        row_id = conn.execute(f"INSERT INTO items ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})",
                              list(row.values())).lastrowid
        return get_or_404(conn, "items", row_id)


def with_matches(conn, look: dict) -> dict:
    return {**look, "result": compare_look(look["pieces"], all_rows(conn, "items"))}


# --- everything the app needs at start -------------------------------------

@router.get("")
def overview():
    with connect() as conn:
        return {
            "items": all_rows(conn, "items"),
            "outfits": all_rows(conn, "outfits"),
            "inspirations": all_rows(conn, "inspirations"),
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
    return create_item([read_photo(photo)], category)


@router.post("/store")
def look_up_product(body: StoreIn):
    """What a shop's product page says about a piece, before anything is saved."""
    try:
        return read_product(body.url)
    except StoreError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/items/from-store", status_code=201)
def add_from_store(body: StoreItemIn):
    try:
        images = [open_photo(fetch_picture(link)) for link in body.images]
    except StoreError as exc:
        raise HTTPException(422, str(exc)) from exc
    category = body.category or category_from_name(body.name)
    return create_item(images, category, body.name.strip(), brand=body.brand, price=body.price, store_url=body.url)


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
            if "name" not in new and item["name"] == auto_name(item["colors"], item["category"]):
                new["name"] = auto_name(item["colors"], category)
        for key, value in new.items():  # keys come from ItemPatch's fields only
            conn.execute(f"UPDATE items SET {key} = ? WHERE id = ?", (value, item_id))
        return get_or_404(conn, "items", item_id)


def use_photo(item_id: int, name: str | None, mode: str) -> dict:
    """Cut the piece out of one of its pictures (None = the main one) and wear that."""
    with connect() as conn:
        item = get_or_404(conn, "items", item_id)
    name = name or item["photo"]
    own_photo(item, name)
    cutout, colors = cut(stored(name), mode, item["category"])
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = get_or_404(conn, "items", item_id)
        own_photo(item, name)
        rest = [p for p in [item["photo"], *item["photos"]] if p != name]
        title = item["name"]
        if title == auto_name(item["colors"], item["category"]):
            title = auto_name(colors, item["category"])
        conn.execute("UPDATE items SET name = ?, photo = ?, photos = ?, cutout = ?, colors = ? WHERE id = ?",
                     (title, name, json.dumps(rest), save_image(cutout), json.dumps(colors), item_id))
        updated = get_or_404(conn, "items", item_id)
    remove_media(item["cutout"])
    return updated


@router.post("/items/{item_id}/cutout")
def recut_item(item_id: int, body: CutoutIn):
    return use_photo(item_id, None, body.mode)


@router.post("/items/{item_id}/main")
def set_main_photo(item_id: int, body: PhotoIn):
    return use_photo(item_id, body.photo, "auto")


@router.post("/items/{item_id}/photos", status_code=201)
def add_photos(item_id: int, photo: Annotated[list[UploadFile], File(max_length=10)]):
    with connect() as conn:
        get_or_404(conn, "items", item_id)
    names = [save_image(image) for image in [read_photo(p) for p in photo]]
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = get_or_404(conn, "items", item_id)
        conn.execute("UPDATE items SET photos = ? WHERE id = ?", (json.dumps(item["photos"] + names), item_id))
        return get_or_404(conn, "items", item_id)


@router.delete("/items/{item_id}/photos/{name}")
def delete_photo(item_id: int, name: str):
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = get_or_404(conn, "items", item_id)
        if name not in item["photos"]:
            raise HTTPException(409, "Choose another main picture before removing this one.")
        conn.execute("UPDATE items SET photos = ? WHERE id = ?",
                     (json.dumps([p for p in item["photos"] if p != name]), item_id))
        if item["back_photo"] == name:
            conn.execute("UPDATE items SET back_photo = NULL, back = NULL WHERE id = ?", (item_id,))
        updated = get_or_404(conn, "items", item_id)
    remove_media(name, item["back"] if item["back_photo"] == name else None)
    return updated


@router.post("/items/{item_id}/back")
def set_back_photo(item_id: int, body: BackIn):
    """Mark one picture as the back of the piece, so it shows when the figure turns."""
    with connect() as conn:
        item = get_or_404(conn, "items", item_id)
    back = None
    if body.photo:
        own_photo(item, body.photo)
        back = save_image(cut(stored(body.photo), "auto", item["category"])[0])
    with connect() as conn:
        conn.execute("UPDATE items SET back_photo = ?, back = ? WHERE id = ?", (body.photo, back, item_id))
        updated = get_or_404(conn, "items", item_id)
    remove_media(item["back"])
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
    remove_media(item["photo"], item["cutout"], item["back"], *item["photos"])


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


@router.get("/suggestions")
def suggestions(seed: int = 0):
    """Looks made only from pieces that are ready to wear."""
    with connect() as conn:
        return suggest_looks([i for i in all_rows(conn, "items") if i["status"] == "ready"], seed)


@router.post("/outfits", status_code=201)
def save_outfit(body: OutfitIn):
    with connect() as conn:
        for item_id in body.ids:
            get_or_404(conn, "items", item_id)
        layout = {"pieces": [{"item_id": i} for i in dict.fromkeys(body.ids)]}
        row_id = conn.execute("INSERT INTO outfits (name, layout) VALUES (?, ?)", (body.name, json.dumps(layout))).lastrowid
        return get_or_404(conn, "outfits", row_id)


@router.delete("/outfits/{outfit_id}", status_code=204)
def delete_outfit(outfit_id: int):
    with connect() as conn:
        get_or_404(conn, "outfits", outfit_id)
        conn.execute("DELETE FROM outfits WHERE id = ?", (outfit_id,))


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
