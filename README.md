# My Closet

A personal closet app for Android, iPhone and the web. The phone and web apps run entirely on your device. There is also a Python version (FastAPI + SQLite) you run on your own computer.

- **Closet**: photograph your clothes and the background is removed. Or paste a shop's product link and pick its pictures, with the name, brand and price filled in. Each piece can hold several pictures, including one for the back.
- **Try on**: an animated 3D figure wears your pieces. Tap one and it turns around in it. Set its shape, build, height, skin, hair or headscarf, make it walk, drag to turn it, and save outfits.
- **Ideas**: looks put together from pieces that are clean now. Add a picture you like (upload, paste, or Pinterest link) to find your closest pieces by type and colour.
- **Laundry**: "Wear today" counts wears, and pieces move to the wash pile at their limit. "Wash all" and "All clean" move a whole pile. Status changes can be undone.

Your figure's settings stay in your browser. You can match its skin and hair colour to a photo of yourself, and that photo is never uploaded.

## Phone and web apps

They share the screens in `closet/static`, with `closet/static/device` doing the server's work on the device. Clothes, photos and cut-outs are stored there and the app never sends them anywhere. Only links you paste are contacted, for their page and pictures. Nobody else has a copy, so use the backup button (top right of the closet) now and then, and before changing phones or deleting the app.

GitHub builds and tests all three on every push (Actions, "Apps"). Under a run's artifacts:

| File | What to do with it |
|---|---|
| `closet-android` | Open `my-closet.apk` on an Android phone and allow the install. |
| `closet-iphone-unsigned` | Needs signing with an Apple account before an iPhone accepts it: from a Mac with Xcode (`npm run ios`), or through TestFlight with a paid developer account. |
| `closet-web` | Put the folder on any https site, then choose Install app in the browser. |

Build them yourself (Node 24, plus Android Studio or Xcode):

```bash
cd mobile
npm install && npm run models     # models: once, 27 MB
npm run android                   # or: npm run ios, npm run build:web
npm test
```

- **Android updates**: without your own key, each GitHub build is signed differently, so updating means saving a backup, uninstalling, then restoring. To avoid that, add the repository secrets `ANDROID_KEYSTORE` (base64 of a `.jks` file), `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS`.
- **Publishing the web app**: set Pages to "GitHub Actions" and the repository variable `PUBLISH_WEB` to `true`. It then goes live from the default branch.
- **Shop and Pinterest links** work in the phone apps. Browsers block most of them, so in the web app save the picture and add it as a photo.
- The app's id is `com.hozaifamoustafa.closet`. Change it before the first store release if you want another, because it's fixed afterwards.

## Run the Python version

```bash
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
python -m closet.download_models                  # once, about 220 MB
uvicorn main:app                                  # open http://localhost:8000
```

No GPU or API key is needed. Without the models the app still runs, with simpler background removal and pieces in inspiration photos marked by hand.

To use it from your phone on the same Wi-Fi, run `uvicorn main:app --host 0.0.0.0` and open `http://<computer-ip>:8000`. **There is no login**: anyone on that network can see your closet, so don't put it on the public internet yet.

Photos of your clothes and the database stay in `data/`, which git ignores. Tests: `python -m pytest`.

## Limits

- The figure is a stylised 3D person, not your photo or exact measurements. Clothes are shaped from each picture's outline, so loose drape, layers and fine detail are approximate, and it is not a guide to size.
- Front photos of one piece, laid flat or on a hanger with the sleeves visible, give the best result. Without a back picture, the back is filled with plain cloth from the front.
- Shoes take their colour and height from the photo, not their exact design. Accessories appear beside the figure, not on it.
- Some shops block apps from reading their pages. Save the picture and upload it instead.
- Matching uses type and colour. It does not compare pattern, cut or fabric.
- Detection finds tops, bottoms and dresses, and works best with one person in the photo. Mark bags and accessories by hand, and shoes too in the Python version.

## Credits

The figure is built by `tools/build_avatar.py` from [MakeHuman](https://github.com/makehumancommunity/makehuman) base assets (CC0). Three.js (MIT) and the Figtree font (OFL) are bundled in `closet/static/vendor/`, so the page loads nothing from other sites except shop previews while you import.

---

# Earlier experiment: AI try-on

`app.py` (Streamlit) and the `/api/calibrate-avatar` and `/api/tryon-*` routes are the original proof of concept. **They do not produce images yet**: the code calls placeholder Kie.ai addresses, and the local GPU models described below are a plan that has not been written. To open it, run `streamlit run app.py` next to the server.

## Virtual Try-On — Local ML Deployment (plan)

> 2D Layered Virtual Try-On — Self-Hosted Open-Source VTON Stack
> FastAPI Backend × Streamlit Mobile Frontend × Local PyTorch/Diffusers Inference

---

## What This Project Demonstrates

A **3-stage sequential virtual try-on pipeline** powered entirely by **self-hosted, open-source generative AI models** running on local GPU infrastructure. Users can:

1. **Calibrate an avatar** from a baseline photo with body profile adjustments (height, weight, fit type) — face preserved via **InstantID + IP-Adapter-FaceID** embedding-level identity lock
2. **Apply an inner garment** (T-shirt, blouse, shirt) via local **IDM-VTON** or **CatVTON** inference with SAM-generated torso masking and pose-aligned garment warping
3. **Layer an outer garment** (jacket, coat, cardigan) over the inner layer with **SAM-generated layer isolation masks** preventing pixel bleeding across garment boundaries

The frontend simulates a **375px mobile viewport** to demonstrate iOS/Android UX viability.

---

## Architecture

```
┌─────────────────┐         ┌────────────────────────────────────┐         ┌──────────────────┐
│   Streamlit      │  HTTP   │       FastAPI Backend               │  Local   │   PyTorch /      │
│   Mobile UI      │◄───────►│  main.py + config.py                │◄────────►│   Diffusers      │
│   (app.py)       │         │  VRAM Orchestrator                  │  GPU     │   Inference      │
│   localhost:8501 │         │  localhost:8000                      │  Infer.  │   Engine         │
└─────────────────┘         └────────────────────────────────────┘         └──────────────────┘
                                       │                                            │
                                       ▼                                            ▼
                                 /outputs/                                   Local GPU VRAM
                              (static files)                              (RTX 4090 / A10G / A100)
                                                                          ┌──────────────────┐
                                                                          │ IDM-VTON/CatVTON  │
                                                                          │ InstantID+FaceID  │
                                                                          │ DensePose+OpenPose│
                                                                          │ SAM               │
                                                                          └──────────────────┘
```

**Inference Flow**: Streamlit → FastAPI endpoint → VRAM Orchestrator loads model(s) into GPU → PyTorch/Diffusers pipeline runs local inference → result saved to `/outputs/` → Streamlit displays image. No external API calls. No network-dependent polling. No third-party credit consumption.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python 3.11+, FastAPI, Pydantic, Pillow |
| Configuration | pydantic-settings (type-safe env var loading) |
| ML Framework | PyTorch 2.x, HuggingFace Diffusers 0.30.x+ |
| Face Analysis | InsightFace (detection + alignment + identity embedding) |
| Face Preservation | InstantID + IP-Adapter-FaceID (embedding-level identity lock) |
| Pose Estimation | DensePose (Detectron2) + OpenPose (skeletal keypoints) |
| Segmentation | SAM — Segment Anything Model (ViT-H / ViT-B) |
| VTON Models | IDM-VTON (primary) / CatVTON (alternative, A/B comparison) |
| Frontend | Streamlit (mobile viewport simulation) |
| Model Hub | HuggingFace Hub (weight download + caching) |

---

## Environment Setup

### Prerequisites

- Python 3.11 or higher
- NVIDIA GPU with CUDA support (minimum 24 GB VRAM recommended: RTX 4090, A10G, or A100)
- CUDA Toolkit 12.1+ (matching PyTorch build)
- ~50 GB free disk space for model weights
- pip (Python package manager)

### 1. Clone & Create Virtual Environment

```bash
cd virtual-tryon-poc

# Create virtual environment
python -m venv venv

# Activate (Windows)
venv\Scripts\activate

# Activate (macOS/Linux)
source venv/bin/activate
```

### 2. Install Dependencies

```bash
pip install -r requirements.txt
```

Key dependencies:
- `torch` — GPU-accelerated tensor computation
- `diffusers` — HuggingFace diffusion model pipelines
- `insightface` — Face detection, alignment, and identity embedding
- `detectron2` — DensePose body surface correspondence
- `segment-anything` — SAM automated mask generation
- `fastapi` — REST API framework
- `streamlit` — Frontend framework
- `pydantic-settings` — Type-safe configuration

### 3. Configure Environment Variables

```bash
cp .env.example .env
```

Your `.env` file should contain:

```env
BACKEND_URL=http://localhost:8000
SANDBOX_MODE=true
CACHE_FALLBACK=true
MODEL_DIR=./models
DEVICE=cuda
VRAM_BUDGET_GB=16
VTON_MODEL=idm-vton
```

| Variable | Purpose |
|---|---|
| `SANDBOX_MODE` | When `true`, serves cached assets if local inference is unavailable |
| `CACHE_FALLBACK` | When `true`, pre-generated asset sets are used as demo safety net |
| `MODEL_DIR` | Local directory for downloaded model weights |
| `DEVICE` | PyTorch device (`cuda`, `cpu`, or `mps`) |
| `VRAM_BUDGET_GB` | Maximum VRAM allocation for the sequential loading scheduler |
| `VTON_MODEL` | Active VTON model (`idm-vton` or `catvton`) |

### 4. Download Model Weights

```bash
# Download all model weights to MODEL_DIR
python scripts/download_models.py
```

Models downloaded:
- **IDM-VTON** — Primary garment warping (~8–12 GB FP16)
- **CatVTON** — Alternative lightweight VTON (~6–8 GB FP16)
- **InstantID** — Face identity embedding (~2–3 GB FP16)
- **IP-Adapter-FaceID** — Cross-attention face injection (~1–2 GB FP16)
- **DensePose** — Dense body surface mapping (~1.5–2 GB FP16)
- **OpenPose** — Skeletal keypoint estimation (~0.5–1 GB FP16)
- **SAM (ViT-H)** — Automated segmentation (~2–3 GB FP16)

### 5. Run the Backend

```bash
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Verify at: [http://localhost:8000/health](http://localhost:8000/health) (includes GPU/VRAM status)

### 6. Run the Frontend (new terminal)

```bash
streamlit run app.py
```

Open at: [http://localhost:8501](http://localhost:8501)

---

## Project Structure

```
virtual-tryon-poc/
├── README.md              # This file — setup & run instructions
├── PLAN.md                # Full 13-section local ML deployment blueprint
├── PROGRESS.md            # Development log & decisions ledger
├── config.py              # Pydantic BaseSettings + model configuration
├── main.py                # FastAPI backend (6 endpoints + local inference)
├── app.py                 # Streamlit mobile-simulated frontend
├── requirements.txt       # Python dependencies (pinned versions)
├── .env.example           # Environment variable template
├── .gitignore             # Git ignore rules
├── models/                # Downloaded model weights (gitignored)
├── scripts/               # Utility scripts (model download, etc.)
└── outputs/               # Generated images (auto-created, gitignored)
    ├── .gitkeep
    ├── demo_set_a/        # Cached asset set A (default fit)
    ├── demo_set_b/        # Cached asset set B (athletic fit)
    └── demo_set_c/        # Cached asset set C (skinny fit)
```

---

## API Endpoints

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/api/calibrate-avatar` | Stage 1: Avatar calibration (local inpainting + InstantID + IP-Adapter-FaceID) |
| `POST` | `/api/tryon-inner` | Stage 2: Inner garment try-on (local IDM-VTON/CatVTON + SAM + pose) |
| `POST` | `/api/tryon-outer` | Stage 3: Outer garment multi-layering (local VTON + SAM layer isolation) |
| `GET` | `/api/session/{session_id}` | Retrieve session state |
| `DELETE` | `/api/session/{session_id}` | Clear session |
| `GET` | `/health` | Health check (includes GPU/VRAM status and loaded models) |

---

## Key Features

- **Embedding-Level Face Preservation** — InstantID + IP-Adapter-FaceID preserve facial identity at the embedding level, replacing the old heuristic 18% mask with pixel-precise, pose-invariant identity lock
- **Automated Layer Isolation** — SAM generates pixel-accurate inner-garment visibility masks for true multi-layer rendering without pixel bleeding
- **Pose-Aware Garment Warping** — DensePose + OpenPose provide structural body mapping for pose-aligned garment deformation based on actual body proportions
- **VRAM-Orchestrated Multi-Model Inference** — Sequential loading scheduler prevents OOM errors by loading models on-demand and offloading after inference (peak ~12–16 GB VRAM)
- **Dual VTON Engine** — IDM-VTON (high quality, TPS warping) and CatVTON (lightweight, latent concatenation) with A/B switching via environment variable
- **Mobile UX Simulation** — 375px locked center column with progressive stage unlocking
- **Sandbox Mode** — Cached pre-generated asset sets serve as zero-latency demo fallback when live inference is unavailable
- **Session Recovery** — Page refresh preserves stage progress via backend session endpoint

---

## Security & Environment Protection

### Model Weight & Configuration Security

1. **No third-party API keys required** — All inference runs locally. No `KIE_API_KEY` or external credentials in the codebase.

2. **`.env` is gitignored** — The `.gitignore` explicitly excludes `.env`, `.env.local`, and all Python cache/venv directories.

3. **Model weights are gitignored** — The `models/` directory and all common weight formats (`.bin`, `.safetensors`, `.pt`, `.pth`) are excluded from Git.

4. **Verify before committing**:
   ```bash
   git status
   # Ensure .env and models/ do NOT appear in the untracked/modified list
   ```

### `.gitignore` Highlights

```gitignore
.env
.env.local
__pycache__/
*.py[cod]
venv/
.venv/
outputs/*.png
outputs/*.jpg
outputs/*.jpeg
!outputs/.gitkeep
models/
*.bin
*.safetensors
*.pt
*.pth
```

---

## Active Engineering Components

The following models and subsystems are being **actively integrated** into the local self-hosted architecture:

| # | Component | Status | Pipeline Role |
|---|---|---|---|
| 1 | **InstantID + IP-Adapter-FaceID** | 🔧 Integrating (Sprint 2, Step 6) | Embedding-level facial identity preservation — InstantID extracts 512-d face embeddings via InsightFace and injects them into the diffusion UNet; IP-Adapter-FaceID provides complementary cross-attention face injection for fine-grained feature preservation |
| 2 | **DensePose** | 🔧 Integrating (Sprint 2, Step 4) | Dense body surface correspondence — maps 2D image pixels to 3D body model UV coordinates for pose-aware garment warping and structural body contour scaling |
| 3 | **OpenPose** | 🔧 Integrating (Sprint 2, Step 4) | 2D skeletal keypoint estimation — 17+ body keypoints (shoulders, elbows, wrists, hips) for lightweight pose detection; serves as DensePose fallback when VRAM is constrained |
| 4 | **SAM (Segment Anything Model)** | 🔧 Integrating (Sprint 2, Step 5) | Automated pixel-accurate segmentation — generates masks for face/head (Stage 1), torso/garment region (Stage 2), and inner-garment visibility isolation (Stage 3); replaces all heuristic threshold approaches |
| 5 | **IDM-VTON** | 🔧 Integrating (Sprint 2, Step 7) | Primary VTON engine — TPS-based garment warping + UNet cross-attention weight injection for high-realism garment transfer with detail preservation on textured/printed fabrics |
| 6 | **CatVTON** | 🔧 Integrating (Sprint 2, Step 8) | Alternative VTON engine — lightweight latent concatenation conditioning for A/B quality comparison; lower VRAM footprint (~6–8 GB) for constrained GPU environments |
| 7 | **VRAM Orchestrator** | 🔧 Integrating (Sprint 2, Step 3) | Sequential model loading scheduler — loads models on-demand into GPU VRAM, runs inference, offloads to CPU RAM, clears cache; prevents OOM errors on single-GPU deployments (peak ~12–16 GB) |

### Known Limitations (Addressed in Future Iterations)

| # | Limitation | Impact | Planned Solution |
|---|---|---|---|
| 1 | **In-memory session state** (Python dict) | All state lost on FastAPI server restart; no multi-user support | Migrate to **PostgreSQL + Redis** for persistent, distributed sessions |
| 2 | **Synchronous Streamlit HTTP calls** | UI freezes during 5–15 second local inference per stage | Implement **WebSocket/SSE** for real-time generation progress updates |
| 3 | **Upper-body garments only** | Cannot try on pants, skirts, or shoes | Extend VTON pipeline for lower-body categories using DensePose + OpenPose full-body keypoints |
| 4 | **CORS allows all origins** | Security risk for production deployment | Restrict to known frontend domains + **OAuth/JWT authentication** |
| 5 | **No image format validation beyond Pillow** | Corrupted or non-image files may crash the pipeline | Add explicit **MIME type and format validation middleware** |
| 6 | **Sequential model loading adds latency** | ~2–5s overhead per load/offload cycle increases total pipeline time | Implement **model caching** with LRU eviction policy; pre-warm frequently used models |

### What Works Well

- End-to-end 3-stage pipeline logic validated via sandbox with cached asset sets
- Progressive stage unlocking UX pattern proven for mobile viewport
- Session recovery survives page refreshes
- VRAM orchestration architecture designed for single-GPU deployment (peak ~12–16 GB)
- Dual VTON engine (IDM-VTON + CatVTON) enables A/B quality comparison
- SAM-based layer isolation provides deterministic spatial control over multi-layer rendering
- No external API dependencies — full architectural control over inference pipeline

---

## Troubleshooting

| Issue | Solution |
|---|---|
| `RuntimeError: CUDA out of memory` | Reduce `VRAM_BUDGET_GB` in `.env`; switch to CatVTON (`VTON_MODEL=catvton`); enable INT8 quantization |
| `RuntimeError: No CUDA GPU detected` | Set `DEVICE=cpu` in `.env` (slow but functional); enable `SANDBOX_MODE=true` for cached assets |
| `ModelNotFoundError` | Run `python scripts/download_models.py` to download all model weights to `MODEL_DIR` |
| `ConnectionError` when starting Streamlit | Start FastAPI backend first: `uvicorn main:app --reload` |
| Images not displaying in frontend | Ensure `outputs/` directory exists and FastAPI static file mount is active |
| `ModuleNotFoundError` | Activate virtual environment and run `pip install -r requirements.txt` |
| Slow inference on CPU | Local inference requires GPU; use `SANDBOX_MODE=true` with cached assets for CPU-only environments |
| Face identity drift in Stage 1 | Increase IP-Adapter-FaceID `scale` parameter (default: 0.8 → try 0.9); verify SAM face mask quality |

---

## License

Proprietary — For evaluation purposes only.

---

## References

- **PLAN.md** — Full 13-section local ML deployment blueprint (architecture, model stack, VRAM orchestration, pipeline design)
- **PROGRESS.md** — Development log with decisions ledger, sprint tracking, and testing progress
- **HuggingFace Diffusers** — [https://huggingface.co/docs/diffusers](https://huggingface.co/docs/diffusers)
- **IDM-VTON** — [https://github.com/yisol/IDM-VTON](https://github.com/yisol/IDM-VTON)
- **CatVTON** — [https://github.com/Zheng-Chong/CatVTON](https://github.com/Zheng-Chong/CatVTON)
- **InstantID** — [https://github.com/InstantID/InstantID](https://github.com/InstantID/InstantID)
- **IP-Adapter** — [https://github.com/tencent-ailab/IP-Adapter](https://github.com/tencent-ailab/IP-Adapter)
- **Segment Anything** — [https://github.com/facebookresearch/segment-anything](https://github.com/facebookresearch/segment-anything)
