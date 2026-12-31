"""
Virtual Try-On PoC — FastAPI Backend

Provides 6 REST endpoints:
  POST /api/calibrate-avatar  — Stage 1: Avatar Calibration via Inpainting
  POST /api/tryon-inner       — Stage 2: Inner Garment Try-On
  POST /api/tryon-outer       — Stage 3: Outer Garment Multi-Layering
  GET  /api/session/{id}      — Session state recovery
  DELETE /api/session/{id}    — Clear session
  GET  /health                — Health check

All Kie.ai calls follow the async task model: create -> poll -> download.
Implements Fallback Strategy 8.1 for Stage 3 parameter rejection.
"""

import asyncio
import base64
import io
import logging
import traceback
import uuid
from enum import Enum
from pathlib import Path
from typing import Optional

import httpx
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, status
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel

import config
from closet.api import router as closet_router
from config import Settings

settings: Settings = config.get_settings()

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger(__name__)

app = FastAPI(
    title="Virtual Try-On PoC",
    description="2D Layered Virtual Try-On pipeline via Kie.ai API",
    version="2.0.0",
)

# No CORS: the closet app is served from this same origin and Streamlit calls the
# API server-side, so other websites have no reason to read a personal closet.
app.include_router(closet_router)

app.mount("/outputs", StaticFiles(directory=settings.OUTPUT_DIR), name="outputs")


# ---------------------------------------------------------------------------
# Pydantic Models
# ---------------------------------------------------------------------------
class FitType(str, Enum):
    DEFAULT = "default"
    SKINNY = "skinny"
    ATHLETIC = "athletic"
    PLUS_SIZE = "plus-size"


class UserSession(BaseModel):
    session_id: str
    baseline_image: Optional[str] = None
    calibrated_image: Optional[str] = None
    inner_layer_image: Optional[str] = None
    final_image: Optional[str] = None
    height: Optional[int] = None
    weight: Optional[int] = None
    fit_type: Optional[FitType] = None


class CalibrateResponse(BaseModel):
    session_id: str
    calibrated_image_url: str


class TryOnResponse(BaseModel):
    session_id: str
    image_url: str


class ErrorResponse(BaseModel):
    error: str
    stage: Optional[str] = None
    detail: Optional[str] = None


# ---------------------------------------------------------------------------
# In-Memory Session Store
# ---------------------------------------------------------------------------
sessions: dict[str, UserSession] = {}


def get_or_create_session(session_id: str) -> UserSession:
    if session_id not in sessions:
        sessions[session_id] = UserSession(session_id=session_id)
    return sessions[session_id]


# ---------------------------------------------------------------------------
# Custom Exceptions
# ---------------------------------------------------------------------------
class KieApiError(Exception):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class KieTimeoutError(Exception):
    pass


# ---------------------------------------------------------------------------
# Kie.ai Client Helpers
# ---------------------------------------------------------------------------
async def call_kie_create(endpoint_key: str, payload: dict) -> str:
    url = f"{settings.KIE_BASE_URL}{endpoint_key}"
    headers = {
        "Authorization": f"Bearer {settings.KIE_API_KEY}",
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(timeout=settings.REQUEST_TIMEOUT) as client:
        try:
            response = await client.post(url, json=payload, headers=headers)
            response.raise_for_status()
        except httpx.TimeoutException as exc:
            logger.error("Kie.ai create task timed out: %s", exc)
            raise KieApiError("Kie.ai request timed out", status_code=504) from exc
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code
            body = exc.response.text
            logger.error("Kie.ai create task failed [%s]: %s", status_code, body)
            raise KieApiError(
                f"Kie.ai error {status_code}: {body}", status_code=status_code
            ) from exc

    data = response.json()
    task_id = data.get("task_id")
    if not task_id:
        logger.error("Kie.ai response missing task_id: %s", data)
        raise KieApiError("Kie.ai response did not contain task_id", status_code=502)

    logger.info("Kie.ai task created: task_id=%s", task_id)
    return task_id


async def poll_kie_task(task_id: str) -> dict:
    url = f"{settings.KIE_BASE_URL}{settings.KIE_TASK_STATUS_URL.format(task_id=task_id)}"
    headers = {"Authorization": f"Bearer {settings.KIE_API_KEY}"}

    async with httpx.AsyncClient(timeout=settings.REQUEST_TIMEOUT) as client:
        for attempt in range(1, settings.POLL_MAX_ATTEMPTS + 1):
            try:
                response = await client.get(url, headers=headers)
                response.raise_for_status()
            except httpx.TimeoutException:
                logger.warning(
                    "Poll attempt %s/%s timed out", attempt, settings.POLL_MAX_ATTEMPTS
                )
                await asyncio.sleep(settings.POLL_INTERVAL)
                continue
            except httpx.HTTPStatusError as exc:
                logger.warning(
                    "Poll attempt %s failed: %s", attempt, exc.response.status_code
                )
                await asyncio.sleep(settings.POLL_INTERVAL)
                continue

            data = response.json()
            task_status = data.get("status", "").lower()
            logger.info(
                "Poll attempt %s/%s — status: %s",
                attempt,
                settings.POLL_MAX_ATTEMPTS,
                task_status,
            )

            if task_status == "completed":
                logger.info("Task %s completed", task_id)
                return data
            elif task_status in ("failed", "error"):
                logger.error("Task %s failed: %s", task_id, data)
                raise KieApiError(f"Kie.ai task failed: {data}", status_code=502)

            sleep_time = min(
                settings.POLL_INTERVAL * (1.5 ** (attempt - 1)), 10.0
            )
            await asyncio.sleep(sleep_time)

    raise KieTimeoutError(
        f"Kie.ai task {task_id} did not complete within {settings.POLL_MAX_ATTEMPTS} poll attempts"
    )


async def download_result_image(url: str, save_path: Path) -> Path:
    for attempt in range(1, settings.DOWNLOAD_RETRIES + 1):
        try:
            async with httpx.AsyncClient(timeout=settings.REQUEST_TIMEOUT) as client:
                response = await client.get(url)
                response.raise_for_status()
                save_path.write_bytes(response.content)
                logger.info("Image downloaded to %s (attempt %s)", save_path, attempt)
                return save_path
        except Exception as exc:
            logger.warning(
                "Download attempt %s/%s failed: %s",
                attempt,
                settings.DOWNLOAD_RETRIES,
                exc,
            )
            if attempt < settings.DOWNLOAD_RETRIES:
                await asyncio.sleep(1.0)

    raise KieApiError(
        f"Failed to download image after {settings.DOWNLOAD_RETRIES} attempts",
        status_code=502,
    )


# ---------------------------------------------------------------------------
# Image Processing Helpers
# ---------------------------------------------------------------------------
def normalize_image(image_bytes: bytes, max_dim: int = settings.MAX_IMAGE_DIMENSION) -> bytes:
    image = Image.open(io.BytesIO(image_bytes))

    if image.mode in ("RGBA", "P") or image.mode != "RGB":
        image = image.convert("RGB")

    w, h = image.size
    if max(w, h) > max_dim:
        ratio = max_dim / max(w, h)
        new_size = (int(w * ratio), int(h * ratio))
        image = image.resize(new_size, Image.LANCZOS)

    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def encode_image_base64(image_bytes: bytes) -> str:
    b64 = base64.b64encode(image_bytes).decode("utf-8")
    return f"data:image/png;base64,{b64}"


def generate_body_mask(image_path: Path) -> bytes:
    image = Image.open(image_path)
    w, h = image.size
    mask = Image.new("L", (w, h), 255)

    preserve_height = int(h * settings.FACE_PRESERVE_RATIO)
    face_zone = Image.new("L", (w, preserve_height), 0)
    mask.paste(face_zone, (0, 0))

    buf = io.BytesIO()
    mask.save(buf, format="PNG")
    return buf.getvalue()


def build_calibration_prompt(
    height: int, weight: int, fit_type: str
) -> tuple[str, str]:
    prompt = settings.CALIBRATION_PROMPT_TEMPLATE.format(
        fit_type=fit_type,
        height=height,
        weight=weight,
    )
    negative_prompt = settings.CALIBRATION_NEGATIVE_PROMPT
    return prompt, negative_prompt


# ---------------------------------------------------------------------------
# Error Handler Helper
# ---------------------------------------------------------------------------
def handle_kie_error(exc: Exception, stage: str) -> HTTPException:
    if isinstance(exc, KieApiError):
        return HTTPException(
            status_code=exc.status_code,
            detail=ErrorResponse(error=str(exc), stage=stage).model_dump(),
        )
    if isinstance(exc, KieTimeoutError):
        return HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=ErrorResponse(error=str(exc), stage=stage).model_dump(),
        )
    if isinstance(exc, httpx.TimeoutException):
        return HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail=ErrorResponse(
                error="HTTP request timed out", stage=stage
            ).model_dump(),
        )
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if code == 429:
            return HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=ErrorResponse(
                    error="Kie.ai rate limit exceeded (429)", stage=stage
                ).model_dump(),
            )
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ErrorResponse(
                error=f"Kie.ai HTTP error {code}", stage=stage
            ).model_dump(),
        )

    logger.error("Unexpected error in %s: %s\n%s", stage, exc, traceback.format_exc())
    return HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail=ErrorResponse(
            error=str(exc), stage=stage, detail=traceback.format_exc()
        ).model_dump(),
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@app.post("/api/calibrate-avatar", response_model=CalibrateResponse)
async def calibrate_avatar(
    session_id: str = Form(...),
    baseline_image: UploadFile = File(...),
    height: int = Form(...),
    weight: int = Form(...),
    fit_type: FitType = Form(...),
):
    """
    Stage 1: Calibrate the user's baseline avatar.
    If fit_type != 'default', uses Kie.ai inpainting to reshape the body
    while preserving the face region via a generated heuristic mask.
    """
    try:
        session = get_or_create_session(session_id)
        session.height = height
        session.weight = weight
        session.fit_type = fit_type

        raw_bytes = await baseline_image.read()
        normalized = normalize_image(raw_bytes)

        baseline_path = Path(settings.OUTPUT_DIR) / f"{session_id}_baseline.png"
        baseline_path.write_bytes(normalized)
        session.baseline_image = str(baseline_path)

        if fit_type == FitType.DEFAULT:
            session.calibrated_image = str(baseline_path)
            return CalibrateResponse(
                session_id=session_id,
                calibrated_image_url=f"/outputs/{session_id}_baseline.png",
            )

        mask_bytes = generate_body_mask(baseline_path)
        prompt, negative_prompt = build_calibration_prompt(
            height, weight, fit_type.value
        )

        payload = {
            "image": encode_image_base64(normalized),
            "mask": encode_image_base64(mask_bytes),
            "prompt": prompt,
            "negative_prompt": negative_prompt,
            "guidance_scale": 7.5,
            "num_inference_steps": 30,
        }

        task_id = await call_kie_create(settings.KIE_INPAINT_ENDPOINT, payload)
        result = await poll_kie_task(task_id)

        image_url = result.get("image_url") or result.get("output", {}).get("image_url")
        if not image_url:
            raise KieApiError("Kie.ai result missing image_url", status_code=502)

        calibrated_path = Path(settings.OUTPUT_DIR) / f"{session_id}_calibrated.png"
        await download_result_image(image_url, calibrated_path)
        session.calibrated_image = str(calibrated_path)

        return CalibrateResponse(
            session_id=session_id,
            calibrated_image_url=f"/outputs/{session_id}_calibrated.png",
        )

    except HTTPException:
        raise
    except Exception as exc:
        raise handle_kie_error(exc, stage="calibrate-avatar")


@app.post("/api/tryon-inner", response_model=TryOnResponse)
async def tryon_inner(
    session_id: str = Form(...),
    inner_garment: UploadFile = File(...),
):
    """
    Stage 2: Apply an inner garment (T-shirt, blouse, shirt) to the calibrated avatar.
    Precondition: session.calibrated_image must not be None.
    """
    try:
        session = sessions.get(session_id)
        if not session or not session.calibrated_image:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=ErrorResponse(
                    error="Stage 1 (Avatar Calibration) must be completed first.",
                    stage="tryon-inner",
                ).model_dump(),
            )

        garment_bytes = await inner_garment.read()
        garment_normalized = normalize_image(garment_bytes)

        garment_path = Path(settings.OUTPUT_DIR) / f"{session_id}_inner_garment.png"
        garment_path.write_bytes(garment_normalized)

        avatar_path = Path(session.calibrated_image)
        avatar_bytes = avatar_path.read_bytes()

        payload = {
            "human_img": encode_image_base64(avatar_bytes),
            "garment_img": encode_image_base64(garment_normalized),
            "category": "upper_body",
        }

        task_id = await call_kie_create(settings.KIE_VTON_ENDPOINT, payload)
        result = await poll_kie_task(task_id)

        image_url = result.get("image_url") or result.get("output", {}).get("image_url")
        if not image_url:
            raise KieApiError("Kie.ai result missing image_url", status_code=502)

        inner_path = Path(settings.OUTPUT_DIR) / f"{session_id}_inner.png"
        await download_result_image(image_url, inner_path)
        session.inner_layer_image = str(inner_path)

        return TryOnResponse(
            session_id=session_id,
            image_url=f"/outputs/{session_id}_inner.png",
        )

    except HTTPException:
        raise
    except Exception as exc:
        raise handle_kie_error(exc, stage="tryon-inner")


@app.post("/api/tryon-outer", response_model=TryOnResponse)
async def tryon_outer(
    session_id: str = Form(...),
    outer_garment: UploadFile = File(...),
):
    """
    Stage 3: Layer an outer garment (jacket, coat, cardigan) over the inner layer.
    Implements Fallback Strategy 8.1: if Kie.ai rejects negative_prompt or mask
    params (HTTP 400/422), the backend automatically retries with a clean
    baseline VTON payload containing only human_img, garment_img, and category.
    """
    try:
        session = sessions.get(session_id)
        if not session or not session.inner_layer_image:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=ErrorResponse(
                    error="Stage 2 (Inner Garment) must be completed first.",
                    stage="tryon-outer",
                ).model_dump(),
            )

        garment_bytes = await outer_garment.read()
        garment_normalized = normalize_image(garment_bytes)

        garment_path = Path(settings.OUTPUT_DIR) / f"{session_id}_outer_garment.png"
        garment_path.write_bytes(garment_normalized)

        inner_path = Path(session.inner_layer_image)
        inner_bytes = inner_path.read_bytes()

        payload = {
            "human_img": encode_image_base64(inner_bytes),
            "garment_img": encode_image_base64(garment_normalized),
            "category": "upper_body",
            "negative_prompt": settings.OUTER_LAYER_NEGATIVE_PROMPT,
        }

        try:
            task_id = await call_kie_create(settings.KIE_VTON_ENDPOINT, payload)
        except KieApiError as exc:
            if exc.status_code in (400, 422):
                logger.warning(
                    "Kie.ai rejected negative_prompt (status %s). "
                    "Retrying with baseline VTON payload per Fallback Strategy 8.1.",
                    exc.status_code,
                )
                fallback_payload = {
                    "human_img": payload["human_img"],
                    "garment_img": payload["garment_img"],
                    "category": "upper_body",
                }
                task_id = await call_kie_create(
                    settings.KIE_VTON_ENDPOINT, fallback_payload
                )
            else:
                raise

        result = await poll_kie_task(task_id)

        image_url = result.get("image_url") or result.get("output", {}).get("image_url")
        if not image_url:
            raise KieApiError("Kie.ai result missing image_url", status_code=502)

        final_path = Path(settings.OUTPUT_DIR) / f"{session_id}_final.png"
        await download_result_image(image_url, final_path)
        session.final_image = str(final_path)

        return TryOnResponse(
            session_id=session_id,
            image_url=f"/outputs/{session_id}_final.png",
        )

    except HTTPException:
        raise
    except Exception as exc:
        raise handle_kie_error(exc, stage="tryon-outer")


@app.get("/api/session/{session_id}", response_model=UserSession)
async def get_session(session_id: str):
    session = sessions.get(session_id)
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ErrorResponse(error=f"Session {session_id} not found").model_dump(),
        )
    return session


@app.delete("/api/session/{session_id}")
async def delete_session(session_id: str):
    if session_id in sessions:
        del sessions[session_id]
    return {"status": "cleared", "session_id": session_id}


@app.get("/health")
async def health_check():
    return {"status": "ok", "service": "virtual-tryon-poc"}


# Last, so it never shadows the API routes above.
app.mount(
    "/",
    StaticFiles(directory=Path(__file__).parent / "closet" / "static", html=True),
    name="closet",
)
