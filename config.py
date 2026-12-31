from pathlib import Path
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    KIE_API_KEY: str = ""
    KIE_BASE_URL: str = "https://api.kie.ai"
    KIE_VTON_ENDPOINT: str = "/v1/tasks/virtual-tryon"
    KIE_INPAINT_ENDPOINT: str = "/v1/tasks/inpainting"
    KIE_TASK_STATUS_URL: str = "/v1/tasks/{task_id}"

    POLL_INTERVAL: float = 2.0
    POLL_MAX_ATTEMPTS: int = 60
    REQUEST_TIMEOUT: float = 30.0
    DOWNLOAD_RETRIES: int = 3

    OUTPUT_DIR: str = "outputs"
    DATA_DIR: str = "data"
    MODEL_DIR: str = "models"
    MAX_IMAGE_DIMENSION: int = 1024
    MAX_UPLOAD_SIZE_MB: int = 10

    BACKEND_URL: str = "http://localhost:8000"

    FACE_PRESERVE_RATIO: float = 0.18

    CALIBRATION_PROMPT_TEMPLATE: str = (
        "full body portrait of a person with {fit_type} build, {height}cm tall, "
        "{weight}kg, wearing simple form-fitting clothing, neutral pose, "
        "white background, photorealistic, studio lighting, high detail"
    )
    CALIBRATION_NEGATIVE_PROMPT: str = (
        "deformed face, distorted facial features, blurry face, extra limbs, "
        "mutated hands, low quality, cartoon, anime, watermark, text, signature"
    )
    OUTER_LAYER_NEGATIVE_PROMPT: str = (
        "completely covered torso, inner shirt hidden, undershirt not visible, "
        "full coverage jacket, no visible layers, erased inner garment"
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()


config = get_settings()


def validate_config() -> None:
    if not config.KIE_API_KEY:
        raise ValueError(
            "KIE_API_KEY environment variable is required. "
            "Please set it in your .env file or export it."
        )
    if not config.KIE_BASE_URL:
        raise ValueError("KIE_BASE_URL environment variable is required.")


Path(config.OUTPUT_DIR).mkdir(parents=True, exist_ok=True)