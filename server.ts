import 'dotenv/config';
import express, { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const ALLOWED_VOICES = new Set(['Charon', 'Fenrir', 'Kore', 'Puck', 'Zephyr']);
const MAX_CACHE_ENTRIES = 80;

const wavCache = new Map<string, Buffer>();

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateSpeechWithRetry(
  ai: GoogleGenAI,
  text: string,
  voiceName: string,
  style: string,
  retries = 2
): Promise<Buffer> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text,
                speechMetadata: {
                  style,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        throw new Error('Empty audio payload received from TTS model.');
      }
      return Buffer.from(base64Audio, 'base64');
    } catch (err) {
      lastError = err;
      const errMessage = err instanceof Error ? err.message : String(err);
      const isTransient =
        errMessage.includes('503') ||
        errMessage.includes('500') ||
        errMessage.includes('UNAVAILABLE') ||
        errMessage.includes('DEADLINE_EXCEEDED');
      if (!isTransient || attempt === retries) {
        throw err;
      }
      const delayMs = 450 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, ttsModel: 'gemini-3.8-flash-lite-tts' });
  });

  app.post('/api/tts', async (req: Request, res: Response) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const rawVoice = typeof req.body?.voice === 'string' ? req.body.voice.trim() : 'Charon';
      const voiceName = ALLOWED_VOICES.has(rawVoice) ? rawVoice : 'Charon';

      if (!rawText || rawText.length > 1500) {
        res.status(400).json({
          error: 'Bitte geben Sie einen gültigen deutschen Textabschnitt an (1–1500 Zeichen).',
        });
        return;
      }

      const cacheKey = `${voiceName}:${rawText}`;
      const cached = wavCache.get(cacheKey);
      if (cached) {
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.send(cached);
        return;
      }

      const ai = getGeminiClient();
      const style =
        voiceName === 'Kore'
          ? 'Gentle, warm, deeply empathetic German narrator speaking slowly with quiet emotion and natural literary pauses'
          : 'Warm, weathered, deeply reflective elderly German war survivor narrating memories slowly and poignantly with natural pauses';

      const wavBuffer = await generateSpeechWithRetry(ai, rawText, voiceName, style);

      if (wavCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = wavCache.keys().next().value;
        if (oldestKey) wavCache.delete(oldestKey);
      }
      wavCache.set(cacheKey, wavBuffer);

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(wavBuffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unbekannter Fehler bei der Sprachsynthese.';
      if (message === 'GEMINI_API_KEY_MISSING') {
        res.status(503).json({
          error:
            'Der Sprachdienst benötigt einen konfigurierten Gemini-API-Schlüssel in den Secrets-Einstellungen.',
        });
        return;
      }
      if (message.includes('PERMISSION_DENIED') || message.includes('API_KEY_INVALID')) {
        res.status(403).json({
          error:
            'Der API-Schlüssel wurde abgelehnt. Bitte prüfen Sie die Einstellung unter Settings > Secrets.',
        });
        return;
      }
      if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
        res.status(429).json({
          error:
            'Das aktuelle Kontingent für die Sprachsynthese ist erschöpft. Bitte versuchen Sie es gleich erneut.',
        });
        return;
      }
      console.error('TTS generation error:', error);
      res.status(500).json({
        error: `Die Audioaufnahme konnte nicht erzeugt werden: ${message}`,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Hörbuch-Server läuft auf http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server start failed:', err);
  process.exit(1);
});
