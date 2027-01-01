"""Read a product page from the shop a piece was bought from.

The address comes from the person using the app, so every connection is limited
to https on the public internet: names are resolved here, private and local
addresses are refused, and the checked address is the one connected to. The
same applies to every redirect and every picture.
"""

import ipaddress
import json
import re
import socket
import ssl
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import httpcore
import httpx

MAX_PAGE = 6 * 1024 * 1024
MAX_IMAGE = 15 * 1024 * 1024
MAX_IMAGES = 12
BLOCKED = "This shop doesn't let apps read its page. Save the picture from the shop and add it as a photo instead."
# Words in a product name that settle what kind of piece it is. First match wins.
WORDS = [
    ("dress", r"dress|gown|abaya|kaftan|caftan|jumpsuit|galabeya|jilbab"),
    ("outerwear", r"jacket|coat|blazer|parka|trench|overshirt|gilet|puffer|bomber"),
    ("shoes", r"shoes?|sneakers?|trainers?|boots?|heels?|sandals?|loafers?|flats|mules|slippers?|pumps"),
    ("bag", r"bag|tote|backpack|clutch|purse|crossbody"),
    ("accessory", r"scarf|hijab|belt|hat|cap|beanie|necklace|earrings?|bracelet|ring|watch|sunglasses|tie|gloves|socks"),
    ("bottom", r"trousers?|pants?|jeans?|skirt|shorts|leggings?|joggers?|chinos?|culottes|sweatpants"),
    ("top", r"shirt|t-?shirt|tee|top|blouse|sweater|jumper|hoodie|sweatshirt|cardigan|polo|tank|camisole|tunic|knit|pullover|turtleneck"),
]


class StoreError(ValueError):
    pass


def category_from_name(name: str) -> str | None:
    return next((c for c, words in WORDS if re.search(rf"\b(?:{words})\b", name.lower())), None)


def public_address(host: str) -> str:
    """An address for the host, refusing anything that isn't on the public internet."""
    try:
        found = [info[4][0] for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]
    except OSError as exc:
        raise httpcore.ConnectError("Unknown host") from exc
    if not found or not all(ipaddress.ip_address(a.split("%")[0]).is_global for a in found):
        raise StoreError("That link doesn't lead to a public shop page.")
    return found[0]


class _PublicOnly(httpcore.NetworkBackend):
    def __init__(self):
        self._real = httpcore.SyncBackend()

    def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        return self._real.connect_tcp(public_address(host), port, timeout, local_address, socket_options)


class _PublicTransport(httpx.HTTPTransport):
    def __init__(self):
        super().__init__()
        self._pool = httpcore.ConnectionPool(ssl_context=ssl.create_default_context(), network_backend=_PublicOnly())


def _client(transport: httpx.BaseTransport | None) -> httpx.Client:
    return httpx.Client(timeout=15, transport=transport or _PublicTransport(), trust_env=False, headers={
        "User-Agent": "Mozilla/5.0", "Accept-Language": "en", "Accept": "text/html,image/webp,image/jpeg,image/png,*/*;q=0.5"})


def _check(url: str) -> None:
    parts = urlparse(url)
    if parts.scheme != "https" or not parts.hostname or parts.port not in (None, 443) or parts.username:
        raise StoreError("Paste the full https link of the product page.")


def _get(client: httpx.Client, url: str, limit: int) -> tuple[str, str, bytes]:
    for _ in range(6):
        _check(url)
        with client.stream("GET", url) as response:
            if response.is_redirect:
                url = urljoin(url, response.headers.get("location", ""))
                continue
            if response.status_code >= 400:
                raise StoreError("That page no longer exists." if response.status_code in (404, 410) else BLOCKED)
            body = bytearray()
            for chunk in response.iter_bytes():
                body += chunk
                if len(body) > limit:
                    raise StoreError("That page or picture is too large.")
            return url, response.headers.get("content-type", ""), bytes(body)
    raise StoreError("That link redirects too many times.")


def _fetch(url: str, limit: int, transport) -> tuple[str, str, bytes]:
    try:
        with _client(transport) as client:
            return _get(client, url, limit)
    except (httpx.HTTPError, httpx.InvalidURL, httpcore.ConnectError) as exc:
        raise StoreError("Couldn't reach that shop. Check the link, or add the picture as a photo.") from exc


class _Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta: list[tuple[str, str]] = []
        self.blocks: list[str] = []
        self.title = ""
        self._in = None

    def handle_starttag(self, tag, attrs):
        a = {k: v or "" for k, v in attrs}
        if tag == "meta" and a.get("content"):
            self.meta.append(((a.get("property") or a.get("name") or "").lower(), a["content"].strip()))
        elif tag == "title" and not self.title:
            self._in = "title"
        elif tag == "script" and a.get("type", "").lower() == "application/ld+json":
            self._in = "json"
            self.blocks.append("")

    def handle_endtag(self, tag):
        self._in = None

    def handle_data(self, data):
        if self._in == "title":
            self.title += data
        elif self._in == "json":
            self.blocks[-1] += data

    def first(self, *names: str) -> str:
        return next((v for n in names for k, v in self.meta if k == n), "")


def _find_product(node):
    if isinstance(node, list):
        return next((p for n in node if (p := _find_product(n))), None)
    if isinstance(node, dict):
        kind = node.get("@type")
        if {"Product", "ProductGroup"} & set(kind if isinstance(kind, list) else [kind]):
            return node
        return _find_product([v for v in node.values() if isinstance(v, (dict, list))])
    return None


def _first(value):
    return (value[0] if value else {}) if isinstance(value, list) else value


def _text(value) -> str:
    value = _first(value)
    if isinstance(value, dict):
        value = value.get("name") or ""
    return " ".join(str(value or "").split())


def _pictures(value) -> list[str]:
    if isinstance(value, list):
        return [u for v in value for u in _pictures(v)]
    if isinstance(value, dict):
        return _pictures(value.get("contentUrl") or value.get("url"))
    return [value] if isinstance(value, str) else []


def parse_product(html: str, url: str) -> dict:
    page = _Page()
    page.feed(html)
    product = {}
    for block in page.blocks:
        try:
            product = _find_product(json.loads(block, strict=False)) or {}
        except (ValueError, RecursionError):
            continue
        if product:
            break
    variant = _first(product.get("hasVariant")) or {}
    offer = _first(product.get("offers") or (variant.get("offers") if isinstance(variant, dict) else None)) or {}
    offer = offer if isinstance(offer, dict) else {}
    spec = _first(offer.get("priceSpecification")) or {}
    amount = offer.get("price") or offer.get("lowPrice") or (spec.get("price") if isinstance(spec, dict) else None) \
        or page.first("product:price:amount", "og:price:amount")
    currency = offer.get("priceCurrency") or page.first("product:price:currency", "og:price:currency")
    images = _pictures(product.get("image")) + [v for k, v in page.meta if k in ("og:image", "og:image:secure_url", "twitter:image")]
    found = []
    for link in images:
        link = urljoin(url, link.strip())
        link = "https://" + link[7:] if link.startswith("http://") else link
        if link.startswith("https://") and link not in found:
            found.append(link)
    name = _text(product.get("name")) or page.first("og:title", "twitter:title") or " ".join(page.title.split())
    return {
        "name": name[:60].strip(), "brand": (_text(product.get("brand")) or page.first("product:brand", "og:site_name"))[:60],
        "price": f"{amount} {currency}".strip()[:30] if amount else "", "url": url,
        "images": found[:MAX_IMAGES], "category": category_from_name(name),
    }


def read_product(url: str, transport: httpx.BaseTransport | None = None) -> dict:
    url = url.strip()
    url = url if "://" in url else "https://" + url
    final, kind, body = _fetch(url, MAX_IMAGE, transport)
    if kind.startswith("image/"):
        return {"name": "", "brand": "", "price": "", "url": final, "images": [final], "category": None}
    if len(body) > MAX_PAGE:
        raise StoreError("That page or picture is too large.")
    product = parse_product(body.decode("utf-8", "replace"), final)
    if not product["images"]:
        raise StoreError("No product pictures found on that page. Save the picture from the shop and add it as a photo.")
    return product


def fetch_picture(url: str, transport: httpx.BaseTransport | None = None) -> bytes:
    return _fetch(url, MAX_IMAGE, transport)[2]
