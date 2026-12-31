import io
from datetime import date

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

import config
from closet import vision
from closet.color import color_name, dominant_colors, palette_distance
from closet.pinterest import PinError, fetch_pin
from main import app

API = "/api/closet"
NAVY, RED, WHITE = (28, 39, 69), (198, 40, 40), (246, 246, 244)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(config.get_settings(), "DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr(config.get_settings(), "MODEL_DIR", str(tmp_path / "no-models"))
    return TestClient(app)


def photo(color, size=(300, 400), background=(225, 220, 205)):
    image = Image.new("RGB", size, background)
    ImageDraw.Draw(image).rectangle((75, 80, 225, 320), fill=color)
    buf = io.BytesIO()
    image.save(buf, "PNG")
    return {"photo": ("x.png", buf.getvalue(), "image/png")}


def add(client, color, category):
    r = client.post(f"{API}/items", files=photo(color), data={"category": category})
    assert r.status_code == 201, r.text
    return r.json()


def test_colours():
    assert color_name("#1c2745") == "navy"
    red = [{"hex": "#c62828", "share": 1}]
    assert palette_distance(red, red) == 0
    assert palette_distance(red, [{"hex": "#1c2745", "share": 1}]) > 40
    import numpy as np
    two = np.array([RED] * 700 + [WHITE] * 300)
    assert [round(c["share"], 1) for c in dominant_colors(two)] == [0.7, 0.3]


def test_add_item_removes_background_and_names_it(client):
    item = add(client, NAVY, "top")
    assert item["name"] == "Navy top" and item["status"] == "ready"
    cutout = Image.open(io.BytesIO(client.get(f"{API}/media/{item['cutout']}").content))
    assert cutout.mode == "RGBA" and cutout.width < 200  # cropped to the 150px piece


def test_bad_upload_is_refused(client):
    r = client.post(f"{API}/items", files={"photo": ("x.png", b"not a photo", "image/png")})
    assert r.status_code == 422
    assert client.get(f"{API}/media/..%2Fcloset.db").status_code == 404


def test_wear_moves_to_laundry_once_a_day_and_undo(client):
    top, bottom = add(client, NAVY, "top"), add(client, RED, "bottom")
    ids = {"ids": [top["id"], bottom["id"]]}
    first = client.post(f"{API}/wear", json=ids).json()
    state = {i["id"]: i for i in first["items"]}
    assert state[top["id"]]["status"] == "dirty"
    assert (state[bottom["id"]]["status"], state[bottom["id"]]["wears"]) == ("ready", 1)
    assert state[top["id"]]["last_worn"] == date.today().isoformat()
    again = client.post(f"{API}/wear", json=ids).json()
    assert {i["wears"] for i in again["items"]} == {1}
    undone = client.post(f"{API}/undo", json=first["undo"]).json()["items"]
    assert all(i["status"] == "ready" and i["wears"] == 0 and i["last_worn"] is None for i in undone)


def test_clean_resets_wears(client):
    top = add(client, NAVY, "top")
    client.post(f"{API}/wear", json={"ids": [top["id"]]})
    client.post(f"{API}/status", json={"ids": [top["id"]], "status": "washing"})
    item = client.post(f"{API}/status", json={"ids": [top["id"]], "status": "ready"}).json()["items"][0]
    assert (item["status"], item["wears"]) == ("ready", 0)


def test_category_change_updates_defaults_but_keeps_own_values(client):
    top = add(client, NAVY, "top")
    r = client.patch(f"{API}/items/{top['id']}", json={"category": "outerwear"}).json()
    assert (r["name"], r["wash_after"]) == ("Navy jacket", 8)
    client.patch(f"{API}/items/{top['id']}", json={"name": "Dad's coat", "wash_after": 20})
    r = client.patch(f"{API}/items/{top['id']}", json={"category": "top"}).json()
    assert (r["name"], r["wash_after"]) == ("Dad's coat", 20)


def test_inspiration_matches_marked_piece(client):
    navy, red = add(client, NAVY, "top"), add(client, RED, "top")
    look = client.post(f"{API}/inspirations", files=photo((32, 44, 78))).json()
    assert look["pieces"] == []  # no models: marked by hand
    url = f"{API}/inspirations/{look['id']}"
    look = client.post(f"{url}/pieces", json={"category": "top", "box": [0.25, 0.2, 0.75, 0.8]}).json()
    result = look["result"]["pieces"][0]
    assert result["pick"] == navy["id"]
    assert [m["item_id"] for m in result["matches"]] == [navy["id"], red["id"]]
    look = client.patch(f"{url}/pieces/{look['pieces'][0]['id']}?category=shoes").json()
    assert look["result"]["picks"] == [] and "Nothing in your closet" in look["result"]["pieces"][0]["comment"]


def test_advice(client):
    top, spare = add(client, NAVY, "top"), add(client, NAVY, "top")
    client.post(f"{API}/status", json={"ids": [top["id"]], "status": "washing"})
    tips = client.post(f"{API}/advice", json={"ids": [top["id"]]}).json()
    assert tips[0]["add"] == spare["id"] and "in the wash" in tips[0]["text"]
    assert any("bottom" in t["text"] for t in tips)
    full = [spare["id"], add(client, WHITE, "bottom")["id"], add(client, RED, "shoes")["id"]]
    assert [t["kind"] for t in client.post(f"{API}/advice", json={"ids": full}).json()] == ["good"]


def test_deleting_item_cleans_outfits_and_files(client):
    a, b = add(client, NAVY, "top"), add(client, RED, "bottom")
    place = lambda i: {"item_id": i["id"], "x": 0.5, "y": 0.5, "w": 0.4}
    for pieces in ([place(a), place(b)], [place(a)]):
        r = client.post(f"{API}/outfits", json={"name": "Look", "layout": {"aspect": 0.75, "pieces": pieces}})
        assert r.status_code == 201
    assert client.delete(f"{API}/items/{a['id']}").status_code == 204
    outfits = client.get(API).json()["outfits"]
    assert [[p["item_id"] for p in o["layout"]["pieces"]] for o in outfits] == [[b["id"]]]
    assert client.get(f"{API}/media/{a['photo']}").status_code == 404


def test_pinterest_only_contacts_pinterest():
    seen = []

    def handler(request):
        seen.append(request.url.host)
        if request.url.host == "pin.it":
            return httpx.Response(302, headers={"location": "https://www.pinterest.com/pin/1/"})
        if request.url.host == "www.pinterest.com":
            return httpx.Response(200, text='<meta content="https://i.pinimg.com/a.jpg" property="og:image"/>')
        return httpx.Response(200, content=b"picture")

    assert fetch_pin("pin.it/abc", httpx.MockTransport(handler)) == b"picture"
    assert seen == ["pin.it", "www.pinterest.com", "i.pinimg.com"]
    for bad in ("http://localhost/x", "https://127.0.0.1", "https://pinterest.com.evil.io/", "https://evilpinterest.com"):
        with pytest.raises(PinError):
            fetch_pin(bad)
    to_local = httpx.MockTransport(lambda r: httpx.Response(302, headers={"location": "http://127.0.0.1:8000/"}))
    with pytest.raises(PinError):
        fetch_pin("https://pin.it/abc", to_local)


def test_closet_page_and_existing_api_both_served(client):
    assert "My closet" in client.get("/").text
    assert client.get("/health").json()["status"] == "ok"
    assert vision.models_ready() is False
