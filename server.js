import express from "express";
import multer from "multer";

const app = express();
const upload = multer({
  dest: "/tmp/uploads",
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    cb(null, file.mimetype.startsWith("image/"));
  }
});

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

app.get("/api/health", async (req, res) => {
  const configuredUrl = process.env.COMFYUI_URL;
  if (!configuredUrl) {
    return res.json({
      connected: false,
      message: "The website is ready. COMFYUI_URL has not been configured on the backend yet."
    });
  }

  let base;
  try {
    base = new URL(configuredUrl);
    if (base.protocol !== "https:" || base.username || base.password) {
      throw new Error("COMFYUI_URL must be a secure HTTPS URL without embedded credentials.");
    }
  } catch (error) {
    return res.status(500).json({
      connected: false,
      message: "COMFYUI_URL is invalid. Set it to the secure HTTPS address of your private ComfyUI tunnel."
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const gatewayToken = process.env.COMFYUI_TOKEN;
    if (!gatewayToken) {
      return res.json({ connected: false, message: "COMFYUI_TOKEN is missing. Configure the private gateway token in the backend environment." });
    }
    const response = await fetch(new URL("/system_stats", base), {
      method: "GET",
      signal: controller.signal,
      headers: {
        "Accept": "application/json",
        "Authorization": `Bearer ${gatewayToken}`
      }
    });
    if (!response.ok) {
      return res.json({ connected: false, message: "The ComfyUI address responded, but its health check was unsuccessful." });
    }
    return res.json({ connected: true, message: "ComfyUI is reachable." });
  } catch {
    return res.json({ connected: false, message: "ComfyUI could not be reached. Check that your laptop and secure tunnel are running." });
  } finally {
    clearTimeout(timeout);
  }
});

app.post("/upload", upload.single("image"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Please upload an image." });
  }
  res.json({
    success: true,
    message: "Image uploaded successfully!",
    filename: req.file.filename
  });
});

app.get("*", (req, res) => {
  res.sendFile("index.html", { root: "public" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AI Image Studio server running on port ${PORT}`);
});
