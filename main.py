"""
Virtual Try-On PoC — FastAPI Backend

Provides 4 REST endpoints:
  POST /api/calibrate-avatar  — Stage 1: Avatar Calibration via Inpainting
  POST /api/tryon-inner       — Stage 2: Inner Garment Try-On
  POST /api/tryon-outer       — Stage 3: Outer Garment Multi-Layering
  GET  /api/session/{id}      — Session state recovery

All Kie.ai calls follow the async task model: create → poll → download.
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
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel

import config

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# FastAPI App
# ---------------------------------------------------------------------------
app = FastAPI(
    title="Virtual Try-On PoC",
    description="2D Layered Virtual Try-On pipeline via Kie.ai API",
    version="1.0.0",
)

# CORS — allow all origins for local PoC (restrict in production)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Static file serving for generated images
app.mount("/outputs", StaticFiles(directory=config.OUTPUT_DIR), name="outputs")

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
    """Raised when Kie.ai API returns a non-2xx status."""
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class KieTimeoutError(Exception):
    """Raised when Kie.ai task polling exceeds max attempts."""
    pass


# ---------------------------------------------------------------------------
# Kie.ai Client Helpers
# ---------------------------------------------------------------------------
async def call_kie_create(endpoint_key: str, payload: dict) -> str:
    """
    Create a new Kie.ai generation task.
    Returns the task_id string.
    """
    url = f"{config.KIE_BASE_URL}{endpoint_key}"
    headers = {
        "Authorization": f"Bearer {config.KIE_API_KEY}",
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(timeout=config.REQUEST_TIMEOUT) as client:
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
            raise KieApiError(f"Kie.ai error {status_code}: {body}", status_code=status_code) from exc

    data = response.json()
    task_id = data.get("task_id")
    if not task_id:
        logger.error("Kie.ai response missing task_id: %s", data)
        raise KieApiError("Kie.ai response did not contain task_id", status_code=502)

    logger.info("Kie.ai task created: task_id=%s", task_id)
    return task_id


async def poll_kie_task(task_id: str) -> dict:
    """
    Poll Kie.ai for task completion with exponential backoff.
    Returns the result dict when status == "completed".
    """
    url = f"{config.KIE_BASE_URL}{config.KIE_TASK_STATUS_URL.format(task_id=task_id)}"
    headers = {"Authorization": f"Bearer {config.KIE_API_KEY}"}

    async with httpx.AsyncClient(timeout=config.REQUEST_TIMEOUT) as client:
        for attempt in range(1, config.POLL_MAX_ATTEMPTS + 1):
            try:
                response = await client.get(url, headers=headers)
                response.raise_for_status()
            except httpx.TimeoutException:
                logger.warning("Poll attempt %s/%s timed out", attempt, config.POLL_MAX_ATTEMPTS)
                await asyncio.sleep(config.POLL_INTERVAL)
                continue
            except httpx.HTTPStatusError as exc:
                logger.warning("Poll attempt %s failed: %s", attempt, exc.response.status_code)
                await asyncio.sleep(config.POLL_INTERVAL)
                continue

            data = response.json()
            task_status = data.get("status", "").lower()
            logger.info("Poll attempt %s/%s — status: %s", attempt, config.POLL_MAX_ATTEMPTS, task_status)

            if task_status == "completed":
                logger.info("Task %s completed", task_id)
                return data
            elif task_status in ("failed", "error"):
                logger.error("Task %s failed: %s", task_id, data)
                raise KieApiError(f"Kie.ai task failed: {data}", status_code=502)

            # Exponential backoff with 10s cap
            sleep_time = min(config.POLL_INTERVAL * (1.5 ** (attempt - 1)), 10.0)
            await asyncio.sleep(sleep_time)

    raise KieTimeoutError(
        f"Kie.ai task {task_id} did not complete within {config.POLL_MAX_ATTEMPTS} poll attempts"
    )


async def download_result_image(url: str, save_path: Path) -> Path:
    """
    Download a result image from Kie.ai with retries.
    Returns the saved file path.
    """
    for attempt in range(1, config.DOWNLOAD_RETRIES + 1):
        try:
            async with httpx.AsyncClient(timeout=config.REQUEST_TIMEOUT) as client:
                response = await client.get(url)
                response.raise_for_status()
                save_path.write_bytes(response.content)
                logger.info("Image downloaded to %s (attempt %s)", save_path, attempt)
                return save_path
        except Exception as exc:
            logger.warning("Download attempt %s/%s failed: %s", attempt, config.DOWNLOAD_RETRIES, exc)
            if attempt < config.DOWNLOAD_RETRIES:
                await asyncio.sleep(1.0)

    raise KieApiError(f"Failed to download image after {config.DOWNLOAD_RETRIES} attempts", status_code=502)


# ---------------------------------------------------------------------------
# Image Processing Helpers
# ---------------------------------------------------------------------------
def normalize_image(image_bytes: bytes, max_dim: int = config.MAX_IMAGE_DIMENSION) -> bytes:
    """
    Resize image so longest side <= max_dim, convert to RGB, encode as PNG bytes.
    """
    image = Image.open(io.BytesIO(image_bytes))
    # Convert to RGB (strip alpha)
    if image.mode in ("RGBA", "P"):
        image = image.convert("RGB")
    elif image.mode != "RGB":
        image = image.convert("RGB")

    # Resize maintaining aspect ratio
    w, h = image.size
    if max(w, h) > max_dim:
        ratio = max_dim / max(w, h)
        new_size = (int(w * ratio), int(h * ratio))
        image = image.resize(new_size, Image.LANCZOS)

    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def encode_image_base64(image_bytes: bytes) -> str:
    """Encode image bytes as a base64 data URI."""
    b64 = base64.b64encode(image_bytes).decode("utf-8")
    return f"data:image/png;base64,{b64}"


def generate_body_mask(image_path: Path) -> bytes:
    """
    Generate a binary mask for inpainting.
    White = repaint (body below neck), Black = preserve (face/head region).
    Uses top FACE_PRESERVE_RATIO of image height as the preserved region.
    """
    image = Image.open(image_path)
    w, h = image.size
    mask = Image.new("L", (w, h), 255)  # White = repaint everything

    # Preserve top region (face/head)
    preserve_height = int(h * config.FACE_PRESERVE_RATIO)
    draw = Image.new("L", (w, preserve_height), 0)  # Black = preserve
    mask.paste(draw, (0, 0))

    buf = io.BytesIO()
    mask.save(buf, format="PNG")
    return buf.getvalue()


def build_calibration_prompt(height: int, weight: int, fit_type: str) -> tuple[str, str]:
    """Build (prompt, negative_prompt) for avatar calibration inpainting."""
    prompt = config.CALIBRATION_PROMPT_TEMPLATE.format(
        fit_type=fit_type,
        height=height,
        weight=weight,
    )
    negative_prompt = config.CALIBRATION_NEGATIVE_PROMPT
    return prompt, negative_prompt


# ---------------------------------------------------------------------------
# Error Handler Helper
# ---------------------------------------------------------------------------
def handle_kie_error(exc: Exception, stage: str) -> HTTPException:
    """Convert Kie.ai exceptions into structured HTTPException responses."""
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
            detail=ErrorResponse(error="HTTP request timed out", stage=stage).model_dump(),
        )
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if code == 429:
            return HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=ErrorResponse(error="Kie.ai rate limit exceeded (429)", stage=stage).model_dump(),
            )
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ErrorResponse(error=f"Kie.ai HTTP error {code}", stage=stage).model_dump(),
        )

    # Catch-all
    logger.error("Unexpected error in %s: %s\n%s", stage, exc, traceback.format_exc())
    return HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail=ErrorResponse(error=str(exc), stage=stage, detail=traceback.format_exc()).model_dump(),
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
    while preserving the face region via a generated mask.
    """
    try:
        session = get_or_create_session(session_id)
        session.height = height
        session.weight = weight
        session.fit_type = fit_type

        # Read and normalize baseline image
        raw_bytes = await baseline_image.read()
        normalized = normalize_image(raw_bytes)

        # Save baseline
        baseline_path = Path(config.OUTPUT_DIR) / f"{session_id}_baseline.png"
        baseline_path.write_bytes(normalized)
        session.baseline_image = str(baseline_path)

        # If default fit, skip API call
        if fit_type == FitType.DEFAULT:
            session.calibrated_image = str(baseline_path)
            return CalibrateResponse(
                session_id=session_id,
                calibrated_image_url=f"/outputs/{session_id}_baseline.png",
            )

        # Generate body mask (preserve face, reshape body)
        mask_bytes = generate_body_mask(baseline_path)

        # Build prompts
        prompt, negative_prompt = build_calibration_prompt(height, weight, fit_type.value)

        # Construct Kie.ai inpainting payload
        payload = {
            "image": encode_image_base64(normalized),
            "mask": encode_image_base64(mask_bytes),
            "prompt": prompt,
            "negative_prompt": negative_prompt,
            "guidance_scale": 7.5,
            "num_inference_steps": 30,
        }

        # Call Kie.ai
        task_id = await call_kie_create(config.KIE_INPAINT_ENDPOINT, payload)
        result = await poll_kie_task(task_id)

        # Download result
        image_url = result.get("image_url") or result.get("output", {}).get("image_url")
        if not image_url:
            raise KieApiError("Kie.ai result missing image_url", status_code=502)

        calibrated_path = Path(config.OUTPUT_DIR) / f"{session_id}_calibrated.png"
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

        # Read and normalize images
        garment_bytes = await inner_garment.read()
        garment_normalized = normalize_image(garment_bytes)

        # Save garment
        garment_path = Path(config.OUTPUT_DIR) / f"{session_id}_inner_garment.png"
        garment_path.write_bytes(garment_normalized)

        # Read calibrated avatar
        avatar_path = Path(session.calibrated_image)
        avatar_bytes = avatar_path.read_bytes()

        # Construct Kie.ai VTON payload
        payload = {
            "human_img": encode_image_base64(avatar_bytes),
            "garment_img": encode_image_base64(garment_normalized),
            "category": "upper_body",
        }

        task_id = await call_kie_create(config.KIE_VTON_ENDPOINT, payload)
        result = await poll_kie_task(task_id)

        image_url = result.get("image_url") or result.get("output", {}).get("image_url")
        if not image_url:
            raise KieApiError("Kie.ai result missing image_url", status_code=502)

        inner_path = Path(config.OUTPUT_DIR) / f"{session_id}_inner.png"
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
    Attempts to preserve inner shirt visibility via negative_prompt (and mask if supported).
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

        # Read and normalize images
        garment_bytes = await outer_garment.read()
        garment_normalized = normalize_image(garment_bytes)

        # Save garment
        garment_path = Path(config.OUTPUT_DIR) / f"{session_id}_outer_garment.png"
        garment_path.write_bytes(garment_normalized)

        # Read inner-layer result (this is the "human" for outer layer try-on)
        inner_path = Path(session.inner_layer_image)
        inner_bytes = inner_path.read_bytes()

        # Construct Kie.ai VTON payload with multi-layer context
        payload = {
            "human_img": encode_image_base64(inner_bytes),
            "garment_img": encode_image_base64(garment_normalized),
            "category": "upper_body",
            "negative_prompt": config.OUTER_LAYER_NEGATIVE_PROMPT,
        }

        # Attempt with negative_prompt first; fallback if API rejects it
        try:
            task_id = await call_kie_create(config.KIE_VTON_ENDPOINT, payload)
        except KieApiError as exc:
            if exc.status_code in (400, 422):
                logger.warning(
                    "Kie.ai rejected negative_prompt (status %s). Retrying without it.",
                    exc.status_code,
                )
                # Fallback: retry without negative_prompt
                fallback_payload = {
                    "human_img": payload["human_img"],
                    "garment_img": payload["garment_img"],
                    "category": "upper_body",
                }
                task_id = await call_kie_create(config.KIE_VTON_ENDPOINT, fallback_payload)
            else:
                raise

        result = await poll_kie_task(task_id)

        image_url = result.get("image_url") or result.get("output", {}).get("image_url")
        if not image_url:
            raise KieApiError("Kie.ai result missing image_url", status_code=502)

        final_path = Path(config.OUTPUT_DIR) / f"{session_id}_final.png"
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
    """Retrieve the full session state. Used by Streamlit to recover after page refresh."""
    session = sessions.get(session_id)
    if not session:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=ErrorResponse(error=f"Session {session_id} not found").model_dump(),
        )
    return session


@app.delete("/api/session/{session_id}")
async def delete_session(session_id: str):
    """Clear a session (used by Streamlit "Start Over" button)."""
    if session_id in sessions:
        del sessions[session_id]
    return {"status": "cleared", "session_id": session_id}


# ---------------------------------------------------------------------------
# Health Check
# ---------------------------------------------------------------------------
@app.get("/health")
async def health_check():
    return {"status": "ok", "service": "virtual-tryon-poc"}
