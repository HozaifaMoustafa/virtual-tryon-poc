"""
Virtual Try-On PoC — Streamlit Mobile Frontend

Simulates a 375px locked center column to accurately mimic a mobile viewport layout.
Implements progressive unlocking UI behavior (disabling Layer 1/2 buttons until
preceding steps are validated) and side-by-side comparative viewport framework
for visual suitability assessment.

3-stage sequential pipeline:
  Stage 1: Avatar Calibration
  Stage 2: Inner Garment Try-On
  Stage 3: Outer Garment Multi-Layering
"""

import uuid

import requests
import streamlit as st

from config import Settings

settings = Settings()

st.set_page_config(
    page_title="Virtual Try-On",
    page_icon="\U0001f457",
    layout="centered",
    initial_sidebar_state="collapsed",
)

# ---------------------------------------------------------------------------
# Custom CSS — 375px Mobile Viewport Simulation
# ---------------------------------------------------------------------------
MOBILE_CSS = """
<style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');

    /* Reset & Base */
    html, body {
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        background-color: #f5f5f7;
    }

    /* Hide Streamlit chrome */
    #MainMenu {visibility: hidden;}
    footer {visibility: hidden;}
    header {visibility: hidden;}

    /* Locked 375px centered column */
    .block-container {
        max-width: 375px !important;
        padding-left: 1rem !important;
        padding-right: 1rem !important;
        padding-top: 1.5rem !important;
        padding-bottom: 1.5rem !important;
        margin: 0 auto !important;
    }

    /* Mobile card styling */
    .mobile-card {
        background-color: #ffffff;
        border-radius: 20px;
        padding: 1.25rem;
        margin-bottom: 1rem;
        border: 1px solid #e5e5ea;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
    }

    .stage-title {
        font-size: 1.05rem;
        font-weight: 700;
        margin-bottom: 0.25rem;
        color: #1c1c1e;
        letter-spacing: -0.01em;
    }

    .stage-desc {
        font-size: 0.8rem;
        color: #8e8e93;
        margin-bottom: 0.75rem;
        line-height: 1.4;
    }

    /* Step indicator */
    .step-container {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 1.5rem;
        padding: 0 0.5rem;
    }

    .step {
        text-align: center;
        flex: 1;
        position: relative;
    }

    .step:not(:last-child)::after {
        content: '';
        position: absolute;
        top: 15px;
        right: -50%;
        width: 100%;
        height: 2px;
        background-color: #e5e5ea;
        z-index: 0;
    }

    .step:not(:last-child).step-completed-line::after {
        background-color: #34c759;
    }

    .step-circle {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.75rem;
        font-weight: 700;
        margin-bottom: 0.3rem;
        position: relative;
        z-index: 1;
        transition: all 0.3s ease;
    }

    .step-pending {
        background-color: #e5e5ea;
        color: #8e8e93;
    }

    .step-active {
        background-color: #007aff;
        color: #ffffff;
        box-shadow: 0 2px 8px rgba(0, 122, 255, 0.3);
    }

    .step-completed {
        background-color: #34c759;
        color: #ffffff;
        box-shadow: 0 2px 8px rgba(52, 199, 89, 0.3);
    }

    .step-label {
        font-size: 0.65rem;
        color: #8e8e93;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.03em;
    }

    /* Image preview styling */
    .preview-container {
        border-radius: 12px;
        overflow: hidden;
        border: 1px solid #e5e5ea;
        margin-top: 0.5rem;
        background-color: #ffffff;
    }

    .preview-container img {
        width: 100%;
        display: block;
    }

    .comparison-label {
        font-size: 0.7rem;
        color: #8e8e93;
        text-align: center;
        margin-top: 0.4rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.03em;
    }

    /* Button styling */
    .stButton > button {
        border-radius: 14px !important;
        font-weight: 600 !important;
        height: 3rem !important;
        font-size: 0.9rem !important;
        transition: all 0.2s ease !important;
    }

    .stButton > button:hover:not(:disabled) {
        transform: translateY(-1px);
        box-shadow: 0 4px 12px rgba(0, 122, 255, 0.3);
    }

    .stButton > button:disabled {
        opacity: 0.5 !important;
        cursor: not-allowed !important;
    }

    /* Disabled stage */
    .disabled-stage {
        opacity: 0.45;
        pointer-events: none;
        filter: grayscale(30%);
    }

    /* Divider */
    .stage-divider {
        border: none;
        height: 1px;
        background-color: #e5e5ea;
        margin: 0.75rem 0;
    }

    /* Upload area */
    .stFileUploader > div {
        border-radius: 12px !important;
    }

    /* Selectbox / number input */
    .stSelectbox > div > div, .stNumberInput > div > div {
        border-radius: 10px !important;
    }

    /* Success message */
    .stSuccess {
        border-radius: 12px !important;
    }

    /* Error message */
    .stError {
        border-radius: 12px !important;
    }

    /* Warning message */
    .stWarning {
        border-radius: 12px !important;
    }

    /* Spinner */
    .stSpinner > div {
        border-color: #007aff transparent transparent transparent;
    }
</style>
"""

st.markdown(MOBILE_CSS, unsafe_allow_html=True)

# ---------------------------------------------------------------------------
# Backend Client
# ---------------------------------------------------------------------------
BASE_URL = settings.BACKEND_URL


def api_post(endpoint: str, files=None, data=None):
    url = f"{BASE_URL}{endpoint}"
    try:
        response = requests.post(url, files=files, data=data, timeout=120)
        response.raise_for_status()
        return response.json()
    except requests.exceptions.Timeout:
        st.error("Request timed out. The AI model may be busy. Please try again.")
        return None
    except requests.exceptions.ConnectionError:
        st.error("Cannot connect to backend. Is `uvicorn main:app` running?")
        return None
    except requests.exceptions.HTTPError as exc:
        try:
            detail = exc.response.json()
            msg = detail.get("error", str(exc))
        except Exception:
            msg = str(exc)
        st.error(f"API Error: {msg}")
        return None


def api_get(endpoint: str):
    url = f"{BASE_URL}{endpoint}"
    try:
        response = requests.get(url, timeout=10)
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return response.json()
    except requests.exceptions.ConnectionError:
        return None
    except Exception:
        return None


def api_delete(endpoint: str):
    url = f"{BASE_URL}{endpoint}"
    try:
        requests.delete(url, timeout=10)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Session State
# ---------------------------------------------------------------------------
def init_session():
    if "session_id" not in st.session_state:
        st.session_state.session_id = str(uuid.uuid4())
    if "stage" not in st.session_state:
        st.session_state.stage = 0
    if "calibrated_image_url" not in st.session_state:
        st.session_state.calibrated_image_url = None
    if "inner_layer_image_url" not in st.session_state:
        st.session_state.inner_layer_image_url = None
    if "final_image_url" not in st.session_state:
        st.session_state.final_image_url = None


init_session()


def recover_session():
    session_id = st.session_state.session_id
    data = api_get(f"/api/session/{session_id}")
    if data:
        st.session_state.calibrated_image_url = data.get("calibrated_image")
        st.session_state.inner_layer_image_url = data.get("inner_layer_image")
        st.session_state.final_image_url = data.get("final_image")

        if data.get("final_image"):
            st.session_state.stage = 3
        elif data.get("inner_layer_image"):
            st.session_state.stage = 2
        elif data.get("calibrated_image"):
            st.session_state.stage = 1
        else:
            st.session_state.stage = 0


if "recovered" not in st.session_state:
    recover_session()
    st.session_state.recovered = True


# ---------------------------------------------------------------------------
# UI Components
# ---------------------------------------------------------------------------
def render_step_indicator():
    stage = st.session_state.stage
    steps = [
        ("1", "Calibrate", stage >= 1),
        ("2", "Inner", stage >= 2),
        ("3", "Outer", stage >= 3),
    ]

    html = '<div class="step-container">'
    for i, (num, label, completed) in enumerate(steps):
        if completed:
            css = "step-completed"
            icon = "\u2713"
        elif (num == "1" and stage == 0) or (num == "2" and stage == 1) or (num == "3" and stage == 2):
            css = "step-active"
            icon = num
        else:
            css = "step-pending"
            icon = num

        html += f"""
        <div class="step {'step-completed-line' if completed and i < len(steps) - 1 else ''}">
            <div class="step-circle {css}">{icon}</div>
            <div class="step-label">{label}</div>
        </div>
        """
    html += "</div>"
    st.markdown(html, unsafe_allow_html=True)


def render_image_preview(label: str, url: str):
    if url and url.startswith("/"):
        full_url = f"{BASE_URL}{url}"
    else:
        full_url = url

    if full_url:
        st.markdown(f"<div class='comparison-label'>{label}</div>", unsafe_allow_html=True)
        st.markdown(
            f"<div class='preview-container'><img src='{full_url}' alt='{label}'></div>",
            unsafe_allow_html=True,
        )


def render_reset_button():
    col1, col2, col3 = st.columns([1, 2, 1])
    with col2:
        if st.button("\U0001f504 Start Over", use_container_width=True, type="secondary"):
            session_id = st.session_state.session_id
            api_delete(f"/api/session/{session_id}")
            for key in list(st.session_state.keys()):
                del st.session_state[key]
            st.rerun()


# ---------------------------------------------------------------------------
# Header
# ---------------------------------------------------------------------------
st.markdown(
    "<h2 style='text-align: center; margin-bottom: 0.1rem; font-weight: 700;'>"
    "\U0001f457 Virtual Try-On</h2>",
    unsafe_allow_html=True,
)
st.markdown(
    "<p style='text-align: center; color: #8e8e93; font-size: 0.85rem; margin-bottom: 0;'>"
    "Try on outfits layer by layer</p>",
    unsafe_allow_html=True,
)
render_step_indicator()
st.markdown("<div class='stage-divider'></div>", unsafe_allow_html=True)

# ---------------------------------------------------------------------------
# Stage 1: Avatar Calibration
# ---------------------------------------------------------------------------
with st.container():
    st.markdown("<div class='mobile-card'>", unsafe_allow_html=True)
    st.markdown("<div class='stage-title'>\u2728 Stage 1: Calibrate Avatar</div>", unsafe_allow_html=True)
    st.markdown(
        "<div class='stage-desc'>Upload your full-body photo and set your body profile. "
        "We'll reshape your avatar while keeping your face untouched.</div>",
        unsafe_allow_html=True,
    )

    baseline_file = st.file_uploader(
        "\U0001f4f8 Upload Your Full-Body Photo",
        type=["png", "jpg", "jpeg"],
        key="baseline_uploader",
    )

    c1, c2 = st.columns(2)
    with c1:
        height = st.number_input("Height (cm)", min_value=100, max_value=250, value=170, key="height")
    with c2:
        weight = st.number_input("Weight (kg)", min_value=30, max_value=200, value=70, key="weight")

    fit_type = st.selectbox(
        "Fit Type",
        ["default", "skinny", "athletic", "plus-size"],
        key="fit_type",
    )

    if st.button("\u2728 Calibrate Avatar", use_container_width=True, type="primary"):
        if not baseline_file:
            st.warning("Please upload a baseline photo first.")
        else:
            with st.spinner("Calibrating your avatar... This may take 30\u201360 seconds."):
                files = {
                    "baseline_image": (
                        baseline_file.name,
                        baseline_file.getvalue(),
                        baseline_file.type,
                    )
                }
                data = {
                    "session_id": st.session_state.session_id,
                    "height": height,
                    "weight": weight,
                    "fit_type": fit_type,
                }
                result = api_post("/api/calibrate-avatar", files=files, data=data)
                if result:
                    st.session_state.stage = 1
                    st.session_state.calibrated_image_url = result.get("calibrated_image_url")
                    st.success("Avatar calibrated successfully!")
                    st.rerun()

    if st.session_state.calibrated_image_url:
        render_image_preview("Calibrated Avatar", st.session_state.calibrated_image_url)

    st.markdown("</div>", unsafe_allow_html=True)

st.markdown("<div class='stage-divider'></div>", unsafe_allow_html=True)

# ---------------------------------------------------------------------------
# Stage 2: Inner Garment
# ---------------------------------------------------------------------------
stage2_disabled = st.session_state.stage < 1

with st.container():
    opacity = "opacity: 0.45; pointer-events: none; filter: grayscale(30%);" if stage2_disabled else ""
    st.markdown(f"<div class='mobile-card' style='{opacity}'>", unsafe_allow_html=True)
    st.markdown("<div class='stage-title'>\U0001f455 Stage 2: Apply Base Layer</div>", unsafe_allow_html=True)
    st.markdown(
        "<div class='stage-desc'>Upload a flat-lay image of an inner garment (T-shirt, blouse, or shirt). "
        "We'll render it onto your calibrated avatar.</div>",
        unsafe_allow_html=True,
    )

    inner_file = st.file_uploader(
        "\U0001f455 Upload Inner Garment",
        type=["png", "jpg", "jpeg"],
        key="inner_uploader",
        disabled=stage2_disabled,
    )

    btn_disabled = stage2_disabled or not inner_file
    if st.button("\U0001f455 Apply Base Layer", use_container_width=True, type="primary", disabled=btn_disabled):
        with st.spinner("Applying inner garment... This may take 30\u201360 seconds."):
            files = {
                "inner_garment": (inner_file.name, inner_file.getvalue(), inner_file.type)
            }
            data = {"session_id": st.session_state.session_id}
            result = api_post("/api/tryon-inner", files=files, data=data)
            if result:
                st.session_state.stage = 2
                st.session_state.inner_layer_image_url = result.get("image_url")
                st.success("Inner garment applied!")
                st.rerun()

    if st.session_state.inner_layer_image_url:
        comp1, comp2 = st.columns(2)
        with comp1:
            render_image_preview("Calibrated", st.session_state.calibrated_image_url)
        with comp2:
            render_image_preview("Inner Layer", st.session_state.inner_layer_image_url)

    st.markdown("</div>", unsafe_allow_html=True)

st.markdown("<div class='stage-divider'></div>", unsafe_allow_html=True)

# ---------------------------------------------------------------------------
# Stage 3: Outer Garment (Multi-Layering)
# ---------------------------------------------------------------------------
stage3_disabled = st.session_state.stage < 2

with st.container():
    opacity = "opacity: 0.45; pointer-events: none; filter: grayscale(30%);" if stage3_disabled else ""
    st.markdown(f"<div class='mobile-card' style='{opacity}'>", unsafe_allow_html=True)
    st.markdown("<div class='stage-title'>\U0001f97e Stage 3: Layer Outer Garment</div>", unsafe_allow_html=True)
    st.markdown(
        "<div class='stage-desc'>Upload a flat-lay image of an outer garment (jacket, coat, or cardigan). "
        "We'll layer it over your inner garment while preserving visible shirt areas.</div>",
        unsafe_allow_html=True,
    )

    outer_file = st.file_uploader(
        "\U0001f97e Upload Outer Garment",
        type=["png", "jpg", "jpeg"],
        key="outer_uploader",
        disabled=stage3_disabled,
    )

    btn_disabled = stage3_disabled or not outer_file
    if st.button("\U0001f97e Layer Jacket Over Top", use_container_width=True, type="primary", disabled=btn_disabled):
        with st.spinner("Layering outer garment... This may take 30\u201360 seconds."):
            files = {
                "outer_garment": (outer_file.name, outer_file.getvalue(), outer_file.type)
            }
            data = {"session_id": st.session_state.session_id}
            result = api_post("/api/tryon-outer", files=files, data=data)
            if result:
                st.session_state.stage = 3
                st.session_state.final_image_url = result.get("image_url")
                st.success("Multi-layer look complete!")
                st.rerun()

    if st.session_state.final_image_url:
        comp1, comp2, comp3 = st.columns(3)
        with comp1:
            render_image_preview("Calibrated", st.session_state.calibrated_image_url)
        with comp2:
            render_image_preview("Inner Layer", st.session_state.inner_layer_image_url)
        with comp3:
            render_image_preview("Final Look", st.session_state.final_image_url)

    st.markdown("</div>", unsafe_allow_html=True)

st.markdown("<div class='stage-divider'></div>", unsafe_allow_html=True)

# ---------------------------------------------------------------------------
# Footer
# ---------------------------------------------------------------------------
render_reset_button()

st.markdown(
    "<p style='text-align: center; color: #8e8e93; font-size: 0.7rem; margin-top: 1rem;'>"
    "Powered by Kie.ai API &bull; FastAPI + Streamlit &bull; PoC Demo"
    "</p>",
    unsafe_allow_html=True,
)