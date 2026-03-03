const Anthropic = require("@anthropic-ai/sdk");
const express = require("express");
const cors = require("cors");
const path = require("path");

// ============================================================
// CONFIG
// ============================================================
const PORT = process.env.PORT || 3000;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

if (!ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is required. Set it as an environment variable.");
  process.exit(1);
}

const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ============================================================
// EVENT CACHE
// ============================================================
let cachedEvents = [];
let lastScanTime = null;
let isScanning = false;

// ============================================================
// SCAN PROMPT
// ============================================================
const SCAN_PROMPT = `You are a military intelligence analyst. Search the web for the latest military events worldwide from the past 24 hours.

Search for these categories across multiple news sources (Reuters, BBC, Al Jazeera, AP News, France24, etc.):
- Airstrikes, bombings, drone attacks
- Troop movements, military deployments, force buildups
- Military accidents (plane crashes, munitions explosions, friendly fire)
- Naval incidents, maritime confrontations, warship movements
- Armed clashes, combat operations, border skirmishes

For EACH event you find, provide:
- type: one of "airstrike", "movement", "incident", "naval"
- title: short headline (max 80 chars)
- description: 1-2 sentence summary (max 200 chars)
- lat: latitude coordinate (number)
- lng: longitude coordinate (number)
- location: human-readable location name
- source: URL of the news article
- sourceName: name of the news outlet
- time: ISO 8601 timestamp of when it occurred or was reported

CRITICAL: Respond with ONLY a valid JSON array of event objects. No markdown, no backticks, no explanation. Just the raw JSON array.
Example format: [{"type":"airstrike","title":"...","description":"...","lat":49.99,"lng":36.23,"location":"Kharkiv, Ukraine","source":"https://...","sourceName":"Reuters","time":"2026-03-03T02:14:00Z"}]

Search thoroughly. Aim for 8-15 events across different regions and categories.`;

// ============================================================
// SCAN FUNCTION
// ============================================================
async function scanForEvents() {
  if (isScanning) {
    console.log("Scan already in progress, skipping...");
    return cachedEvents;
  }

  isScanning = true;
  const timestamp = new Date().toISOString();
  console.log(`\n[${timestamp}] Starting military event scan...`);

  try {
    const response = await client.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 4000,
      tools: [
        {
          type: "web_search_20250305",
          name: "web_search",
        },
      ],
      messages: [
        {
          role: "user",
          content: SCAN_PROMPT,
        },
      ],
    });

    // Extract text from response blocks
    const textContent = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    // Parse JSON
    const cleaned = textContent.replace(/```json|```/g, "").trim();
    const events = JSON.parse(cleaned);

    // Validate and sanitize
    const validEvents = events
      .filter(
        (e) =>
          e.type &&
          e.title &&
          e.lat !== undefined &&
          e.lng !== undefined &&
          e.location
      )
      .map((e, i) => ({
        id: Date.now() + i,
        type: ["airstrike", "movement", "incident", "naval"].includes(e.type)
          ? e.type
          : "other",
        title: String(e.title).slice(0, 120),
        description: String(e.description || "").slice(0, 300),
        lat: Number(e.lat),
        lng: Number(e.lng),
        location: String(e.location),
        source: String(e.source || "#"),
        sourceName: String(e.sourceName || "Unknown"),
        image: e.image || "",
        time: e.time || new Date().toISOString(),
      }));

    cachedEvents = validEvents;
    lastScanTime = new Date().toISOString();
    console.log(`Scan complete: ${validEvents.length} events found`);

    return validEvents;
  } catch (error) {
    console.error("Scan failed:", error.message);
    return cachedEvents;
  } finally {
    isScanning = false;
  }
}

// ============================================================
// API ROUTES
// ============================================================

// GET /api/scan - returns latest events
app.get("/api/scan", async (req, res) => {
  try {
    const staleMs = 50 * 1000;
    const isStale =
      !lastScanTime || Date.now() - new Date(lastScanTime) > staleMs;

    if (isStale) {
      await scanForEvents();
    }

    res.json({
      events: cachedEvents,
      lastScan: lastScanTime,
      eventCount: cachedEvents.length,
    });
  } catch (error) {
    console.error("API error:", error.message);
    res.status(500).json({ error: "Scan failed", events: cachedEvents });
  }
});

// GET /api/status - health check
app.get("/api/status", (req, res) => {
  res.json({
    status: "online",
    lastScan: lastScanTime,
    eventCount: cachedEvents.length,
    scanning: isScanning,
  });
});

// Serve frontend
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ============================================================
// START
// ============================================================
app.listen(PORT, () => {
  console.log(`
  ========================================
   SIGINT - Military Event Tracker
   Running on port ${PORT}
   http://localhost:${PORT}
  ========================================
  `);

  // Initial scan on startup
  scanForEvents();

  // Auto-scan every 60 seconds
  setInterval(scanForEvents, 60 * 1000);
});
