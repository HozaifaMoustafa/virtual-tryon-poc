"""SQLite storage. One small file under DATA_DIR, next to the images."""

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from config import get_settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    photo TEXT NOT NULL,
    cutout TEXT NOT NULL,
    colors TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'dirty', 'washing')),
    wears INTEGER NOT NULL DEFAULT 0,
    wash_after INTEGER NOT NULL DEFAULT 1,
    last_worn TEXT
);
CREATE TABLE IF NOT EXISTS outfits (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    layout TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inspirations (
    id INTEGER PRIMARY KEY,
    photo TEXT NOT NULL,
    pieces TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT ''
);
"""
# Added after the first version. Older closets get these when they're next opened.
ITEM_COLUMNS = {
    "favourite": "INTEGER NOT NULL DEFAULT 0",
    "brand": "TEXT NOT NULL DEFAULT ''",
    "price": "TEXT NOT NULL DEFAULT ''",
    "store_url": "TEXT NOT NULL DEFAULT ''",
    "photos": "TEXT NOT NULL DEFAULT '[]'",  # extra pictures, besides the main one
    "back_photo": "TEXT",
    "back": "TEXT",  # cut-out of back_photo
}
JSON_COLUMNS = {"colors", "layout", "pieces", "photos"}


def data_dir() -> Path:
    path = Path(get_settings().DATA_DIR)
    (path / "media").mkdir(parents=True, exist_ok=True)
    return path


def media_path(name: str) -> Path:
    return data_dir() / "media" / name


def _upgrade(conn: sqlite3.Connection) -> None:
    have = {row["name"] for row in conn.execute("PRAGMA table_info(items)")}
    for name, kind in ITEM_COLUMNS.items():
        if name not in have:
            try:
                conn.execute(f"ALTER TABLE items ADD COLUMN {name} {kind}")
            except sqlite3.OperationalError as exc:  # another request got there first
                if "duplicate column" not in str(exc):
                    raise


@contextmanager
def connect():
    conn = sqlite3.connect(data_dir() / "closet.db")
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(SCHEMA)
        _upgrade(conn)
        with conn:
            yield conn
    finally:
        conn.close()


def to_dict(row: sqlite3.Row) -> dict:
    return {k: json.loads(row[k]) if k in JSON_COLUMNS else row[k] for k in row.keys()}
