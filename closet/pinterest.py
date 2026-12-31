"""Fetch the picture behind a Pinterest link.

Only Pinterest's own hosts are ever contacted, checked again on each redirect,
so a pasted link can't be used to reach anything else.
"""

import html
import re
from urllib.parse import urljoin, urlparse

import httpx

PAGE_HOST = re.compile(r"^(?:[a-z]{2,3}\.)?pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$")
MAX_BYTES = 15 * 1024 * 1024


class PinError(ValueError):
    pass


def _kind(url: str) -> str:
    parts = urlparse(url)
    host = (parts.hostname or "").lower()
    if parts.scheme == "https" and parts.port in (None, 443):
        if host == "i.pinimg.com":
            return "image"
        if host in ("pin.it", "api.pinterest.com") or PAGE_HOST.match(host):
            return "page"
    raise PinError("Paste a link from Pinterest, or save the picture and upload it.")


def _get(client: httpx.Client, url: str) -> tuple[str, bytes]:
    for _ in range(6):
        _kind(url)
        with client.stream("GET", url) as response:
            if response.is_redirect:
                url = urljoin(url, response.headers.get("location", ""))
                continue
            response.raise_for_status()
            body = b""
            for chunk in response.iter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    raise PinError("That picture is too large.")
            return url, body
    raise PinError("That Pinterest link redirects too many times.")


def fetch_pin(url: str, transport: httpx.BaseTransport | None = None) -> bytes:
    url = url.strip()
    if "://" not in url:
        url = "https://" + url
    _kind(url)
    try:
        with httpx.Client(timeout=15, transport=transport, headers={"User-Agent": "Mozilla/5.0"}) as client:
            final, body = _get(client, url)
            if _kind(final) == "image":
                return body
            page = body.decode("utf-8", "replace")
            for tag in re.findall(r"<meta\b[^>]*>", page):
                if re.search(r"""(?:property|name)=["']og:image["']""", tag):
                    link = re.search(r"""content=["']([^"']+)["']""", tag)
                    if link and _kind(html.unescape(link[1])) == "image":
                        return _get(client, html.unescape(link[1]))[1]
    except httpx.HTTPError as exc:
        raise PinError("Couldn't reach Pinterest. Save the picture and upload it instead.") from exc
    raise PinError("No picture found at that link. Save the picture and upload it instead.")
