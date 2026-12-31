"""Download the two photo models (about 220 MB): python -m closet.download_models"""

import hashlib

import httpx

from .vision import CUTOUT_MODEL, GARMENT_MODEL, model_path

BASE = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/"
SHA256 = {
    CUTOUT_MODEL: "75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb",
    GARMENT_MODEL: "6d2cbc27bfbdc989e1fd325656d65902ecc6a3ccbe94b2d3655ec114efcb128e",
}


def main() -> None:
    for name, expected in SHA256.items():
        target = model_path(name)
        if target.exists():
            print(f"{name}: already here")
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        part, digest = target.with_suffix(".part"), hashlib.sha256()
        print(f"{name}: downloading...")
        with httpx.stream("GET", BASE + name, follow_redirects=True, timeout=60) as response:
            response.raise_for_status()
            with part.open("wb") as out:
                for chunk in response.iter_bytes():
                    digest.update(chunk)
                    out.write(chunk)
        if digest.hexdigest() != expected:
            part.unlink()
            raise SystemExit(f"{name}: checksum mismatch, download removed")
        part.replace(target)
        print(f"{name}: saved to {target}")


if __name__ == "__main__":
    main()
