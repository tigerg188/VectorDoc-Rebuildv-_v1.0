import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured in server environment.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 24000,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function extractReadableError(err: unknown): { status: number; message: string } {
  const status = (err as { status?: number })?.status || 500;
  let message = err instanceof Error ? err.message : "Upstream API request failed.";
  if (message.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(message) as { error?: { message?: string; code?: number } };
      if (parsed?.error?.message) {
        return {
          status: parsed.error.code || status,
          message: parsed.error.message,
        };
      }
    } catch {
      // keep raw message
    }
  }
  return { status, message };
}

async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    responseMimeType: string;
    responseSchema: unknown;
  }
) {
  const attempts: Array<{ model: string; thinking?: ThinkingLevel }> = [
    { model: "gemini-3.1-flash-lite", thinking: ThinkingLevel.MINIMAL },
    { model: "gemini-4-hydrogen", thinking: ThinkingLevel.LOW },
  ];

  let lastError: unknown;
  for (const cfg of attempts) {
    for (let retry = 0; retry < 2; retry++) {
      try {
        return await ai.models.generateContent({
          model: cfg.model,
          contents: params.contents as Parameters<typeof ai.models.generateContent>[0]["contents"],
          config: {
            ...(cfg.thinking ? { thinkingConfig: { thinkingLevel: cfg.thinking } } : {}),
            responseMimeType: params.responseMimeType,
            responseSchema: params.responseSchema as NonNullable<
              Parameters<typeof ai.models.generateContent>[0]["config"]
            >["responseSchema"],
          },
        });
      } catch (err: unknown) {
        lastError = err;
        const { status } = extractReadableError(err);
        if (status === 400 || status === 401 || status === 403 || status === 404) {
          throw err;
        }
        if ((status === 503 || status === 429) && retry === 0) {
          await new Promise((r) => setTimeout(r, 650));
          continue;
        }
        break;
      }
    }
  }
  throw lastError;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "30mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      visionConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  /**
   * POST /api/ocr
   * Supports two generic modes:
   * 1) mode === "regions": Batch OCR for cropped region images.
   * 2) mode === "full_page": Optical scan full-page OCR returning structured blocks.
   */
  app.post("/api/ocr", async (req, res) => {
    const t0 = Date.now();
    try {
      const body = req.body ?? {};
      const mode = body.mode === "regions" ? "regions" : "full_page";

      const ai = getGeminiClient();

      if (mode === "regions") {
        const regions = Array.isArray(body.regions) ? body.regions : [];
        if (regions.length === 0 || regions.length > 60) {
          return res.status(400).json({
            error: "Invalid regions payload: expected 1 to 60 region items.",
          });
        }

        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];

        parts.push({
          text:
            "You are a precision multilingual optical character recognition engine. " +
            "Below is a sequence of cropped document regions, each preceded by its REGION_ID. " +
            "Transcribe the exact visible text in each image in its original script and language " +
            "(preserving diacritics, tone marks, vowels, punctuation, numbers, and line breaks). " +
            "Ignore any thin black/colored box borders or table gridlines along image edges; " +
            "never transcribe border strokes as '|' pipe characters. " +
            "Do NOT translate, summarize, or invent words. Return a JSON array of { id, text }.",
        });

        for (const item of regions) {
          if (
            !item ||
            typeof item.id !== "string" ||
            typeof item.imageBase64 !== "string" ||
            !ALLOWED_MIME_TYPES.has(item.mimeType)
          ) {
            return res.status(400).json({
              error: "Each region must include valid id, mimeType, and imageBase64.",
            });
          }
          parts.push({ text: `REGION_ID: ${item.id}` });
          parts.push({
            inlineData: {
              mimeType: item.mimeType,
              data: item.imageBase64,
            },
          });
        }

        const response = await generateWithFallback(ai, {
          contents: { parts },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                text: { type: Type.STRING },
              },
              required: ["id", "text"],
            },
          },
        });

        const parsed = JSON.parse((response.text ?? "[]").trim());
        console.log(`[api/ocr regions] count=${regions.length} ms=${Date.now() - t0}`);
        return res.json({ results: parsed });
      }

      // mode === "full_page"
      const { imageBase64, mimeType } = body;
      if (
        typeof imageBase64 !== "string" ||
        imageBase64.length < 16 ||
        !ALLOWED_MIME_TYPES.has(mimeType)
      ) {
        return res.status(400).json({
          error: "Invalid full_page OCR payload: mimeType and imageBase64 are required.",
        });
      }

      const response = await generateWithFallback(ai, {
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: imageBase64,
              },
            },
            {
              text:
                "Analyze this scanned document page with high geometric and linguistic fidelity. " +
                "Extract all visible shapes (rect, roundRect, diamond), tables (with rows, columns, and cell text), " +
                "arrow/line connectors (with normalized start/end/waypoints), and text blocks (paragraphs, headers, footers, branch labels). " +
                "All coordinates (x, y, w, h, x1, y1, x2, y2) MUST be normalized to a 0..1000 coordinate space relative to the full image. " +
                "Transcribe all text verbatim in its original script and language (including all diacritics, vowels, and tone marks). Do NOT translate.",
            },
          ],
        },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            shapes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  kind: { type: Type.STRING },
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  w: { type: Type.NUMBER },
                  h: { type: Type.NUMBER },
                  strokeColor: { type: Type.STRING },
                  fillColor: { type: Type.STRING },
                  text: { type: Type.STRING },
                  bold: { type: Type.BOOLEAN },
                  textColor: { type: Type.STRING },
                  align: { type: Type.STRING },
                },
                required: ["kind", "x", "y", "w", "h", "text"],
              },
            },
            tables: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  w: { type: Type.NUMBER },
                  h: { type: Type.NUMBER },
                  rows: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        cells: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              colSpan: { type: Type.INTEGER },
                              rowSpan: { type: Type.INTEGER },
                              text: { type: Type.STRING },
                              bold: { type: Type.BOOLEAN },
                              textColor: { type: Type.STRING },
                              align: { type: Type.STRING },
                            },
                            required: ["text"],
                          },
                        },
                      },
                      required: ["cells"],
                    },
                  },
                },
                required: ["x", "y", "w", "h", "rows"],
              },
            },
            connectors: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  points: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        x: { type: Type.NUMBER },
                        y: { type: Type.NUMBER },
                      },
                      required: ["x", "y"],
                    },
                  },
                  endArrow: { type: Type.BOOLEAN },
                  startArrow: { type: Type.BOOLEAN },
                  strokeColor: { type: Type.STRING },
                },
                required: ["points", "endArrow"],
              },
            },
            textBlocks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  w: { type: Type.NUMBER },
                  h: { type: Type.NUMBER },
                  text: { type: Type.STRING },
                  bold: { type: Type.BOOLEAN },
                  textColor: { type: Type.STRING },
                  align: { type: Type.STRING },
                  role: { type: Type.STRING },
                },
                required: ["x", "y", "w", "h", "text"],
              },
            },
          },
          required: ["shapes", "tables", "connectors", "textBlocks"],
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim());
      console.log(`[api/ocr full_page] ms=${Date.now() - t0}`);
      return res.json({ pageData: parsed });
    } catch (err: unknown) {
      const { status, message } = extractReadableError(err);
      console.error(`[api/ocr error] status=${status} ms=${Date.now() - t0}:`, message);
      return res.status(status).json({ error: message });
    }
  });

  /**
   * POST /api/translate
   * Translates structured document text items into Simplified Chinese (zh-CN)
   * while respecting optional user-provided glossary rules.
   */
  app.post("/api/translate", async (req, res) => {
    const t0 = Date.now();
    try {
      const body = req.body ?? {};
      const items = Array.isArray(body.items) ? body.items : [];
      const glossary = Array.isArray(body.glossary) ? body.glossary : [];
      const targetLanguage =
        typeof body.targetLanguage === "string" && body.targetLanguage.trim()
          ? body.targetLanguage.trim()
          : "简体中文 (Simplified Chinese)";

      if (items.length === 0 || items.length > 300) {
        return res.status(400).json({
          error: "Invalid translate payload: expected 1 to 300 text items.",
        });
      }

      const rawItems = items as unknown[];
      const cleanItems = rawItems
        .filter(
          (it: unknown): it is { id: string; role: string; text: string } =>
            Boolean(it) &&
            typeof (it as { id?: unknown }).id === "string" &&
            typeof (it as { text?: unknown }).text === "string"
        )
        .map((it) => ({
          id: it.id,
          role: typeof it.role === "string" ? it.role : "text",
          text: it.text,
        }));

      const rawGlossary = glossary as unknown[];
      const cleanGlossary = rawGlossary
        .filter(
          (g: unknown): g is { source: string; target: string } =>
            Boolean(g) &&
            typeof (g as { source?: unknown }).source === "string" &&
            typeof (g as { target?: unknown }).target === "string" &&
            (g as { source: string }).source.trim().length > 0 &&
            (g as { target: string }).target.trim().length > 0
        )
        .slice(0, 100);

      const ai = getGeminiClient();

      const glossarySection =
        cleanGlossary.length > 0
          ? `\nMandatory Terminology Glossary (enforce strictly):\n${cleanGlossary
              .map((g) => `- "${g.source}" => "${g.target}"`)
              .join("\n")}\n`
          : "";

      const prompt =
        `Translate each document node text below accurately into ${targetLanguage}.\n` +
        "Preserve numbers, units, abbreviations, line breaks, and concise flowchart phrasing appropriate for each node's role " +
        "(e.g. decision_diamond, branch_label, table_cell, shape, paragraph, header, footer)." +
        glossarySection +
        `\nInput items JSON:\n${JSON.stringify(cleanItems)}`;

      const response = await generateWithFallback(ai, {
        contents: prompt,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              translatedText: { type: Type.STRING },
            },
            required: ["id", "translatedText"],
          },
        },
      });

      const translations = JSON.parse((response.text ?? "[]").trim());
      console.log(`[api/translate] items=${cleanItems.length} ms=${Date.now() - t0}`);
      return res.json({ translations });
    } catch (err: unknown) {
      const { status, message } = extractReadableError(err);
      console.error(`[api/translate error] status=${status} ms=${Date.now() - t0}:`, message);
      return res.status(status).json({ error: message });
    }
  });

  // Ensure any unknown /api/* route always returns JSON (never SPA HTML)
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
  });

  // Ensure Express body-parser/middleware errors return JSON (never HTML)
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith("/api/")) {
        const status = (err as { status?: number })?.status || 500;
        const message =
          err instanceof Error ? err.message : "Internal server error.";
        return res.status(status).json({ error: message });
      }
      next(err);
    }
  );

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`VectorDoc server listening on http://localhost:${PORT}`);
  });
}

startServer();
