# Virtual Try-On PoC — Implementation Plan

**Prepared for**: Team Lead / Engineering Review  
**Prepared by**: AI Engineering (Solo Contributor)  
**Date**: May 2026  
**Status**: Ready for Review & Development

---

## 1. Executive Summary

### 1.1 — What This PoC Demonstrates

This Proof-of-Concept validates a **3-stage sequential virtual try-on pipeline** that lets users layer garments (inner + outer) on a calibrated body avatar using generative AI via the Kie.ai API gateway. The demo targets a **mobile viewport simulation** to show client viability for an iOS/Android fashion tech product.

**Core Innovation**: Multi-layer garment stacking with facial feature preservation and regional mask context to prevent outer garments from overwriting inner layers.

### 1.2 — Goals & Success Criteria

| # | Goal | Success Criteria |
|---|---|---|
| 1 | Avatar Calibration | User uploads a baseline photo, selects body profile (skinny/athletic/plus-size), and receives a calibrated avatar with face structurally locked |
| 2 | Inner Garment Try-On | A flat-lay T-shirt/blouse is realistically rendered onto the calibrated avatar |
| 3 | Multi-Layer Try-On | An outer jacket/coat is layered over the inner garment without completely erasing the visible center-torso shirt area |
| 4 | Mobile UX Simulation | Streamlit frontend presents a 375px-centered mobile viewport with progressive stage unlocking and visual side-by-side comparisons |
| 5 | API Resilience | All Kie.ai async calls handle timeouts, rate limits (429), and failures with graceful error messages |

### 1.3 — Scope Boundaries (In vs. Out)

| In Scope | Out of Scope (Post-PoC) |
|---|---|
| Single-user demo session | User authentication / accounts |
| In-memory session state (no DB) | Persistent user history / PostgreSQL |
| Frontal, full-body baseline photos only | Side-angle, seated, or partial-body photos |
| Kie.ai API integration (async task model) | Self-hosted diffusion models |
| Upper-body garment categories only | Lower-body (pants, skirts, shoes) |
| Desktop browser mobile simulation | Native iOS/Android app development |
| Single-session state (resets on server restart) | Distributed session store (Redis) |

---

## 2. Architecture

```
┌─────────────────┐         ┌────────────────────────────────┐         ┌────────────┐
│   Streamlit      │  HTTP   │        FastAPI Backend         │  Async   │   Kie.ai   │
│   Mobile UI      │◄───────►│  main.py + config.py            │◄───────►│    API     │
│   (app.py)       │         │  In-memory session state        │         │  Gateway   │
│   localhost:8501 │         │  localhost:8000                  │         │            │
└─────────────────┘         └────────────────────────────────┘         └────────────┘
                                     │
                                     ▼
                              /outputs/  (static file mount)
```

**Tech Stack**: Python FastAPI, httpx (async HTTP), Pillow (image processing), Streamlit (frontend), Kie.ai API (async task model: create → poll → download).

---

## 3. Deliverables

| # | File | Purpose |
|---|---|---|
| 1 | `config.py` | Central configuration: env vars, endpoint mapping, timeouts, constants |
| 2 | `main.py` | FastAPI backend: 4 REST endpoints, Kie.ai client, image processing, error handling |
| 3 | `app.py` | Streamlit frontend: mobile viewport simulation, 3-stage progressive UI |
| 4 | `requirements.txt` | Pinned Python dependencies |
| 5 | `.env.example` | Environment variable template for team onboarding |
| 6 | `README.md` | Setup instructions, run commands, and troubleshooting guide |

---

## 4. Resource Requirements

### 4.1 — Kie.ai API Budget

| Stage | Model Type | Estimated Credits per Call | Calls per Demo | Total per Demo |
|---|---|---|---|---|
| 1 (Calibration) | Inpainting (Stable Diffusion) | ~0.015 | 1 | ~0.015 |
| 2 (Inner) | VTON (IDM-VTON / CatVTON) | ~0.02 | 1 | ~0.02 |
| 3 (Outer) | VTON (IDM-VTON / CatVTON) | ~0.02 | 1 | ~0.02 |
| **Total** | — | — | **3** | **~0.055 credits** |

**Recommendation**: Allocate **$10–$20** in Kie.ai credits for the PoC phase (enough for 180–360 full demo runs).

### 4.2 — Local Development Hardware

- **CPU**: Any modern multi-core (no GPU required — all inference happens on Kie.ai)
- **RAM**: 4GB+ (Pillow image processing + FastAPI)
- **Storage**: ~500MB for dependencies + output images
- **Network**: Stable internet (required for Kie.ai async polling)

### 4.3 — Time Estimate

| Phase | Task | Estimated Hours |
|---|---|---|
| 1 | `config.py` + env setup | 0.5 |
| 2 | `main.py` backend (models, helpers, endpoints, error handling) | 4–5 |
| 3 | `app.py` frontend (CSS, forms, progress spinners, comparisons) | 3–4 |
| 4 | Integration testing + Kie.ai endpoint validation | 2–3 |
| 5 | Polish, README, demo rehearsal | 1–2 |
| **Total** | | **~12–15 hours** |

---

## 5. Phase 1 — `config.py` (Central Configuration)

**Purpose**: Single source of truth for all environment-tunable parameters.

| Constant | Env Var | Default | Description |
|---|---|---|---|
| `KIE_API_KEY` | `KIE_API_KEY` | `""` | Bearer token for Kie.ai |
| `KIE_BASE_URL` | `KIE_BASE_URL` | `"https://api.kie.ai"` | Base URL of Kie.ai gateway |
| `KIE_VTON_ENDPOINT` | `KIE_VTON_ENDPOINT` | `"/v1/tasks/virtual-tryon"` | VTON model endpoint slug |
| `KIE_INPAINT_ENDPOINT` | `KIE_INPAINT_ENDPOINT` | `"/v1/tasks/inpainting"` | Inpainting model endpoint slug |
| `KIE_TASK_STATUS_URL` | `KIE_TASK_STATUS_URL` | `"/v1/tasks/{task_id}"` | Task polling URL template |
| `POLL_INTERVAL` | — | `2` | Seconds between poll attempts |
| `POLL_MAX_ATTEMPTS` | — | `60` | Max poll attempts before timeout |
| `REQUEST_TIMEOUT` | — | `30` | Seconds for single HTTP request timeout |
| `DOWNLOAD_RETRIES` | — | `3` | Retries for downloading result images |
| `OUTPUT_DIR` | — | `"outputs"` | Local directory for generated images |
| `MAX_IMAGE_DIMENSION` | — | `1024` | Max px on longest side before resize |
| `BACKEND_URL` | — | `"http://localhost:8000"` | Used by Streamlit to call backend |

---

## 6. Phase 2 — `main.py` (FastAPI Backend)

### 6.1 — App Bootstrap & Middleware

- Instantiate `FastAPI(title="Virtual Try-On PoC")`
- Add `CORSMiddleware` allowing `*` origin (required for Streamlit → FastAPI cross-port calls)
- Auto-create `outputs/` directory on startup via `Path(OUTPUT_DIR).mkdir(exist_ok=True)`
- Mount `StaticFiles(directory=OUTPUT_DIR, html=True)` at `/outputs`
- Load `.env` via `dotenv`

### 6.2 — Data Models (Pydantic)

```python
class FitType(str, Enum):
    DEFAULT = "default"
    SKINNY = "skinny"
    ATHLETIC = "athletic"
    PLUS_SIZE = "plus-size"

class UserSession(BaseModel):
    session_id: str
    baseline_image: str | None = None
    calibrated_image: str | None = None
    inner_layer_image: str | None = None
    final_image: str | None = None
    height: int | None = None
    weight: int | None = None
    fit_type: FitType | None = None

class ErrorResponse(BaseModel):
    error: str
    stage: str | None = None
    detail: str | None = None
```

### 6.3 — Kie.ai Client Helpers

**`async def call_kie_create(endpoint_key: str, payload: dict) -> str`**
- POST to `KIE_BASE_URL + endpoint_key`
- Headers: `Authorization: Bearer {KIE_API_KEY}`, `Content-Type: application/json`
- Returns `task_id` from response JSON
- Raises `KieApiError` on non-200, `KieTimeoutError` on timeout

**`async def poll_kie_task(task_id: str) -> dict`**
- GET `KIE_BASE_URL + KIE_TASK_STATUS_URL.format(task_id=task_id)`
- Exponential backoff polling, returns result when `status == "completed"`
- Raises `KieTimeoutError` if max attempts exceeded

**`async def download_result_image(url: str, save_path: Path) -> Path`**
- Downloads image from Kie.ai result URL with `DOWNLOAD_RETRIES` retries

### 6.4 — Image Processing Helpers

**`def normalize_image(image_bytes: bytes) -> bytes`**
- Resizes to max 1024px on longest side, converts to RGB, re-encodes as PNG

**`def generate_body_mask(image_path: Path) -> bytes`**
- Creates mask: white (repaint) for body below top 18%, black (preserve) for face/head region
- **Note**: Demo-quality heuristic; production would use face detection (MediaPipe/dlib)

**`def build_calibration_prompt(height, weight, fit_type) -> tuple[str, str]`**
- Returns `(prompt, negative_prompt)` for inpainting body reshaping while preserving face

### 6.5 — Endpoints

| Endpoint | Method | Input | Output |
|---|---|---|---|
| `/api/calibrate-avatar` | POST | session_id, baseline_image, height, weight, fit_type | calibrated_image_url |
| `/api/tryon-inner` | POST | session_id, inner_garment | inner_layer_image_url |
| `/api/tryon-outer` | POST | session_id, outer_garment | final_image_url |
| `/api/session/{session_id}` | GET | session_id | full UserSession state |

### 6.6 — Error Handling

- `502` — Kie.ai returns non-200
- `504` — Kie.ai task times out
- `429` — Rate limit exceeded (Kie.ai returns 429)
- `422` — Stage gate violation (e.g., trying Stage 2 before Stage 1)
- `500` — Unexpected server error
- All errors wrapped in `ErrorResponse` Pydantic model

---

## 7. Phase 3 — `app.py` (Streamlit Mobile Frontend)

### 7.1 — Mobile Viewport Simulation

- Custom CSS injection via `st.markdown(..., unsafe_allow_html=True)`
- 375px max-width centered container
- Hidden Streamlit header/footer chrome
- Step indicator with 3 stages (Calibrate → Inner → Outer)

### 7.2 — Progressive Stage Unlocking

| Stage | Unlocked When | UI Action |
|---|---|---|
| 1 (Avatar Calibration) | Always | Upload baseline photo, set height/weight/fit, click "Calibrate Avatar" |
| 2 (Inner Garment) | Stage 1 complete | Upload inner garment, click "Apply Base Layer" |
| 3 (Outer Garment) | Stage 2 complete | Upload outer garment, click "Layer Jacket Over Top" |

### 7.3 — Visual Comparisons

- After Stage 2: Side-by-side (Calibrated Avatar | Inner Layer Result)
- After Stage 3: Three-column (Calibrated | Inner Layer | Final Multi-Layer Look)

### 7.4 — Session Recovery

- `st.session_state` persists across reruns
- On page load, calls `GET /api/session/{session_id}` to recover backend state
- "Start Over" button clears all state

---

## 8. Risk Assessment

| # | Risk | Probability | Impact | Mitigation |
|---|---|---|---|---|
| 1 | Kie.ai VTON endpoint doesn't support `negative_prompt` or `mask` | Medium | High | Backend implements `try/except` safety net: if API rejects extra params (HTTP 400/422), it automatically strips them and retries with a baseline VTON payload. User session never hard-drops. See Section 8.1 below. |
| 2 | Kie.ai API downtime or 429 rate limiting during demo | Low–Medium | High | Exponential backoff polling; cache successful results; have pre-generated fallback images |
| 3 | Body mask heuristic fails on non-standard photos | Medium | Medium | Document input requirements; add pre-upload validation; production would use face detection |
| 4 | Kie.ai credits exhausted mid-development | Low | High | Monitor dashboard; budget $10–$20 upfront |
| 5 | Stage 3 outer garment overwrites inner layer completely | Medium | High | Uses `negative_prompt` + optional regional mask. If unsupported, backend falls back to baseline VTON. See Section 8.1 below. |
| 6 | Session state lost on FastAPI restart | Medium | Low | Acceptable for PoC; add recovery endpoint; production would use Redis |
| 7 | Image uploads too large for base64 encoding | Low | Medium | Normalize to 1024px before encoding; add file size check |
| 8 | Streamlit UI freezes during long API polling | High | Low | Acceptable for PoC; production would use WebSocket/SSE |

### 8.1 — Fallback Strategy for Stage 3 (Multi-Layer Bleeding)

**Problem**: The Kie.ai VTON endpoint may reject experimental parameters such as `negative_prompt` or `mask`, causing a hard failure during a live client demo.

**Solution — Backend `try/except` Safety Net**:

The FastAPI backend (`main.py`) implements a two-tier execution strategy for `/api/tryon-outer`:

1. **Primary Attempt**: Constructs a VTON payload including:
   - `human_img` (inner-layer result)
   - `garment_img` (outer garment)
   - `category`: `"upper_body"`
   - `negative_prompt`: `"completely covered torso, inner shirt hidden, undershirt not visible, full coverage jacket, no visible layers"`
   - *(Optional)* `mask`: center-torso preservation mask if the endpoint supports it

2. **Fallback Attempt** (triggered on `KieApiError` with status code 400 or 422):
   - Catches the rejection
   - Logs the failure: `Kie.ai rejected negative_prompt (status 400/422). Retrying without it.`
   - Automatically strips `negative_prompt` and `mask` from the payload
   - Retries the VTON call with a **baseline payload** containing only:
     - `human_img`
     - `garment_img`
     - `category`: `"upper_body"`
   - Continues polling and returns the result normally

3. **User Experience**: The frontend never sees an error. The session proceeds to Stage 3 completion. The only visible difference is that the inner shirt may be less visible than the ideal case, which is documented as an experimental feature limitation.

**Code Pattern**:
```python
try:
    task_id = await call_kie_create(config.KIE_VTON_ENDPOINT, payload_with_negative_prompt)
except KieApiError as exc:
    if exc.status_code in (400, 422):
        # Fallback: retry without experimental params
        fallback_payload = {
            "human_img": payload["human_img"],
            "garment_img": payload["garment_img"],
            "category": "upper_body",
        }
        task_id = await call_kie_create(config.KIE_VTON_ENDPOINT, fallback_payload)
    else:
        raise
```

This pattern ensures **zero session breakage** during a live demo, even if Kie.ai's endpoint contract differs from expectations.

---

## 9. Testing & Validation Strategy

### 9.1 — Integration Tests (End-to-End)

| Test | Steps | Pass Criteria |
|---|---|---|
| Happy Path: Full Pipeline | 1. Upload baseline → 2. Upload inner → 3. Upload outer | All 3 stages complete. Final image shows layered garments. |
| Default Fit Skip | Upload baseline with `fit_type=default` | No Kie.ai inpainting call made. Baseline returned as calibrated. |
| Kie.ai Timeout Handling | Simulate slow network | Backend returns 504 with clear error. Frontend shows error banner. |
| Stage Gate Enforcement | Try Stage 2 before Stage 1 | Backend returns 422. Frontend disables button. |
| Session Recovery | Complete Stage 1, refresh page | Stage 1 still marked complete; calibrated image still visible. |
| Fallback Logic Trigger | Force Kie.ai to reject `negative_prompt` | Backend retries with baseline payload. Session completes successfully. |

### 9.2 — Demo Day Checklist

- [ ] Pre-generate 2–3 complete demo result sets (in case of API failure)
- [ ] Test on target browser (Chrome, Safari, Edge)
- [ ] Verify mobile viewport renders correctly at 375px width
- [ ] Confirm all spinner states and error banners display properly
- [ ] Have `.env` with valid `KIE_API_KEY` ready
- [ ] Have Kie.ai dashboard open to monitor task status live

---

## 10. Security & Compliance Notes

### 10.1 — API Key Protection (Critical)

| Concern | Mitigation |
|---|---|
| API Key Exposure | `KIE_API_KEY` is server-side only. Never exposed in frontend, Git, or logs. Use `.env` + `.gitignore`. |
| `.env` in Git | **Mandated**: The `.env` file containing the active `KIE_API_KEY` token must be explicitly added to `.gitignore` to guarantee zero exposure in local git trees, accidental public repository commits, or developer environment log outputs. The repo ships with `.env.example` as a template only. |
| CORS | `*` allowed for local PoC only. Production must restrict to known domains. |
| File Uploads | Pillow open provides implicit validation. Add explicit MIME check in production. |
| Data Retention | Kie.ai retains media 14 days. Clear `outputs/` periodically. No PII in session state. |
| Rate Limiting | Kie.ai: 20 req/10s. Backend respects this. Client-side debouncing on buttons. |
| Session Isolation | Each `session_id` is a UUID. No cross-session data leakage. |

### 10.2 — Required `.gitignore` Rules

The repository must include a `.gitignore` file with at minimum the following entries:

```gitignore
# Environment Variables — NEVER commit active API keys
.env
.env.local

# Python
__pycache__/
*.py[cod]
*$py.class
venv/
.venv/

# Generated outputs (user images)
outputs/*.png
outputs/*.jpg
outputs/*.jpeg
```

**Enforcement**: CI/CD pipelines should reject any PR containing `.env` files or `__pycache__` directories.

---

## 11. Post-PoC Roadmap

If approved for production:

| Phase | Workstream |
|---|---|
| **MVP** | PostgreSQL + Redis for persistence and caching |
| **MVP** | OAuth/JWT authentication and saved avatar history |
| **MVP** | React Native / Flutter native mobile app |
| **MVP** | Flat-lay garment catalog with category tags |
| **V2** | Lower-body garment support (pants, skirts, shoes) |
| **V2** | Self-hosted VTON models (reduce API cost/latency) |
| **V2** | MediaPipe/dlib face detection for precise mask generation |
| **V2** | WebSocket/SSE for real-time generation progress |
| **V2** | A/B testing framework for model variant comparison |

---

## 12. Execution Order

| Step | File | Description | Est. Time |
|---|---|---|---|
| 1 | `config.py` | Constants, env vars, endpoint mapping | 0.5h |
| 2 | `main.py` | FastAPI app, CORS, static files, models, helpers, 4 endpoints | 4–5h |
| 3 | `app.py` | Streamlit app with mobile viewport, 3-stage form, progressive UI | 3–4h |
| 4 | `requirements.txt` | Dependency list | 0.25h |
| 5 | `.env.example` | Env var template | 0.25h |
| 6 | `README.md` | Setup instructions, run commands, troubleshooting | 1h |
| 7 | Integration Testing | Validate Kie.ai endpoints, test full pipeline end-to-end | 2–3h |
| 8 | Polish & Demo Prep | Pre-generate fallback results, test UI on target browsers | 1–2h |
| **Total** | | | **~12–15 hours** |

---

## 13. Go/No-Go Criteria

**Go**: Proceed if:
- [ ] Team lead approves Kie.ai budget (~$10–$20)
- [ ] Valid `KIE_API_KEY` obtainable within 48 hours
- [ ] PoC demo date confirmed (target: within 1 week of kickoff)
- [ ] Test baseline photos and flat-lay garment images sourced

**No-Go / Pause** if:
- [ ] Kie.ai API does not support required VTON/inpainting models
- [ ] Budget for API credits not approved
- [ ] Alternative AI gateway preferred — plan needs revision

---

**Document Status**: `READY FOR TEAM LEAD REVIEW`  
**Next Action**: Await approval to proceed to implementation.
