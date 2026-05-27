"""
Central configuration for the Virtual Try-On PoC.
All environment-tunable parameters live here for easy maintenance.
"""

import os
from pathlib import Path

from dotenv import load_dotenv

# Load .env file if present
load_dotenv()

# ---------------------------------------------------------------------------
# Kie.ai API Configuration
# ---------------------------------------------------------------------------
KIE_API_KEY: str = os.getenv("KIE_API_KEY", "")
KIE_BASE_URL: str = os.getenv("KIE_BASE_URL", "https://api.kie.ai")

# Configurable endpoint slugs — swap with actual Kie.ai model IDs from dashboard
KIE_VTON_ENDPOINT: str = os.getenv("KIE_VTON_ENDPOINT", "/v1/tasks/virtual-tryon")
KIE_INPAINT_ENDPOINT: str = os.getenv("KIE_INPAINT_ENDPOINT", "/v1/tasks/inpainting")
KIE_TASK_STATUS_URL: str = os.getenv("KIE_TASK_STATUS_URL", "/v1/tasks/{task_id}")

# ---------------------------------------------------------------------------
# Async Polling & Retry Configuration
# ---------------------------------------------------------------------------
POLL_INTERVAL: float = 2.0           # seconds between poll attempts
POLL_MAX_ATTEMPTS: int = 60          # max poll attempts before timeout (~2 min)
REQUEST_TIMEOUT: float = 30.0       # seconds for single HTTP request
DOWNLOAD_RETRIES: int = 3            # retries for downloading result images

# ---------------------------------------------------------------------------
# Image Processing
# ---------------------------------------------------------------------------
OUTPUT_DIR: str = "outputs"
MAX_IMAGE_DIMENSION: int = 1024      # max px on longest side before resize
MAX_UPLOAD_SIZE_MB: int = 10         # max upload size in MB

# Ensure output directory exists
Path(OUTPUT_DIR).mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------------------
# Backend URL (used by Streamlit to reach FastAPI)
# ---------------------------------------------------------------------------
BACKEND_URL: str = os.getenv("BACKEND_URL", "http://localhost:8000")

# ---------------------------------------------------------------------------
# Face Preservation Heuristic
# ---------------------------------------------------------------------------
FACE_PRESERVE_RATIO: float = 0.18   # top % of image height to preserve (face/head)

# ---------------------------------------------------------------------------
# Calibration Prompts
# ---------------------------------------------------------------------------
CALIBRATION_PROMPT_TEMPLATE: str = (
    "full body portrait of a person with {fit_type} build, {height}cm tall, "
    "{weight}kg, wearing simple form-fitting clothing, neutral pose, "
    "white background, photorealistic, studio lighting, high detail"
)

CALIBRATION_NEGATIVE_PROMPT: str = (
    "deformed face, distorted facial features, blurry face, extra limbs, "
    "mutated hands, low quality, cartoon, anime, watermark, text, signature"
)

# ---------------------------------------------------------------------------
# Outer Layer Negative Prompt (to preserve inner shirt visibility)
# ---------------------------------------------------------------------------
OUTER_LAYER_NEGATIVE_PROMPT: str = (
    "completely covered torso, inner shirt hidden, undershirt not visible, "
    "full coverage jacket, no visible layers, erased inner garment"
)

# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def validate_config() -> None:
    """Validate that required configuration values are present."""
    if not KIE_API_KEY:
        raise ValueError(
            "KIE_API_KEY environment variable is required. "
            "Please set it in your .env file or export it."
        )
    if not KIE_BASE_URL:
        raise ValueError("KIE_BASE_URL environment variable is required.")
