import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import net from 'net';
import { z } from 'zod';
import type { ProviderMode } from '../../src/shared/types.ts';

export type { ProviderMode };

export interface ProviderStatus {
  activeMode: ProviderMode;
  groqConfigured: boolean;
  geminiConfigured: boolean;
  groqModel: string | null;
  geminiModel: string;
}

const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
const GEMINI_MODEL = 'gemini-4-hydrogen';

function isValidKey(val?: string): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed === 'MY_GEMINI_API_KEY' || trimmed === 'YOUR_KEY_HERE') return false;
  return trimmed.length > 8;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === 'localhost.localdomain' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === '::1'
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const octets = lower.split('.').map(Number);
    const [a, b] = octets;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  } else if (ipVersion === 6) {
    if (lower === '::' || lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
  }

  return false;
}

export function normalizeGroqBaseUrl(rawUrl?: string): string {
  const candidate = rawUrl?.trim() || DEFAULT_GROQ_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('GROQ_BASE_URL must be a valid HTTPS URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('GROQ_BASE_URL must use HTTPS');
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('GROQ_BASE_URL cannot target private or loopback hosts');
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname || pathname === '/openai') {
    pathname = '/openai/v1';
  }

  return `${parsed.origin}${pathname}`;
}

export function getProviderStatus(): ProviderStatus {
  const groqConfigured = isValidKey(process.env.GROQ_API_KEY);
  const geminiConfigured = isValidKey(process.env.GEMINI_API_KEY);
  const activeMode: ProviderMode = groqConfigured ? 'groq' : geminiConfigured ? 'gemini' : 'demo';

  return {
    activeMode,
    groqConfigured,
    geminiConfigured,
    groqModel: groqConfigured ? process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL : null,
    geminiModel: GEMINI_MODEL,
  };
}

export function sanitizeUserPromptBlock(text: string, maxLen = 2000): string {
  return text
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/```/g, '')
    .replace(/\b(system|assistant|developer)\s*:/gi, '$1 -')
    .slice(0, maxLen)
    .trim();
}

export function extractJsonObject(raw: string): string {
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  const firstBrace = withoutThinking.indexOf('{');
  const lastBrace = withoutThinking.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return withoutThinking.slice(firstBrace, lastBrace + 1);
  }
  return withoutThinking;
}

class GroqRequestError extends Error {
  statusCode?: number;
  constructor(message: string, statusCode?: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function callGroqCompletion(
  apiKey: string,
  baseUrl: string,
  model: string,
  systemInstruction: string,
  userPrompt: string,
  useJsonResponseFormat: boolean,
  timeoutMs = 25000
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const payload: Record<string, unknown> = {
    model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: userPrompt },
    ],
  };

  if (useJsonResponseFormat) {
    payload.response_format = { type: 'json_object' };
  }

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new GroqRequestError(`Groq Cloud error ${res.status}: ${errText.slice(0, 200)}`, res.status);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      throw new GroqRequestError('Groq Cloud returned empty completion');
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

async function callGroqWithRetry<T>(
  systemInstruction: string,
  userPrompt: string,
  schema: z.ZodType<T>,
  retryDelayMs = 250
): Promise<T> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!isValidKey(apiKey)) {
    throw new Error('GROQ_API_KEY is not configured');
  }

  const baseUrl = normalizeGroqBaseUrl(process.env.GROQ_BASE_URL);
  const model = process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;

  try {
    const raw = await callGroqCompletion(apiKey!, baseUrl, model, systemInstruction, userPrompt, true);
    return schema.parse(JSON.parse(extractJsonObject(raw)));
  } catch (firstErr) {
    const isClientFormatIssue =
      firstErr instanceof GroqRequestError && firstErr.statusCode === 400;
    const isParseOrSchemaIssue =
      firstErr instanceof SyntaxError || firstErr instanceof z.ZodError;

    if (!isClientFormatIssue && !isParseOrSchemaIssue && retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }

    // Retry Groq once: drop strict response_format if formatting/400 caused first failure
    const retryInstruction =
      isClientFormatIssue || isParseOrSchemaIssue
        ? `${systemInstruction}\nReturn ONLY a single valid JSON object with no markdown fences or explanation.`
        : systemInstruction;

    const retryRaw = await callGroqCompletion(
      apiKey!,
      baseUrl,
      model,
      retryInstruction,
      userPrompt,
      !(isClientFormatIssue || isParseOrSchemaIssue)
    );
    return schema.parse(JSON.parse(extractJsonObject(retryRaw)));
  }
}

async function callGeminiJson(systemInstruction: string, userPrompt: string): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!isValidKey(apiKey)) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: userPrompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.LOW,
      },
    },
  });

  if (!response.text) {
    throw new Error('Gemini API returned empty text');
  }
  return response.text;
}

export async function executeStructuredAgentPrompt<T>(
  systemInstruction: string,
  userPrompt: string,
  schema: z.ZodType<T>,
  preferredMode?: ProviderMode,
  options?: { retryDelayMs?: number }
): Promise<{ data: T; providerUsed: ProviderMode } | null> {
  const status = getProviderStatus();
  const mode = preferredMode ?? status.activeMode;

  if (mode === 'demo') {
    return null;
  }

  // Two-tier resilient provider chain: Groq Cloud (with 1 retry) -> Gemini fallback
  const order: Array<'groq' | 'gemini'> =
    mode === 'gemini' ? ['gemini'] : ['groq', 'gemini'];

  for (const target of order) {
    if (target === 'groq') {
      if (!status.groqConfigured) continue;
      try {
        const data = await callGroqWithRetry(
          systemInstruction,
          userPrompt,
          schema,
          options?.retryDelayMs ?? 250
        );
        return { data, providerUsed: 'groq' };
      } catch {
        // Fall through cleanly to Gemini fallback after retry exhausted
      }
    } else {
      if (!status.geminiConfigured) continue;
      try {
        const raw = await callGeminiJson(systemInstruction, userPrompt);
        const validated = schema.parse(JSON.parse(extractJsonObject(raw)));
        return { data: validated, providerUsed: 'gemini' };
      } catch {
        // Fall through to deterministic fallback engine
      }
    }
  }

  return null;
}
