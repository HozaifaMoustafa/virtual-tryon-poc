# Virtual Try-On PoC

> 2D Layered Virtual Try-On — Proof of Concept  
> FastAPI Backend × Streamlit Mobile Frontend × Kie.ai API Gateway

---

## What This Project Demonstrates

A **3-stage sequential virtual try-on pipeline** that lets users:

1. **Calibrate an avatar** from a baseline photo with body profile adjustments (height, weight, fit type) — face structurally locked via inpainting mask
2. **Apply an inner garment** (T-shirt, blouse, shirt) via Kie.ai VTON endpoint
3. **Layer an outer garment** (jacket, coat, cardigan) over the inner layer while preserving visible center-torso shirt area

The frontend simulates a **375px mobile viewport** to demonstrate iOS/Android UX viability.

---

## Architecture

```
┌─────────────────┐         ┌──────────────────────────────┐         ┌────────────┐
│   Streamlit      │  HTTP   │       FastAPI Backend        │  Async   │   Kie.ai   │
│   Mobile UI      │◄───────►│  main.py + config.py          │◄───────►│    API     │
│   (app.py)       │         │  In-memory session state      │         │  Gateway   │
│   localhost:8501 │         │  localhost:8000                │         │            │
└─────────────────┘         └──────────────────────────────┘         └────────────┘
                                     │
                                     ▼
                               /outputs/  (static file mount)
```

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python 3.11+, FastAPI, httpx (async HTTP), Pillow |
| Frontend | Streamlit (mobile viewport simulation) |
| AI Gateway | Kie.ai API (async task model: create → poll → download) |
| Models | IDM-VTON / CatVTON (VTON), Stable Diffusion Inpainting (avatar calibration) |

---

## Quick Start

### 1. Clone & Setup

```bash
cd virtual-tryon-poc
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Configure Environment

```bash
cp .env.example .env
# Edit .env and add your Kie.ai API key
```

### 3. Run the Backend

```bash
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

### 4. Run the Frontend (new terminal)

```bash
streamlit run app.py
```

### 5. Open Browser

- Backend docs: http://localhost:8000/docs  
- Frontend UI: http://localhost:8501

---

## Project Structure

```
virtual-tryon-poc/
├── README.md              # This file
├── PLAN.md                # Full implementation plan
├── PROGRESS.md            # Development log
├── .env.example           # Environment variable template
├── .gitignore             # Git ignore rules (critical for security)
├── requirements.txt       # Python dependencies
├── config.py              # Central configuration
├── main.py                # FastAPI backend
├── app.py                 # Streamlit frontend
└── outputs/               # Generated images (auto-created)
```

---

## Key Features

- ✅ **Avatar Calibration** — Body profile reshaping with facial feature preservation via inpainting mask
- ✅ **Inner Garment Try-On** — Realistic VTON rendering on calibrated avatar
- ✅ **Multi-Layer Stacking** — Outer garment layered over inner with negative prompts and mask context
- ✅ **Mobile UX Simulation** — 375px centered viewport with progressive stage unlocking
- ✅ **Async API Resilience** — Exponential backoff polling, timeout handling, rate limit awareness
- ✅ **Session Recovery** — Page refresh preserves stage progress via backend session endpoint
- ✅ **Fallback Safety Net** — If Kie.ai rejects experimental params (`negative_prompt`, `mask`), backend automatically retries with baseline VTON payload. Zero session breakage.

---

## Security & Environment Protection

### ⚠️ Critical: Protect Your API Key

This project requires a **Kie.ai API key** (`KIE_API_KEY`). This key must **never** be committed to Git or exposed in any public context.

**Required steps**:

1. **The `.env` file is already ignored** — The repository ships with a `.gitignore` that explicitly excludes `.env`, `.env.local`, and all Python cache/venv directories.

2. **Never commit your real `.env`** — The repo contains `.env.example` as a template. Copy it and fill in your actual key locally:
   ```bash
   cp .env.example .env
   # Edit .env and add your real KIE_API_KEY
   ```

3. **Verify before committing**:
   ```bash
   git status
   # Ensure .env does NOT appear in the untracked/modified list
   ```

4. **If you accidentally commit `.env`**:
   ```bash
   git rm --cached .env
   git commit -m "security: remove exposed env file from tracking"
   # Then rotate your API key immediately via Kie.ai dashboard
   ```

### `.gitignore` Highlights

```gitignore
# Environment Variables — NEVER commit active API keys
.env
.env.local

# Python
__pycache__/
*.py[cod]
venv/
.venv/

# Generated outputs (user images)
outputs/*.png
outputs/*.jpg
outputs/*.jpeg
```

**Note**: CI/CD pipelines should reject any PR containing `.env` files or `__pycache__` directories.

---

## For Reviewers

This is a **Proof of Concept**, not a production system. Key limitations:

- In-memory session state (resets on server restart)
- Heuristic face mask (top 18% preservation — production would use MediaPipe)
- Synchronous Streamlit HTTP calls (acceptable for demo; production would use WebSocket/SSE)
- Upper-body garments only
- No persistent user database

See `PLAN.md` Section 8 (Risk Assessment) and Section 11 (Post-PoC Roadmap) for full details.

---

## License

Proprietary — For evaluation purposes only.
