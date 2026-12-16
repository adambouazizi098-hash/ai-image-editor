# ComfyUI workflow templates

The server expects one ComfyUI **API-format** workflow for each model:

- `flux-dev.json`
- `sdxl.json`
- `kontext.json`
- `flux-fill.json`
- `sdxl-inpaint.json`

Export workflows from ComfyUI using **Save (API Format)**. Do not use the regular UI workflow export.

The workflow graph must use these exact placeholder strings in node input values:

- `{{PROMPT}}` — replaced with the prompt submitted on the website.
- `{{IMAGE}}` — replaced with the uploaded ComfyUI input-image filename (for edit/inpaint workflows).

The server submits the resulting graph to ComfyUI's `/prompt` endpoint, then checks `/history/{prompt_id}` and securely proxies generated images back through the website.

Each workflow must be built for its matching model and mode. Inpainting templates must include a valid mask path; the website currently uploads a source image, so the template should derive/use an appropriate mask or the UI must be extended to accept one. Do not add model filenames that are not actually installed in ComfyUI.

Until a matching JSON file exists, the model is intentionally reported as **not configured** and generation remains disabled for that model.
