import express from "express";
import multer from "multer";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOWS_DIR = path.join(ROOT, "workflows");
const upload = multer({
  dest: "/tmp/ai-image-editor-uploads",
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ["image/png", "image/jpeg", "image/webp"].includes(file.mimetype))
});

const MODELS = {
  "flux-dev": { label: "FLUX.1-dev", mode: "generate", workflow: "flux-dev.json", needsImage: false },
  "sdxl": { label: "SDXL 1.0", mode: "generate", workflow: "sdxl.json", needsImage: false },
  "kontext": { label: "FLUX.1 Kontext [dev]", mode: "edit", workflow: "kontext.json", needsImage: true },
  "flux-fill": { label: "FLUX.1 Fill [dev]", mode: "inpaint", workflow: "flux-fill.json", needsImage: true },
  "sdxl-inpaint": { label: "SDXL Inpainting 0.1", mode: "inpaint", workflow: "sdxl-inpaint.json", needsImage: true }
};

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));

function comfyBase() {
  const raw = process.env.COMFYUI_URL;
  if (!raw) throw new Error("COMFYUI_URL is not configured.");
  const base = new URL(raw);
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("COMFYUI_URL must be a secure HTTPS URL without embedded credentials.");
  }
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return base;
}

function comfyEndpoint(endpoint) {
  const token = process.env.COMFYUI_GATEWAY_TOKEN;
  if (!token) throw new Error("COMFYUI_GATEWAY_TOKEN is not configured.");
  const base = comfyBase();
  base.pathname = base.pathname.replace(/\/+$/, "") + "/" + encodeURIComponent(token) + "/";
  return new URL(endpoint.replace(/^\/+/, ""), base);
}

async function comfyFetch(endpoint, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    return await fetch(comfyEndpoint(endpoint), { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function workflowStatus(modelId) {
  const model = MODELS[modelId];
  if (!model) return { configured: false, reason: "Unknown model." };
  try {
    await fs.access(path.join(WORKFLOWS_DIR, model.workflow));
    return { configured: true };
  } catch {
    return { configured: false, reason: "The ComfyUI workflow has not been added yet." };
  }
}

function replaceTokens(value, replacements) {
  if (typeof value === "string") {
    return Object.entries(replacements).reduce(
      (result, [token, replacement]) => result.split(token).join(replacement ?? ""),
      value
    );
  }
  if (Array.isArray(value)) return value.map(item => replaceTokens(item, replacements));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceTokens(item, replacements)]));
  }
  return value;
}

app.get("/api/health", async (req, res) => {
  try {
    const response = await comfyFetch("system_stats", { headers: { Accept: "application/json" } });
    if (!response.ok) return res.json({ connected: false, message: "ComfyUI responded, but its health check was unsuccessful." });
    return res.json({ connected: true, message: "ComfyUI is reachable." });
  } catch {
    return res.json({ connected: false, message: "ComfyUI could not be reached. Check that the Windows engine and secure tunnel are running." });
  }
});

app.get("/api/models", async (req, res) => {
  const models = await Promise.all(Object.entries(MODELS).map(async ([id, model]) => {
    const workflow = await workflowStatus(id);
    return { id, label: model.label, mode: model.mode, needsImage: model.needsImage, ready: workflow.configured };
  }));
  res.json({ models });
});

app.post("/api/generate", upload.single("image"), async (req, res) => {
  const modelId = String(req.body.model || "");
  const prompt = String(req.body.prompt || "").trim();
  const model = MODELS[modelId];

  try {
    if (!model) return res.status(400).json({ error: "Choose a supported model." });
    if (req.body.mode !== model.mode) return res.status(400).json({ error: "That model is not available for the selected mode." });
    if (!prompt) return res.status(400).json({ error: "Enter a prompt first." });
    if (model.needsImage && !req.file) return res.status(400).json({ error: "Upload a reference image for this mode." });

    const workflowState = await workflowStatus(modelId);
    if (!workflowState.configured) {
      return res.status(503).json({ error: model.label + " is selected, but its ComfyUI workflow has not been configured yet." });
    }

    let uploadedImage = "";
    if (req.file) {
      const bytes = await fs.readFile(req.file.path);
      const form = new FormData();
      form.append("image", new Blob([bytes], { type: req.file.mimetype }), req.file.originalname);
      form.append("overwrite", "true");
      const imageResponse = await comfyFetch("upload/image", { method: "POST", body: form });
      if (!imageResponse.ok) return res.status(502).json({ error: "ComfyUI could not accept the uploaded image." });
      const imageData = await imageResponse.json();
      uploadedImage = imageData.name;
    }

    const rawWorkflow = await fs.readFile(path.join(WORKFLOWS_DIR, model.workflow), "utf8");
    const workflow = JSON.parse(rawWorkflow);
    const graph = workflow.prompt || workflow;
    const prepared = replaceTokens(graph, {
      "{{PROMPT}}": prompt,
      "{{IMAGE}}": uploadedImage
    });

    const queueResponse = await comfyFetch("prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ prompt: prepared })
    });
    const queueData = await queueResponse.json().catch(() => ({}));
    if (!queueResponse.ok || !queueData.prompt_id) {
      return res.status(502).json({ error: queueData.error?.message || "ComfyUI rejected the workflow." });
    }
    return res.json({ success: true, promptId: queueData.prompt_id, message: "Workflow queued in ComfyUI." });
  } catch (error) {
    return res.status(500).json({ error: error.name === "AbortError" ? "ComfyUI took too long to respond." : "The generation request could not be completed. Check the backend configuration and workflow file." });
  } finally {
    if (req.file) await fs.unlink(req.file.path).catch(() => {});
  }
});

app.get("/api/result/:promptId", async (req, res) => {
  if (!/^[a-f0-9-]{8,}$/i.test(req.params.promptId)) return res.status(400).json({ error: "Invalid job ID." });
  try {
    const response = await comfyFetch("history/" + encodeURIComponent(req.params.promptId), { headers: { Accept: "application/json" } });
    if (!response.ok) return res.status(502).json({ error: "Could not retrieve the ComfyUI job status." });
    const history = await response.json();
    const job = history[req.params.promptId];
    if (!job) return res.json({ status: "running", images: [] });
    const images = Object.values(job.outputs || {}).flatMap(output => (output.images || []).map(item => ({
      filename: item.filename,
      subfolder: item.subfolder || "",
      type: item.type || "output"
    })));
    return res.json({ status: images.length ? "completed" : "running", images: images.map(item => ({
      ...item,
      url: "/api/image?filename=" + encodeURIComponent(item.filename) + "&subfolder=" + encodeURIComponent(item.subfolder) + "&type=" + encodeURIComponent(item.type)
    })) });
  } catch {
    return res.status(502).json({ error: "ComfyUI could not be reached while checking the result." });
  }
});

app.get("/api/image", async (req, res) => {
  const filename = String(req.query.filename || "");
  const subfolder = String(req.query.subfolder || "");
  const type = String(req.query.type || "output");
  if (!/^[\w.-]+$/.test(filename) || subfolder.split("/").some(part => part === "..") || !["output", "input", "temp"].includes(type)) {
    return res.status(400).end();
  }
  try {
    const query = new URLSearchParams({ filename, subfolder, type });
    const response = await comfyFetch("view?" + query.toString());
    if (!response.ok) return res.status(404).end();
    res.setHeader("Content-Type", response.headers.get("content-type") || "image/png");
    res.setHeader("Cache-Control", "private, max-age=60");
    return res.send(Buffer.from(await response.arrayBuffer()));
  } catch {
    return res.status(502).end();
  }
});

app.post("/upload", upload.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Please upload a PNG, JPG, or WebP image." });
  try {
    return res.json({ success: true, message: "Image received by the website.", filename: req.file.originalname });
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
});

app.get("*", (req, res) => res.sendFile(path.join(ROOT, "public", "index.html")));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AI Image Studio server running on port ${PORT}`));
