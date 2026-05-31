# 2D Layered Virtual Try-On — Local ML Deployment Blueprint

**Prepared for**: Team Lead / Engineering Review
**Prepared by**: ML Engineering (Solo Contributor)
**Date**: May 2026
**Status**: Active Development — Local Model Stack Deployment
**Document Version**: 3.0 — Self-Hosted Open-Source VTON Architecture

---

## 1. Executive Summary & Core Objective

### 1.1 — Self-Hosted Open-Source VTON Stack

This project implements a **3-stage sequential virtual try-on pipeline** powered entirely by **self-hosted, open-source generative AI models** running on local GPU infrastructure. The pipeline enables users to layer garments (inner + outer) on a calibrated body avatar using a proprietary multi-model orchestration layer built on **PyTorch**, **HuggingFace Diffusers**, and **ControlNet** — with zero dependency on third-party API gateways.

**Core Innovation**: Multi-layer garment stacking with embedding-level facial identity preservation (via InstantID + IP-Adapter-FaceID) and sequential outer-layer rendering that prevents pixel bleeding across garment boundaries using SAM-generated automated layer isolation masks.

**Model Stack**:
- **IDM-VTON / CatVTON** — Local garment warping and UNet weight injection
- **InstantID + IP-Adapter-FaceID** — Embedding-level face preservation (replacing heuristic masking)
- **DensePose + OpenPose** — Real-time structural body mapping and layout parsing
- **SAM (Segment Anything Model)** — Automated garment/body masking layers

### 1.2 — Goals & Success Criteria

| # | Goal | Success Criteria |
|---|---|---|
| 1 | Avatar Calibration | User uploads a baseline photo, selects body profile (default/skinny/athletic/plus-size), and receives a calibrated avatar with face preserved via InstantID + IP-Adapter-FaceID embeddings |
| 2 | Inner Garment Try-On | A flat-lay garment is realistically rendered onto the calibrated avatar via local IDM-VTON or CatVTON inference |
| 3 | Multi-Layer Try-On | An outer jacket/coat is layered over the inner garment with SAM-generated layer isolation masks preventing pixel bleeding |
| 4 | Mobile UX Simulation | Streamlit frontend presents a locked 375px-centered mobile viewport with progressive stage unlocking and side-by-side visual comparison |
| 5 | Local Inference Resilience | All model inference runs locally with VRAM-aware sequential loading, OOM prevention, and automatic model offloading |

### 1.3 — Scope Boundaries

| In Scope (Current Sprint) | Out of Scope (Future Iterations) |
|---|---|
| Single-user demo session | User authentication / JWT accounts |
| In-memory session state (no DB) | Persistent user history / PostgreSQL |
| Frontal, full-body baseline photos only | Side-angle, seated, or partial-body photos |
| Local PyTorch/Diffusers inference on GPU | Cloud-hosted API gateway (Kie.ai decommissioned) |
| Upper-body garment categories only | Lower-body (pants, skirts, shoes) |
| Desktop browser mobile simulation (375px) | Native iOS/Android app development |
| Single-session state (resets on server restart) | Distributed session store (Redis) |
| InstantID + IP-Adapter-FaceID face preservation | Production-grade face mesh at scale |

---

## 2. Strategic Pivot: From Third-Party API to Self-Hosted Local ML

### 2.1 — Rationale: Why Local ML Is the Core Engineering Value

The original Phase 1 plan relied on the **Kie.ai credit-based API gateway** as a rapid prototyping bridge, with self-hosted models deferred to a future Phase 2. **Tech Lead has officially rejected this approach.** The reasoning:

1. **Third-party API credit tracking is an operational bottleneck** — monitoring billing dashboards, managing rate limits, and validating endpoint slugs diverts engineering time from core ML infrastructure work
2. **Building and deploying local AI model infrastructure is the core engineering deliverable** — the value proposition of this project is the proprietary multi-model orchestration layer, not the ability to call a managed API
3. **Architectural control is non-negotiable** — self-hosted pipelines allow full control over prompt parameters, mask generation, model swapping, quantization, and inference scheduling without being constrained by an external API contract
4. **Endpoint latency and reliability are unacceptable for production** — Kie.ai's 30–120 second network-dependent polling loop introduces unpredictable latency that cannot be optimized; local inference targets 5–15 seconds per stage with deterministic scheduling

**Decision**: The Kie.ai API integration is **fully decommissioned**. The `KIE_API_KEY` environment variable, Kie.ai HTTP client, and all credit-based API routing have been removed from the codebase. The FastAPI + Streamlit code from the original Phase 1 is retained as a **local integration testing sandbox** using cached, pre-generated asset sets.

### 2.2 — Migration Architecture: From API Gateway to Local GPU Stack

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                     LOCAL ML TARGET ARCHITECTURE                             │
│                                                                              │
│  ┌─────────────┐    ┌──────────────────────────────────────────────────┐   │
│  │  Streamlit/  │    │        FastAPI Backend (self-hosted)              │   │
│  │  React Native│◄──►│  - Diffusers pipeline orchestration               │   │
│  │  Frontend    │    │  - Local model inference via HuggingFace          │   │
│  └─────────────┘    │  - VRAM-aware sequential model loading            │   │
│                      │  - In-memory session state                        │   │
│                      └──────────────┬───────────────────────────────────┘   │
│                                     │                                        │
│                      ┌──────────────▼───────────────────────────┐           │
│                      │   Local GPU Compute Node                   │           │
│                      │   (NVIDIA RTX 4090 24GB / A10G / A100)     │           │
│                      │                                            │           │
│                      │  ┌─────────────┐  ┌─────────────┐        │           │
│                      │  │  IDM-VTON   │  │  CatVTON     │        │           │
│                      │  │ (Garment    │  │ (Alternative │        │           │
│                      │  │  Warping)   │  │  VTON/A-B)   │        │           │
│                      │  └─────────────┘  └─────────────┘        │           │
│                      │  ┌─────────────┐  ┌─────────────┐        │           │
│                      │  │  InstantID + │  │  DensePose + │        │           │
│                      │  │  IP-Adapter  │  │  OpenPose    │        │           │
│                      │  │  FaceID      │  │ (Body Contour │        │           │
│                      │  │ (Face Lock)  │  │  Scaling)    │        │           │
│                      │  └─────────────┘  └─────────────┘        │           │
│                      │  ┌─────────────┐                          │           │
│                      │  │  SAM         │                          │           │
│                      │  │ (Automated   │                          │           │
│                      │  │  Layer Iso-  │                          │           │
│                      │  │  lation)     │                          │           │
│                      │  └─────────────┘                          │           │
│                      └──────────────────────────────────────────┘           │
│                                                                              │
│  NO EXTERNAL API GATEWAY — ALL INFERENCE IS LOCAL & SELF-HOSTED              │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.3 — Comparative Summary: Old API Model vs. Local Stack

| Dimension | Old Approach (Kie.ai API) | Current Approach (Local Stack) |
|---|---|---|
| **Inference provider** | Kie.ai credit-based API gateway (decommissioned) | Proprietary local stack on GPU compute node |
| **VTON model** | Kie.ai hosted via `idm-vton-v1` / `catvton-flux` endpoints | Self-hosted IDM-VTON + CatVTON (direct Diffusers pipeline) |
| **Face preservation** | Heuristic 18% top-of-image mask | **InstantID** face embeddings + **IP-Adapter-FaceID** cross-attention conditioning + **SAM** pixel-precise facial segmentation |
| **Body contour scaling** | None (relies on VTON model output) | **DensePose** dense UV unwrapping + **OpenPose** skeletal keypoint estimation; fed user metrics (height/weight/fit_type) for structural garment warping |
| **Layer isolation** | `negative_prompt` heuristic (Fallback Strategy 8.1) | **SAM-generated** automated, layout-aware inner-garment preservation masks for true multi-layer rendering without pixel bleeding |
| **Per-inference cost** | ~$0.05–$0.22 per call (with retries) | **< $0.005** (fraction of a cent, GPU amortized) |
| **Latency (per stage)** | 30–120s (network + queue) | 5–15s (local inference) |
| **Rate limits** | 20 req/10s (Kie.ai enforced) | None (own infrastructure) |
| **Data residency** | Kie.ai servers (14-day retention) | Own infrastructure (full control) |
| **Customization** | Limited (constrained by API contract) | Full (custom Diffusers pipelines, prompt tuning, mask control, model swapping, quantization) |
| **Scalability** | Credit-limited | GPU-autoscaling |

---

## 3. Local Open-Source Model Stack & VRAM Orchestration

### 3.1 — Model Inventory & VRAM Requirements

Each model in the stack is selected for a specific pipeline role and loaded into VRAM using a **sequential loading strategy** to prevent OOM errors on a single GPU compute node.

| Model | VRAM (FP16) | VRAM (INT8) | Pipeline Role | Loading Strategy |
|---|---|---|---|---|
| **IDM-VTON** | ~8–12 GB | ~5–7 GB | Primary VTON inference — garment warping via Thin-Plate Spline (TPS) + UNet cross-attention weight injection | Load on-demand for Stage 2/3, offload after inference |
| **CatVTON** | ~6–8 GB | ~4–5 GB | Alternative VTON — lightweight latent concatenation conditioning for A/B quality comparison | Load on-demand, mutually exclusive with IDM-VTON |
| **InstantID** | ~2–3 GB | ~1.5–2 GB | Facial identity preservation — face embedding extraction via InsightFace + identity-conditioned token injection into diffusion UNet | Load for Stage 1, persist through calibration |
| **IP-Adapter-FaceID** | ~1–2 GB | ~0.8–1.2 GB | Auxiliary face conditioning — decoupled cross-attention face injection complementing InstantID's global identity embedding | Load alongside InstantID for Stage 1 |
| **DensePose** | ~1.5–2 GB | ~1 GB | Dense body surface correspondence — UV unwrapping for pose-aware garment alignment and structural warping | Load for pose estimation, offload before VTON |
| **OpenPose** | ~0.5–1 GB | ~0.3–0.5 GB | 2D skeletal keypoint estimation — 17+ body keypoints (shoulders, elbows, wrists, hips) for lightweight pose detection | Load alongside or instead of DensePose |
| **SAM (ViT-H)** | ~2–3 GB | ~1.5 GB | Automated pixel-accurate segmentation — face, torso, arm, and garment region masks without heuristic thresholds | Load for mask generation, offload before VTON |

**Peak VRAM Profile (Sequential Loading)**: ~12–16 GB at any given time, enabling deployment on a single NVIDIA RTX 4090 (24 GB) or A10G (24 GB).

### 3.2 — IDM-VTON: Primary Garment Warping Engine

**Architecture**: IDM-VTON (Improving Diffusion Models for Better Virtual Try-On) augments a Stable Diffusion UNet with additional cross-attention layers that condition on garment features.

**Inference Pipeline**:
```
┌──────────────┐     ┌──────────────┐     ┌──────────────────┐
│ Human Image  │────►│  Pose Net    │────►│  Pose Map        │
│ (calibrated) │     │ (DensePose/  │     │  (structural     │
│              │     │  OpenPose)   │     │   body layout)   │
└──────────────┘     └──────────────┘     └────────┬─────────┘
                                                    │
┌──────────────┐     ┌──────────────┐              │
│ Garment Image│────►│  Warping Net │──────────────┤
│ (flat-lay)   │     │  (TPS-based) │  warped      │
└──────────────┘     └──────────────┘  garment     │
                                                    ▼
                                     ┌──────────────────────┐
                                     │  Augmented UNet       │
                                     │  (SD 1.5 / SDXL)     │
                                     │  + garment cross-     │
                                     │    attention layers   │
                                     └──────────┬───────────┘
                                                │
                                                ▼
                                     ┌──────────────────────┐
                                     │  VAE Decoder          │
                                     │  → Output Image       │
                                     └──────────────────────┘
```

**Key Operations**:
1. **Pose Extraction**: DensePose or OpenPose extracts the body pose from the calibrated human image, producing a dense UV map or keypoint skeleton that encodes the subject's body position and proportions
2. **Garment Warping**: A Thin-Plate Spline (TPS) warping module deforms the flat-lay garment image to match the extracted body pose, producing a spatially-aligned garment overlay
3. **UNet Conditioning**: The warped garment is encoded and injected as additional cross-attention context into the Stable Diffusion UNet's denoising loop, guiding the generation to render the garment onto the body while preserving skin texture, body contours, and lighting consistency
4. **VAE Decoding**: The denoised latent representation is decoded back to pixel space, producing the final try-on image

**Configuration Parameters**:
- `num_inference_steps`: 30 (quality) / 20 (speed)
- `guidance_scale`: 7.5
- `warp_mode`: "tps" (Thin-Plate Spline)
- `resolution`: 768×1024 (portrait)

### 3.3 — CatVTON: Lightweight Alternative VTON

**Architecture**: CatVTON uses a simpler latent concatenation approach, conditioning the diffusion model on garment features through direct latent-space injection rather than explicit warping.

**Inference Pipeline**:
1. **VAE Encoding**: Both the human image and garment image are encoded into VAE latent space
2. **Latent Concatenation**: The garment latent is concatenated with the human latent along the channel dimension, creating a combined conditioning tensor
3. **Regional Conditioning**: A ControlNet-like mechanism applies garment conditioning only to the target body region (upper body), guided by a binary mask
4. **Denoising**: The conditioned latent is denoised through the standard diffusion sampling loop
5. **VAE Decoding**: The output is decoded to pixel space

**Use Case**: CatVTON serves as a **lighter, faster alternative** for A/B quality comparison against IDM-VTON. Its lower VRAM footprint (~6–8 GB FP16) makes it suitable for rapid iteration and benchmarking.

**Configuration Parameters**:
- `num_inference_steps`: 25
- `guidance_scale`: 7.0
- `condition_scale`: 1.0
- `mask_type`: "upper_body"

### 3.4 — InstantID + IP-Adapter-FaceID: Dual-Model Face Preservation

The heuristic 18% face mask from the original PoC is **completely replaced** by a dual-model face preservation strategy that operates at the embedding level, providing pixel-precise facial identity lock regardless of head pose, position, or photo composition.

#### InstantID: Identity Embedding Injection

**Architecture**: InstantID uses a pre-trained **InsightFace** model to extract high-dimensional face identity embeddings and injects them into the diffusion model's conditioning pipeline.

**Pipeline**:
1. **Face Detection**: InsightFace detects and aligns the face in the user's baseline photo, extracting facial landmarks (5-point or 68-point)
2. **Identity Embedding**: A 512-dimensional face identity embedding is extracted from the aligned face crop, encoding the user's unique facial structure
3. **Embedding Projection**: The identity embedding is projected into the diffusion model's text embedding space via a learned linear projection layer
4. **Identity Conditioning**: The projected embedding is concatenated with the text prompt embedding, ensuring the diffusion model generates output that preserves the user's facial identity throughout the denoising process

**Key Advantage**: Unlike mask-based approaches, InstantID preserves identity **regardless of where the face is positioned in the frame**. The embedding captures identity at a semantic level, not a spatial level.

#### IP-Adapter-FaceID: Cross-Attention Face Injection

**Architecture**: IP-Adapter-FaceID provides **auxiliary face conditioning** through decoupled cross-attention layers injected into the UNet.

**Pipeline**:
1. **Face Feature Extraction**: Extracts face-specific features using InsightFace's face analysis pipeline (detection + alignment + recognition)
2. **Cross-Attention Injection**: Injects face features as additional key-value pairs into the UNet's cross-attention layers via a decoupled adapter mechanism — this operates independently from the text cross-attention, preventing identity features from interfering with prompt conditioning
3. **Strength Control**: The `scale` parameter (default: 0.8) controls the influence of face conditioning relative to the text prompt, allowing fine-tuning of identity preservation strength vs. prompt adherence

**Key Advantage**: Provides **fine-grained facial feature preservation** (eye shape, nose structure, skin tone, jawline) that complements InstantID's global identity embedding.

#### Combined Strategy

```
┌─────────────────────────────────────────────────────────────────┐
│              DUAL-MODEL FACE PRESERVATION PIPELINE               │
│                                                                   │
│  User Photo ──► InsightFace ──► Face Embedding (512-d)           │
│                     │                    │                        │
│                     │              ┌─────▼──────┐                │
│                     │              │ InstantID   │                │
│                     │              │ Projection  │                │
│                     │              │ → text embed│                │
│                     │              │   space     │                │
│                     │              └─────┬──────┘                │
│                     │                    │                        │
│                     │              ┌─────▼──────────┐            │
│                     │              │ IP-Adapter-     │            │
│                     │              │ FaceID          │            │
│                     │              │ → cross-attention│           │
│                     │              │   injection     │            │
│                     │              └─────┬──────────┘            │
│                     │                    │                        │
│                     ▼                    ▼                        │
│              ┌──────────────────────────────────┐                │
│              │  Augmented UNet                   │                │
│              │  (identity-conditioned denoising)  │                │
│              └──────────────────────────────────┘                │
│                                                                   │
│  Result: Face identity preserved at embedding level               │
│  regardless of head pose, position, or photo composition          │
└─────────────────────────────────────────────────────────────────┘
```

### 3.5 — DensePose + OpenPose: Structural Body Mapping

#### DensePose: Dense Surface Correspondence

**Architecture**: DensePose maps every visible pixel of a human body in a 2D image to a corresponding point on a 3D body model surface (UV unwrapping).

**Pipeline Role**:
1. **UV Mapping**: Produces a dense surface correspondence map that tells the VTON pipeline exactly how the subject's body is oriented in 3D space
2. **Pose-Aware Warping**: Feeds into the garment warping module to ensure the flat-lay garment is deformed to match the subject's actual body pose (front-facing, slight turn, arm position)
3. **Proportion Scaling**: Combined with user metrics (height, weight, fit_type), DensePose enables the pipeline to structurally warp garment rendering based on actual body proportions rather than generic templates

**VRAM**: ~1.5–2 GB FP16 | **Inference**: ~1–2s per image

#### OpenPose: Skeletal Keypoint Estimation

**Architecture**: OpenPose detects 17+ body keypoints (COCO format: nose, eyes, ears, shoulders, elbows, wrists, hips, knees, ankles) in a 2D image.

**Pipeline Role**:
1. **Lightweight Pose Detection**: Provides a faster, lower-VRAM alternative to DensePose when dense UV mapping is unnecessary
2. **Keypoint-Based Alignment**: Shoulder and hip keypoints define the torso bounding region for garment placement; arm keypoints guide sleeve rendering
3. **Fallback Pose Estimation**: Used when DensePose fails on unusual poses or when VRAM pressure requires a lighter model

**VRAM**: ~0.5–1 GB FP16 | **Inference**: ~0.5–1s per image

#### Combined Strategy

DensePose and OpenPose are used **complementarily**:
- **DensePose** is preferred for high-quality garment warping when VRAM headroom allows
- **OpenPose** is used as a fast pre-pass for initial body region detection and as a fallback when DensePose's dense UV mapping is unnecessary or unavailable
- Both feed user metrics (height, weight, fit_type) to structurally warp garment rendering

### 3.6 — SAM (Segment Anything Model): Automated Layer Isolation

**Architecture**: SAM generates pixel-accurate binary masks for any object or region in an image, prompted by points, bounding boxes, or automatic segmentation mode.

**Pipeline Role — Replaces All Heuristic Thresholds**:

| Stage | Old Approach (Heuristic) | New Approach (SAM) |
|---|---|---|
| **Stage 1 (Calibration)** | Top 18% of image = face preserve zone (black mask) | SAM segments face + head region with pixel-accurate boundaries, handling any photo composition (cropped, angled, seated) |
| **Stage 2 (Inner VTON)** | No masking — rely on VTON model defaults | SAM generates torso/upper-body mask to isolate the exact garment application region, preventing garment bleed onto face or lower body |
| **Stage 3 (Outer VTON)** | `negative_prompt` heuristic to discourage inner shirt erasure | SAM generates an inner-garment visibility mask that explicitly tells the model which regions of the inner layer must remain visible, enabling true multi-layer rendering without pixel bleeding |
| **Garment Preprocessing** | Manual flat-lay image preparation | SAM auto-detects and segments the garment from uploaded flat-lay images, removing background noise and isolating the garment region automatically |

**VRAM**: ~2–3 GB FP16 (ViT-H) / ~1 GB (ViT-B) | **Inference**: ~1–2s per image

### 3.7 — VRAM Orchestration & Sequential Loading Strategy

To prevent OOM errors when running multiple models on a single GPU, the pipeline uses a **sequential loading scheduler** that loads each model into VRAM on-demand, runs inference, and offloads to CPU RAM before loading the next model.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                  SEQUENTIAL MODEL LOADING SCHEDULER                       │
│                                                                           │
│  Stage 1: Avatar Calibration                                              │
│  ┌─────────────────────────────────────────────────────────────────────┐ │
│  │ 1. Load OpenPose/DensePose → estimate pose → offload               │ │
│  │ 2. Load SAM → generate face/head mask → offload                     │ │
│  │ 3. Load InstantID + IP-Adapter-FaceID → extract face embeddings     │ │
│  │    → inject into inpainting pipeline → run inpainting → offload     │ │
│  └─────────────────────────────────────────────────────────────────────┘ │
│                                                                           │
│  Stage 2: Inner Garment Try-On                                            │
│  ┌─────────────────────────────────────────────────────────────────────┐ │
│  │ 1. Load SAM → generate torso mask + garment mask → offload          │ │
│  │ 2. Load OpenPose/DensePose → estimate pose → offload               │ │
│  │ 3. Load IDM-VTON (or CatVTON) → run garment warping + VTON         │ │
│  │    inference → offload                                               │ │
│  └─────────────────────────────────────────────────────────────────────┘ │
│                                                                           │
│  Stage 3: Outer Garment Multi-Layering                                    │
│  ┌─────────────────────────────────────────────────────────────────────┐ │
│  │ 1. Load SAM → generate inner-garment visibility mask → offload      │ │
│  │ 2. Load OpenPose/DensePose → estimate pose → offload               │ │
│  │ 3. Load IDM-VTON (or CatVTON) → run outer VTON with SAM mask       │ │
│  │    conditioning → offload                                            │ │
│  └─────────────────────────────────────────────────────────────────────┘ │
│                                                                           │
│  Peak VRAM at any point: ~12–16 GB (single model + support models)       │
│  Total pipeline time: ~15–40s per stage (model loading + inference)      │
└─────────────────────────────────────────────────────────────────────────┘
```

**Model Offloading Mechanism**:
```python
import torch
from diffusers import DiffusionPipeline

class VRAMOrchestrator:
    def __init__(self, device: str = "cuda"):
        self.device = device
        self.cpu = "cpu"
        self.loaded_models = {}

    async def load_model(self, model_name: str, pipeline: DiffusionPipeline):
        pipeline.to(self.device)
        torch.cuda.empty_cache()
        self.loaded_models[model_name] = pipeline

    async def offload_model(self, model_name: str):
        if model_name in self.loaded_models:
            self.loaded_models[model_name].to(self.cpu)
            del self.loaded_models[model_name]
            torch.cuda.empty_cache()

    async def run_stage(self, stage_fn, required_models: list):
        for name, pipeline in required_models:
            await self.load_model(name, pipeline)
        result = await stage_fn(self.loaded_models)
        for name, _ in required_models:
            await self.offload_model(name)
        return result
```

**VRAM Budget by GPU Target**:

| GPU | VRAM | Feasibility | Notes |
|---|---|---|---|
| RTX 4090 | 24 GB | Optimal | All models load comfortably; headroom for FP16 + batch inference |
| RTX 3090 | 24 GB | Optimal | Same VRAM as 4090, slightly slower inference |
| A10G | 24 GB | Optimal | Cloud serverless option (RunPod/AWS) |
| RTX 4080 | 16 GB | Feasible | Sequential loading required; INT8 quantization recommended for IDM-VTON |
| RTX 3060 | 12 GB | Tight | INT8 quantization mandatory; CatVTON preferred over IDM-VTON |
| A100 | 80 GB | Overkill | Can load all models simultaneously; best for batch processing |

---

## 4. Local Development Sandbox Environment

### 4.1 — Purpose: FastAPI + Streamlit as Integration Testing Harness

The FastAPI backend (`main.py`) and Streamlit frontend (`app.py`) from the original PoC are retained as an **internal local integration testing sandbox**. This sandbox serves three purposes:

1. **Visual Pipeline Validation**: The 375px mobile viewport provides a consistent visual harness for evaluating output quality from the local model stack during development iterations
2. **Session State Management**: The in-memory session store (`dict[str, UserSession]`) tracks stage progress across sequential pipeline operations, enabling structured testing of the 3-stage flow
3. **Demo Day Presentation**: The Streamlit UI serves as the demo interface for stakeholder reviews, using either live local inference or cached pre-generated asset sets as a fallback

### 4.2 — Cached Static Asset Sets for Zero-Latency Reviews

To eliminate model inference waiting times during stakeholder reviews and demo rehearsals, **pre-generated asset sets** are cached in the `outputs/` directory:

| Asset Set | Fit Type | Inner Garment | Outer Garment | Directory |
|---|---|---|---|---|
| Set A | `default` | T-shirt | Jacket | `outputs/demo_set_a/` |
| Set B | `athletic` | Blouse | Cardigan | `outputs/demo_set_b/` |
| Set C | `skinny` | Shirt | Coat | `outputs/demo_set_c/` |

Each set contains 4 pre-generated images:
- `{set}_baseline.png` — Original baseline photo
- `{set}_calibrated.png` — Stage 1 output (body-calibrated avatar)
- `{set}_inner.png` — Stage 2 output (inner garment applied)
- `{set}_final.png` — Stage 3 output (outer garment layered)

**Sandbox Behavior**: When the local model stack is not yet fully operational (e.g., during VRAM optimization or model weight downloads), the FastAPI backend serves cached assets transparently. The frontend is unaware of whether results are live-generated or cached.

### 4.3 — Sandbox Configuration

```env
BACKEND_URL=http://localhost:8000
SANDBOX_MODE=true
CACHE_FALLBACK=true
MODEL_DIR=./models
DEVICE=cuda
VRAM_BUDGET_GB=16
```

| Variable | Purpose |
|---|---|
| `SANDBOX_MODE` | When `true`, backend serves cached assets if local inference fails or is unavailable |
| `CACHE_FALLBACK` | When `true`, pre-generated asset sets are used as demo safety net |
| `MODEL_DIR` | Local directory for downloaded model weights (HuggingFace cache) |
| `DEVICE` | PyTorch device target (`cuda`, `cpu`, or `mps` for Apple Silicon) |
| `VRAM_BUDGET_GB` | Maximum VRAM allocation ceiling for the sequential loading scheduler |

---

## 5. 3-Stage Pipeline Architecture (Local Inference)

### 5.1 — Sequential Flow Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│              3-STAGE LOCAL INFERENCE PIPELINE                                │
│                                                                              │
│  ┌───────────┐        ┌───────────┐        ┌───────────┐                  │
│  │  STAGE 1  │──────► │  STAGE 2  │──────► │  STAGE 3  │                  │
│  │  Avatar   │        │  Inner    │        │  Outer    │                  │
│  │ Calibrate │        │  Garment  │        │  Garment  │                  │
│  └───────────┘        └───────────┘        └───────────┘                  │
│       │                     │                     │                        │
│  Inpainting w/          IDM-VTON /           IDM-VTON /                    │
│  InstantID +           CatVTON w/           CatVTON w/                      │
│  IP-Adapter-FaceID    SAM torso mask      SAM layer isolation               │
│  + SAM face mask      + pose alignment    mask + pose align                 │
│  + body profile                                                                    │
│                                                                              │
│  All inference runs locally via PyTorch + HuggingFace Diffusers              │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 — Stage 1: Avatar Calibration via Local Inpainting

**Problem**: The user's baseline photo may have a body shape that doesn't match their desired profile (skinny/athletic/plus-size). Direct VTON on an uncalibrated avatar can produce anatomically distorted results.

**Solution**: Use a local Stable Diffusion Inpainting pipeline augmented with InstantID + IP-Adapter-FaceID for identity-preserving body reshaping.

**Local Inference Pipeline**:
1. **Pose Estimation**: Load OpenPose/DensePose → extract body pose from baseline photo → offload
2. **Face Segmentation**: Load SAM → generate pixel-accurate face/head mask → offload
3. **Face Embedding Extraction**: Load InstantID + IP-Adapter-FaceID → extract 512-d face identity embedding via InsightFace → inject into inpainting UNet
4. **Body Inpainting**: Run Stable Diffusion Inpainting with:
   - **Mask**: SAM-generated face/head mask (preserve zone) — replaces the old 18% heuristic
   - **Prompt**: Body profile prompt with user metrics (height, weight, fit_type)
   - **Identity Conditioning**: InstantID embedding + IP-Adapter-FaceID cross-attention injection
   - **Negative Prompt**: "deformed face, distorted facial features, blurry face, extra limbs, mutated hands"
5. **Offload**: Unload all Stage 1 models from VRAM

**Special Case**: When `fit_type == "default"`, Stage 1 is skipped entirely — the baseline image is passed through as the calibrated avatar, saving inference time and VRAM cycles.

### 5.3 — Stage 2: Inner Garment Try-On via Local VTON

**Problem**: Render a flat-lay garment image realistically onto the calibrated avatar's upper body.

**Solution**: Use local IDM-VTON or CatVTON with SAM-generated torso masking and pose-aligned garment warping.

**Local Inference Pipeline**:
1. **Garment Segmentation**: Load SAM → segment garment from flat-lay image (background removal) + generate torso mask on calibrated avatar → offload
2. **Pose Estimation**: Load OpenPose/DensePose → extract body pose → offload
3. **VTON Inference**: Load IDM-VTON (or CatVTON):
   - **IDM-VTON path**: TPS-warp garment to match pose → inject warped garment into UNet cross-attention → denoise → VAE decode
   - **CatVTON path**: VAE-encode garment + human → latent concatenation → regional conditioning with SAM torso mask → denoise → VAE decode
4. **Offload**: Unload VTON model from VRAM

### 5.4 — Stage 3: Outer Garment Multi-Layering via Local VTON + SAM Isolation

**Problem**: Layer an outer garment (jacket, coat) over the inner garment result without the model completely overwriting the inner shirt. VTON models tend to replace the entire torso region, erasing visible inner layer details.

**Solution**: Use SAM to generate an **inner-garment visibility mask** that explicitly tells the VTON model which regions of the inner layer must remain visible during outer garment rendering.

**Local Inference Pipeline**:
1. **Layer Isolation**: Load SAM → generate inner-garment visibility mask (identifies the center-torso region where the inner shirt should remain visible through the outer garment's open front) → offload
2. **Pose Estimation**: Load OpenPose/DensePose → extract body pose → offload
3. **VTON Inference with Mask Conditioning**: Load IDM-VTON (or CatVTON):
   - Apply SAM-generated visibility mask as a regional conditioning input
   - The mask tells the model: "preserve pixels in this region (inner shirt), apply garment in all other torso regions"
   - This replaces the old `negative_prompt` heuristic with a pixel-precise, layout-aware isolation mask
4. **Offload**: Unload VTON model from VRAM

**Key Improvement Over Old Approach**: The SAM-generated visibility mask provides **deterministic spatial control** over multi-layer rendering. The old `negative_prompt` approach ("completely covered torso, inner shirt hidden...") was a probabilistic hint that the model could ignore. The SAM mask is a hard constraint that the model must respect.

---

## 6. Technical Stack Specifications

| Layer | Technology | Version | Purpose |
|---|---|---|---|
| Backend Framework | FastAPI | 0.115.x | Async REST API, Pydantic models, CORS, StaticFiles |
| Configuration | pydantic-settings | 2.x+ | Type-safe env var loading via `BaseSettings` |
| ML Framework | PyTorch | 2.x+ | GPU-accelerated tensor computation for all model inference |
| Diffusion Library | HuggingFace Diffusers | 0.30.x+ | Pipeline abstractions for SD, ControlNet, IP-Adapter |
| Face Analysis | InsightFace | 0.7.x+ | Face detection, alignment, and identity embedding extraction |
| Pose Estimation | Detectron2 (DensePose) | 0.6+ | Dense body surface correspondence mapping |
| Pose Estimation | OpenPose (pyopenpose) | 2.7+ | 2D skeletal keypoint estimation |
| Segmentation | SAM (segment-anything) | 1.x | Pixel-accurate automated mask generation |
| VTON Models | IDM-VTON / CatVTON | latest | Local garment transfer inference |
| Face Preservation | InstantID + IP-Adapter-FaceID | latest | Embedding-level facial identity lock |
| Image Processing | Pillow | 11.x | Resize, RGB conversion, mask generation |
| Frontend | Streamlit | 1.40.x | Mobile-simulating UI (375px locked column) |
| Sync HTTP (Streamlit) | requests | 2.32.x | Synchronous calls from Streamlit to FastAPI |
| Environment | python-dotenv | 1.x | `.env` loading for local development |
| ASGI Server | uvicorn | 0.32.x | FastAPI production server |
| Multipart | python-multipart | 0.0.12 | File upload handling in FastAPI |
| Model Hub | HuggingFace Hub | 0.25.x+ | Model weight download and caching |

---

## 7. FastAPI Microservice API Specs

### 7.1 — Endpoint Routes

| # | Method | Route | Purpose |
|---|---|---|---|
| 1 | `POST` | `/api/calibrate-avatar` | Stage 1: Avatar Calibration (local inpainting) |
| 2 | `POST` | `/api/tryon-inner` | Stage 2: Inner Garment Try-On (local VTON) |
| 3 | `POST` | `/api/tryon-outer` | Stage 3: Outer Garment Multi-Layering (local VTON + SAM) |
| 4 | `GET` | `/api/session/{session_id}` | Session State Recovery |
| 5 | `DELETE` | `/api/session/{session_id}` | Clear Session |
| 6 | `GET` | `/health` | Health Check (includes GPU/VRAM status) |

### 7.2 — Payload Schemas

#### `POST /api/calibrate-avatar` (multipart/form-data)

| Field | Type | Required | Description |
|---|---|---|---|
| `session_id` | `str` | Yes | UUID session identifier |
| `baseline_image` | `UploadFile` | Yes | User's full-body baseline photo (PNG/JPG) |
| `height` | `int` | Yes | Height in cm (100–250) |
| `weight` | `int` | Yes | Weight in kg (30–200) |
| `fit_type` | `FitType` | Yes | One of: `default`, `skinny`, `athletic`, `plus-size` |

**Response** (`200 OK`):
```json
{
  "session_id": "uuid-string",
  "calibrated_image_url": "/outputs/{session_id}_calibrated.png",
  "inference_time_ms": 12450,
  "model_used": "sd-xl-inpainting + instantid + ip-adapter-faceid"
}
```

#### `POST /api/tryon-inner` (multipart/form-data)

| Field | Type | Required | Description |
|---|---|---|---|
| `session_id` | `str` | Yes | UUID session identifier |
| `inner_garment` | `UploadFile` | Yes | Flat-lay inner garment image (PNG/JPG) |

**Precondition**: `session.calibrated_image` must not be `None`

**Response** (`200 OK`):
```json
{
  "session_id": "uuid-string",
  "image_url": "/outputs/{session_id}_inner.png",
  "inference_time_ms": 9800,
  "model_used": "idm-vton-v1"
}
```

#### `POST /api/tryon-outer` (multipart/form-data)

| Field | Type | Required | Description |
|---|---|---|---|
| `session_id` | `str` | Yes | UUID session identifier |
| `outer_garment` | `UploadFile` | Yes | Flat-lay outer garment image (PNG/JPG) |

**Precondition**: `session.inner_layer_image` must not be `None`

**Response** (`200 OK`):
```json
{
  "session_id": "uuid-string",
  "image_url": "/outputs/{session_id}_final.png",
  "inference_time_ms": 11200,
  "model_used": "idm-vton-v1 + sam-vit-h"
}
```

#### `GET /health`

**Response** (`200 OK`):
```json
{
  "status": "ok",
  "service": "virtual-tryon-local",
  "gpu": {
    "device": "NVIDIA RTX 4090",
    "vram_total_gb": 24,
    "vram_used_gb": 3.2,
    "vram_free_gb": 20.8
  },
  "models_loaded": []
}
```

### 7.3 — Error Response Schema

```json
{
  "error": "Descriptive error message",
  "stage": "calibrate-avatar | tryon-inner | tryon-outer",
  "detail": "Optional traceback or VRAM status"
}
```

### 7.4 — HTTP Status Codes

| Code | Meaning | When |
|---|---|---|
| `200` | Success | All stages completed normally |
| `404` | Not Found | Session ID does not exist |
| `422` | Unprocessable Entity | Stage gate violation (e.g., Stage 2 before Stage 1) |
| `507` | Insufficient VRAM | GPU OOM during model loading or inference |
| `503` | Model Unavailable | Model weights not downloaded or corrupted |
| `504` | Inference Timeout | Model inference exceeded maximum allowed time |
| `500` | Internal Server Error | Unexpected exception |

---

## 8. Mobile Simulated Frontend Wireframe & UI States

### 8.1 — Viewport Configuration

The Streamlit frontend injects custom CSS to enforce a `375px` centered column, simulating a mobile device viewport:

```css
.block-container {
    max-width: 400px !important;
    padding-top: 1rem;
    padding-bottom: 1rem;
    margin: 0 auto;
}
```

Combined with:
- Hidden Streamlit header, footer, and main menu chrome
- Card-styled containers for each stage (`border-radius: 16px`, `background: #f8f9fa`)
- Step indicator with 3 circular progress nodes

### 8.2 — Progressive Unlocking Behavior

| Stage | Enabled When | UI Behavior |
|---|---|---|
| 1 (Avatar Calibration) | Always | File uploader and form fields active |
| 2 (Inner Garment) | `session.stage >= 1` | Container opacity transitions from 0.5 to 1.0 |
| 3 (Outer Garment) | `session.stage >= 2` | Container opacity transitions from 0.5 to 1.0 |

### 8.3 — Side-by-Side Comparative Viewport

After Stage 2: Calibrated Avatar | Inner Layer (2-column)
After Stage 3: Calibrated | Inner | Final (3-column)

### 8.4 — Wireframe Layout (ASCII)

```
┌───────────────────────────────┐
│       Virtual Try-On           │
│  Try on outfits layer by layer │
│                                │
│    (1)───────(2)───────(3)    │
│  Calibrate   Inner    Outer   │
│                                │
│ ┌───────────────────────────┐ │
│ │ Stage 1: Calibrate        │ │
│ │ [Upload Photo Button]     │ │
│ │ Height: [170] Weight:[70] │ │
│ │ Fit: [athletic ▼]        │ │
│ │ [   Calibrate Avatar   ]  │ │
│ │ ┌─────────────────────┐   │ │
│ │ │   Calibrated Result  │   │ │
│ │ └─────────────────────┘   │ │
│ └───────────────────────────┘ │
│                                │
│ ┌───────────────────────────┐ │
│ │ Stage 2: Base Layer       │ │
│ │    (disabled until S1 ✓)  │ │
│ │ [Upload Garment Button]   │ │
│ │ [   Apply Base Layer   ]  │ │
│ │ ┌──────────┬──────────┐   │ │
│ │ │ Calibrated│  Inner   │   │ │
│ │ └──────────┴──────────┘   │ │
│ └───────────────────────────┘ │
│                                │
│ ┌───────────────────────────┐ │
│ │ Stage 3: Outer Layer      │ │
│ │    (disabled until S2 ✓)  │ │
│ │ [Upload Outer Button]     │ │
│ │ [  Layer Jacket Over  ]   │ │
│ │ ┌────┬────┬────┐          │ │
│ │ │Cal │Inn │Fin │          │ │
│ │ └────┴────┴────┘          │ │
│ └───────────────────────────┘ │
│                                │
│      [Start Over]             │
│                                │
│ Local ML Inference • PoC Demo │
└───────────────────────────────┘
```

---

## 9. Risk Assessment & Mitigation Strategies

### 9.1 — Risk #1: VRAM OOM During Multi-Model Loading

**Problem**: Loading IDM-VTON (~12 GB), InstantID (~3 GB), and DensePose (~2 GB) simultaneously exceeds the VRAM budget of a single 24 GB GPU, causing CUDA OOM errors.

**Probability**: High (during initial development)
**Impact**: High (pipeline crash)

**Mitigation — Sequential Loading Scheduler**:
- Models are loaded one at a time using the `VRAMOrchestrator` class (Section 3.7)
- Each model is loaded into VRAM → inference is run → model is offloaded to CPU RAM → `torch.cuda.empty_cache()` is called before loading the next model
- Peak VRAM at any point: ~12–16 GB (single large model + lightweight support models)
- The scheduler enforces a configurable `VRAM_BUDGET_GB` ceiling and refuses to load a model if the estimated footprint would exceed the budget
- **Fallback**: If OOM still occurs, the scheduler automatically falls back to INT8 quantization for the largest model

### 9.2 — Risk #2: Multi-Layer Blending/Bleeding

**Problem**: During Stage 3, the VTON model may completely overwrite the inner garment, producing a result where only the outer jacket is visible.

**Probability**: Medium
**Impact**: High (core product differentiator)

**Mitigation — SAM-Generated Layer Isolation Masks**:
- SAM generates a pixel-accurate **inner-garment visibility mask** before Stage 3 VTON inference
- The mask identifies the center-torso region where the inner shirt should remain visible through the outer garment's open front
- This mask is injected as a regional conditioning input into the VTON pipeline, providing deterministic spatial control over multi-layer rendering
- **Fallback**: If SAM segmentation quality is poor, the pipeline falls back to a rectangular bounding-box mask centered on the torso midline

### 9.3 — Risk #3: Image Data Normalization Failures

**Problem**: Users may upload images with varying dimensions, color modes (RGBA, CMYK, grayscale), or excessive file sizes.

**Probability**: High
**Impact**: Medium

**Mitigation — Programmatic Image Normalization**:
- Max 1024px constraint on longest edge, maintaining aspect ratio via Pillow's `Image.LANCZOS`
- Alpha channel stripping (RGBA/P → RGB conversion)
- Automatic re-encoding as PNG for lossless intermediate storage

### 9.4 — Risk #4: Model Weight Download Failures

**Problem**: Initial model weight downloads from HuggingFace Hub may fail due to network issues, rate limits, or repository access restrictions.

**Probability**: Medium
**Impact**: High (pipeline cannot start)

**Mitigation**:
- All model weights are pre-downloaded to `MODEL_DIR` during sandbox setup (not at inference time)
- HuggingFace Hub's built-in caching (`huggingface_hub` library) ensures partial downloads can be resumed
- The `/health` endpoint reports model availability status
- **Sandbox fallback**: If models are unavailable, the backend serves cached pre-generated asset sets (Section 4.2)

### 9.5 — Risk #5: Face Identity Drift During Body Calibration

**Problem**: The inpainting model may alter facial features during body reshaping despite InstantID + IP-Adapter-FaceID conditioning.

**Probability**: Low–Medium
**Impact**: High (core product promise)

**Mitigation**:
- SAM generates a pixel-accurate face/head mask that explicitly prevents the inpainting model from modifying facial pixels
- InstantID's identity embedding provides semantic-level identity conditioning
- IP-Adapter-FaceID's cross-attention injection provides fine-grained feature preservation
- The `scale` parameter on IP-Adapter-FaceID (default: 0.8) can be tuned to increase face preservation strength
- **Validation**: Face similarity is measured post-calibration using InsightFace's cosine similarity score; results below 0.7 threshold trigger a warning

---

## 10. Security & Model Lifecycle Management

### 10.1 — Model Weight Protection

| Concern | Mitigation |
|---|---|
| **Model weight integrity** | Weights downloaded from official HuggingFace repositories with verified checksums. No third-party mirrors. |
| **`.env` file in Git** | The `.env` file is explicitly listed in `.gitignore`. No API keys required (local inference). |
| **GPU access control** | Local GPU compute node access restricted to engineering team. No remote API exposure. |
| **CORS** | `allow_origins=["*"]` configured for local PoC only. Production must restrict to known frontend domains. |
| **Data retention** | All generated images stored locally in `outputs/`. No third-party data retention. Full control over data lifecycle. |

### 10.2 — Required `.gitignore` Rules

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
models/
*.bin
*.safetensors
*.pt
*.pth
```

### 10.3 — Model Version Management

1. Model weights are versioned via HuggingFace Hub commit hashes pinned in `config.py`
2. Model updates require explicit re-download and validation against expected checksums
3. A/B testing between IDM-VTON and CatVTON is controlled via the `VTON_MODEL` environment variable

---

## 11. Execution Order & Time-Tracking Breakdown

| Step | Task | Description | Est. Hours | Running Total |
|---|---|---|---|---|
| 1 | Sandbox Setup | FastAPI + Streamlit sandbox with cached asset sets, `.env` configuration | 1.0h | 1.0h |
| 2 | Model Weight Download | Pre-download all 7 model weights to `MODEL_DIR`, verify checksums | 2.0h | 3.0h |
| 3 | VRAM Orchestrator | Implement `VRAMOrchestrator` class with sequential loading/offloading | 2.0h | 5.0h |
| 4 | Pose Estimation Module | Integrate DensePose + OpenPose, implement pose extraction pipeline | 1.5h | 6.5h |
| 5 | SAM Integration | Integrate SAM, implement automated mask generation for face/torso/garment | 2.0h | 8.5h |
| 6 | Face Preservation Module | Integrate InstantID + IP-Adapter-FaceID, implement embedding extraction + injection | 2.5h | 11.0h |
| 7 | VTON Pipeline (IDM-VTON) | Integrate IDM-VTON, implement garment warping + UNet conditioning | 3.0h | 14.0h |
| 8 | VTON Pipeline (CatVTON) | Integrate CatVTON as alternative, implement A/B switching | 1.5h | 15.5h |
| 9 | Stage 1 Assembly | Assemble calibration pipeline (pose + SAM + face + inpainting) | 2.0h | 17.5h |
| 10 | Stage 2 Assembly | Assemble inner VTON pipeline (SAM + pose + VTON) | 1.5h | 19.0h |
| 11 | Stage 3 Assembly | Assemble outer VTON pipeline (SAM isolation + pose + VTON) | 2.0h | 21.0h |
| 12 | FastAPI Integration | Wire local inference pipelines into FastAPI endpoints | 2.0h | 23.0h |
| 13 | VRAM Optimization | Profile VRAM usage, tune sequential loading, implement INT8 fallback | 2.0h | 25.0h |
| 14 | End-to-End Testing | Full 3-stage pipeline test with live inference | 2.0h | 27.0h |
| 15 | Demo Prep | Pre-generate cached asset sets, browser testing, rehearsal | 1.0h | 28.0h |
| **Total** | | | **~28 hours** | |

---

## 12. Demo Day Resilience Checklist

### 12.1 — Pre-Demo Asset Caching (Critical)

- [ ] Pre-generate 2–3 complete demo image asset sets (Set A: default, Set B: athletic, Set C: skinny)
- [ ] Store in `outputs/demo_set_{a,b,c}/` directories
- [ ] Cached sets serve as emergency safety net if live inference fails during demo
- [ ] Backend serves cached results transparently when `SANDBOX_MODE=true`

### 12.2 — Infrastructure Readiness

- [ ] FastAPI server starts cleanly: `uvicorn main:app --reload --host 0.0.0.0 --port 8000`
- [ ] Streamlit app starts cleanly: `streamlit run app.py`
- [ ] GPU is detected and VRAM budget is within limits (`/health` endpoint confirms)
- [ ] All model weights are downloaded in `MODEL_DIR` and verified
- [ ] `outputs/` directory exists and is writable
- [ ] Python virtual environment activated with all dependencies installed
- [ ] No port conflicts on 8000 or 8501

### 12.3 — Browser & UX Testing

- [ ] Test on Chrome, Safari, and Edge
- [ ] Verify 375px viewport renders correctly
- [ ] Confirm spinner states display during local inference (5–15s per stage)
- [ ] Verify progressive unlock behavior
- [ ] Verify "Start Over" button clears all state
- [ ] Verify side-by-side and three-column comparisons render without distortion

### 12.4 — GPU & Model Readiness

- [ ] GPU driver is up to date (NVIDIA driver 535+ recommended)
- [ ] CUDA toolkit version matches PyTorch build (CUDA 12.1+ for PyTorch 2.x)
- [ ] VRAM usage is within budget (check `/health` endpoint)
- [ ] Test a full end-to-end pipeline run (Stage 1 → 2 → 3) with live inference before demo
- [ ] Verify cached asset fallback works when `SANDBOX_MODE=true`

### 12.5 — Failure Scenarios & Escalation

| Failure | Response |
|---|---|
| CUDA OOM during inference | VRAM orchestrator auto-offloads and retries with INT8 quantization |
| Model weight corruption | Re-download from HuggingFace Hub; serve cached assets in meantime |
| GPU not detected | Fall back to `SANDBOX_MODE=true`, serve cached assets |
| FastAPI server crash | Restart `uvicorn`, recover session via `/api/session/{id}` |
| Streamlit UI freeze | Hard refresh (F5). Session state persists in FastAPI backend |
| Inference quality poor | Adjust prompt templates in `config.py`, tune IP-Adapter-FaceID `scale` parameter |

---

## 13. Strict Go/No-Go Acceptance Criteria

### GO Criteria (All Must Be Met)

- [ ] **End-to-End Pipeline**: All 3 stages (Calibration → Inner → Outer) complete successfully with live local inference on GPU
- [ ] **Face Preservation**: InstantID + IP-Adapter-FaceID preserves facial identity with InsightFace cosine similarity > 0.7 in at least 8 out of 10 test photos
- [ ] **Multi-Layer Visibility**: Stage 3 outer garment result shows inner garment visibility through SAM-generated isolation masks in at least 7 out of 10 test cases
- [ ] **VRAM Stability**: No OOM errors during a full 3-stage pipeline run on a 24 GB GPU
- [ ] **Inference Latency**: Each stage completes within 15 seconds on target GPU (RTX 4090 or A10G)
- [ ] **Mobile Viewport**: Frontend renders correctly at 375px width on Chrome and Safari
- [ ] **Session Recovery**: Page refresh does not lose completed stage progress
- [ ] **Cached Fallback**: Sandbox mode serves pre-generated assets when live inference is unavailable
- [ ] **Security**: No model weights or `.env` files exposed in Git
- [ ] **Stakeholder Approval**: Team lead signs off on output quality and authorizes production scaling

### NO-GO Criteria (Any One Triggers Pause)

- [ ] VRAM OOM errors persist after INT8 quantization and sequential loading optimization
- [ ] Face identity preservation quality is below acceptable threshold (InsightFace similarity < 0.5 consistently)
- [ ] VTON output quality is below acceptable visual threshold (garment doesn't align with body, obvious artifacts)
- [ ] Inference latency exceeds 60 seconds per stage on target GPU, making live demo impractical
- [ ] SAM segmentation quality is insufficient for reliable layer isolation masks
- [ ] Stakeholder decides against further investment in VTON product direction

---

**Document Status**: `ACTIVE DEVELOPMENT — LOCAL ML STACK DEPLOYMENT`
**Next Action**: Execute Sprint 2 — Model weight download, VRAM orchestrator implementation, and multi-model pipeline assembly.
