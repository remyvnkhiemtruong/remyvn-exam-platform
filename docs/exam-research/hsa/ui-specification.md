# HSA interface

The current internal practice interface uses the shared HSA/QDA room and results renderer. See [UI architecture](../../EXAM_UI_ARCHITECTURE.md).

## Earlier implementation notes

Own markup/styles live under `exam-clients/hsa/versions/2025`. Gray header, timer at upper right, header question navigator, right blue answer column and a white scrolling question area retain the documented reference hierarchy. Introduction and branch selection contain ordinary headings and instructions; no logo, emblem or letter-block artwork.

HSA input controls, confirmation content and result table are owned by the HSA client. The shared `sectioned` folder supplies no room layout or stylesheet. Alternative right-column navigation has larger touch targets; radio labels are enlarged; dialogs use keyboard focus containment/restoration. These accessibility differences are deliberate and require a fresh visual review.

Official geometry and SSIM are not newly measured. Refer to [comparison](../../EXAM_UI_COMPARISON.md) and [HSA source notes](sources.md).
