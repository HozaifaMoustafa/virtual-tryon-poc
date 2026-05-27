"""
Virtual Try-On PoC — Streamlit Mobile Frontend

Simulates a 375px mobile viewport with progressive 3-stage garment try-on:
  Stage 1: Avatar Calibration
  Stage 2: Inner Garment Try-On
  Stage 3: Outer Garment Multi-Layering
"""

import json
import uuid
from datetime import datetime

import requests
import streamlit as st

import config

# ---------------------------------------------------------------------------
# Page Config
# ---------------------------------------------------------------------------
st.set_page_config(
    page_title="Virtual Try-On",
    page_icon="👗",
    layout="centered",
    initial_sidebar_state="collapsed",
)

# ---------------------------------------------------------------------------
# Custom CSS — Mobile Viewport Simulation
# ---------------------------------------------------------------------------
MOBILE_CSS = """
<style>
    /* Hide default Streamlit chrome */
    #MainMenu {visibility: hidden;}
    footer {visibility: hidden;}
    header {visibility: hidden;}

    /* Center container with max-width */
    .block-container {
        max-width: 400px;
        padding-top: 1rem;
        padding-bottom: 1rem;
    }

    /* Mobile-like card styling */
    .mobile-card {
        background-color: #f8f9fa;
        border-radius: 16px;
        padding: 1.5rem;
        margin-bottom: 1rem;
        border: 1px solid #e9ecef;
    }

    .stage-title {
        font-size: 1.1rem;
        font-weight: 600;
        margin-bottom: 0.5rem;
        color: #212529;
    }

    .stage-desc {
        font-size: 0.85rem;
        color: #6c757d;
        margin-bottom: 1rem;
    }

    /* Step indicator */
    .step-container {
        display: flex;
        justify-content: space-between;
        margin-bottom: 1.5rem;
        padding: 0 0.5rem;
    }

    .step {
        text-align: center;
        flex: 1;
    }

    .step-circle {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.8rem;
        font-weight: 600;
        margin-bottom: 0.3rem;
    }

    .step-pending {
        background-color: #e9ecef;
        color: #6c757d;
    }

    .step-active {
        background-color: #0d6efd;
        color: white;
    }

    .step-completed {
        background-color: #198754;
        color: white;
    }

    .step-label {
        font-size: 0.7rem;
        color: #6c757d;
    }

    /* Image preview styling */
    .preview-container {
        border-radius: 12px;
        overflow: hidden;
        border: 1px solid #dee2e6;
        margin-top: 0.5rem;
    }

    .preview-container img {
        width: 100%;
        display: block;
    }

    /* Button styling */
    .stButton > button {
        border-radius: 12px !important;
        font-weight: 600 !important;
        height: 3rem !important;
    }

    /* Disabled form styling */
    .disabled-stage {
        opacity: 0.5;
        pointer-events: none;
    }

    /* Comparison grid */
    .comparison-label {
        font-size: 0.75rem;
        color: #6c757d;
        text-align: center;
        margin-top: 0.3rem;
    }
</style>
"""

st.markdown(MOBILE_CSS, unsafe_allow_html=True)

# ---------------------------------------------------------------------------
# Backend Client
# ---------------------------------------------------------------------------
BASE_URL = config.BACKEND_URL


def api_post(endpoint: str, files=None, data=None):
    """POST to FastAPI backend with error handling."""
    url = f"{BASE_URL}{endpoint}"
    try:
        response = requests.post(url, files=files, data=data, timeout=120)
        response.raise_for_status()
        return response.json()
    except requests.exceptions.Timeout:
        st.error("⏱️ Request timed out. The AI model may be busy. Please try again.")
        return None
    except requests.exceptions.ConnectionError:
        st.error("🔌 Cannot connect to backend. Is `uvicorn main:app` running?")
        return None
    except requests.exceptions.HTTPError as exc:
        try:
            detail = exc.response.json()
            msg = detail.get("error", str(exc))
        except Exception:
            msg = str(exc)
        st.error(f"❌ API Error: {msg}")
        return None


def api_get(endpoint: str):
    """GET from FastAPI backend with error handling."""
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
    """DELETE from FastAPI backend."""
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
        st.session_state.stage = 0  # 0=none, 1=calibrated, 2=inner, 3=final
    if "calibrated_image_url" not in st.session_state:
        st.session_state.calibrated_image_url = None
    if "inner_layer_image_url" not in st.session_state:
        st.session_state.inner_layer_image_url = None
    if "final_image_url" not in st.session_state:
        st.session_state.final_image_url = None
    if "error_message" not in st.session_state:
        st.session_state.error_message = None


init_session()


def recover_session():
    """Attempt to recover session state from backend after page refresh."""
    session_id = st.session_state.session_id
    data = api_get(f"/api/session/{session_id}")
    if data:
        st.session_state.calibrated_image_url = data.get("calibrated_image")
        st.session_state.inner_layer_image_url = data.get("inner_layer_image")
        st.session_state.final_image_url = data.get("final_image")

        # Determine stage from recovered data
        if data.get("final_image"):
            st.session_state.stage = 3
        elif data.get("inner_layer_image"):
            st.session_state.stage = 2
        elif data.get("calibrated_image"):
            st.session_state.stage = 1
        else:
            st.session_state.stage = 0


# Try to recover on first load
if "recovered" not in st.session_state:
    recover_session()
    st.session_state.recovered = True


# ---------------------------------------------------------------------------
# UI Components
# ---------------------------------------------------------------------------
def render_step_indicator():
    """Render 3-step progress indicator."""
    stage = st.session_state.stage
    steps = [
        ("1", "Calibrate", stage >= 1),
        ("2", "Inner", stage >= 2),
        ("3", "Outer", stage >= 3),
    ]

    html = '<div class="step-container">'
    for num, label, completed in steps:
        if completed:
            css = "step-completed"
            icon = "✓"
        elif (num == "1" and stage == 0) or (num == "2" and stage == 1) or (num == "3" and stage == 2):
            css = "step-active"
            icon = num
        else:
            css = "step-pending"
            icon = num

        html += f"""
        <div class="step">
            <div class="step-circle {css}">{icon}</div>
            <div class="step-label">{label}</div>
        </div>
        """
    html += "</div>"
    st.markdown(html, unsafe_allow_html=True)


def render_image_preview(label: str, url: str):
    """Render an image with a label in a styled container."""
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
    """Render a reset button to clear the session."""
    col1, col2, col3 = st.columns([1, 2, 1])
    with col2:
        if st.button("🔄 Start Over", use_container_width=True, type="secondary"):
            session_id = st.session_state.session_id
            api_delete(f"/api/session/{session_id}")
            for key in list(st.session_state.keys()):
                del st.session_state[key]
            st.rerun()


# ---------------------------------------------------------------------------
# Header
# ---------------------------------------------------------------------------
st.markdown("<h2 style='text-align: center; margin-bottom: 0.2rem;'>👗 Virtual Try-On</h2>", unsafe_allow_html=True)
st.markdown("<p style='text-align: center; color: #6c757d; font-size: 0.9rem;'>Try on outfits layer by layer</p>", unsafe_allow_html=True)
render_step_indicator()
st.divider()

# ---------------------------------------------------------------------------
# Stage 1: Avatar Calibration
# ---------------------------------------------------------------------------
with st.container():
    st.markdown("<div class='mobile-card'>", unsafe_allow_html=True)
    st.markdown("<div class='stage-title'>✨ Stage 1: Calibrate Avatar</div>", unsafe_allow_html=True)
    st.markdown(
        "<div class='stage-desc'>Upload your full-body photo and set your body profile. "
        "We'll reshape your avatar while keeping your face untouched.</div>",
        unsafe_allow_html=True,
    )

    baseline_file = st.file_uploader(
        "📸 Upload Your Full-Body Photo",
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

    if st.button("✨ Calibrate Avatar", use_container_width=True, type="primary"):
        if not baseline_file:
            st.warning("Please upload a baseline photo first.")
        else:
            with st.spinner("Calibrating your avatar... This may take 30-60 seconds."):
                files = {"baseline_image": (baseline_file.name, baseline_file.getvalue(), baseline_file.type)}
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

    # Show calibrated result if available
    if st.session_state.calibrated_image_url:
        render_image_preview("Calibrated Avatar", st.session_state.calibrated_image_url)

    st.markdown("</div>", unsafe_allow_html=True)

st.divider()

# ---------------------------------------------------------------------------
# Stage 2: Inner Garment
# ---------------------------------------------------------------------------
stage2_disabled = st.session_state.stage < 1

with st.container():
    opacity = "opacity: 0.5; pointer-events: none;" if stage2_disabled else ""
    st.markdown(f"<div class='mobile-card' style='{opacity}'>", unsafe_allow_html=True)
    st.markdown("<div class='stage-title'>👕 Stage 2: Apply Base Layer</div>", unsafe_allow_html=True)
    st.markdown(
        "<div class='stage-desc'>Upload a flat-lay image of an inner garment (T-shirt, blouse, or shirt). "
        "We'll render it onto your calibrated avatar.</div>",
        unsafe_allow_html=True,
    )

    inner_file = st.file_uploader(
        "👕 Upload Inner Garment",
        type=["png", "jpg", "jpeg"],
        key="inner_uploader",
        disabled=stage2_disabled,
    )

    btn_disabled = stage2_disabled or not inner_file
    if st.button("👕 Apply Base Layer", use_container_width=True, type="primary", disabled=btn_disabled):
        with st.spinner("Applying inner garment... This may take 30-60 seconds."):
            files = {"inner_garment": (inner_file.name, inner_file.getvalue(), inner_file.type)}
            data = {"session_id": st.session_state.session_id}
            result = api_post("/api/tryon-inner", files=files, data=data)
            if result:
                st.session_state.stage = 2
                st.session_state.inner_layer_image_url = result.get("image_url")
                st.success("Inner garment applied!")
                st.rerun()

    # Show side-by-side comparison
    if st.session_state.inner_layer_image_url:
        comp1, comp2 = st.columns(2)
        with comp1:
            render_image_preview("Calibrated", st.session_state.calibrated_image_url)
        with comp2:
            render_image_preview("Inner Layer", st.session_state.inner_layer_image_url)

    st.markdown("</div>", unsafe_allow_html=True)

st.divider()

# ---------------------------------------------------------------------------
# Stage 3: Outer Garment (Multi-Layering)
# ---------------------------------------------------------------------------
stage3_disabled = st.session_state.stage < 2

with st.container():
    opacity = "opacity: 0.5; pointer-events: none;" if stage3_disabled else ""
    st.markdown(f"<div class='mobile-card' style='{opacity}'>", unsafe_allow_html=True)
    st.markdown("<div class='stage-title'>🧥 Stage 3: Layer Outer Garment</div>", unsafe_allow_html=True)
    st.markdown(
        "<div class='stage-desc'>Upload a flat-lay image of an outer garment (jacket, coat, or cardigan). "
        "We'll layer it over your inner garment while preserving visible shirt areas.</div>",
        unsafe_allow_html=True,
    )

    outer_file = st.file_uploader(
        "🧥 Upload Outer Garment",
        type=["png", "jpg", "jpeg"],
        key="outer_uploader",
        disabled=stage3_disabled,
    )

    btn_disabled = stage3_disabled or not outer_file
    if st.button("🧥 Layer Jacket Over Top", use_container_width=True, type="primary", disabled=btn_disabled):
        with st.spinner("Layering outer garment... This may take 30-60 seconds."):
            files = {"outer_garment": (outer_file.name, outer_file.getvalue(), outer_file.type)}
            data = {"session_id": st.session_state.session_id}
            result = api_post("/api/tryon-outer", files=files, data=data)
            if result:
                st.session_state.stage = 3
                st.session_state.final_image_url = result.get("image_url")
                st.success("Multi-layer look complete!")
                st.rerun()

    # Show three-column comparison
    if st.session_state.final_image_url:
        comp1, comp2, comp3 = st.columns(3)
        with comp1:
            render_image_preview("Calibrated", st.session_state.calibrated_image_url)
        with comp2:
            render_image_preview("Inner Layer", st.session_state.inner_layer_image_url)
        with comp3:
            render_image_preview("Final Look", st.session_state.final_image_url)

    st.markdown("</div>", unsafe_allow_html=True)

st.divider()

# ---------------------------------------------------------------------------
# Footer
# ---------------------------------------------------------------------------
render_reset_button()

st.markdown(
    "<p style='text-align: center; color: #adb5bd; font-size: 0.75rem; margin-top: 1rem;'>"
    "Powered by Kie.ai API • FastAPI + Streamlit • PoC Demo"
    "</p>",
    unsafe_allow_html=True,
)
