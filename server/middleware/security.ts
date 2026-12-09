import compression from 'compression';
import cors from 'cors';
import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';

function extractHost(urlStr: string): string | null {
  try {
    return new URL(urlStr).host.toLowerCase();
  } catch {
    return null;
  }
}

function getConfiguredAllowedHosts(): Set<string> {
  const hosts = new Set<string>();
  const rawList = process.env.ALLOWED_ORIGINS?.trim();
  if (!rawList) return hosts;

  for (const item of rawList.split(',')) {
    const trimmed = item.trim();
    if (!trimmed || trimmed === '*') continue;
    const host = extractHost(trimmed);
    if (host) {
      hosts.add(host);
    } else if (/^[a-z0-9.-]+(:\d+)?$/i.test(trimmed)) {
      hosts.add(trimmed.toLowerCase());
    }
  }
  return hosts;
}

export function isAllowedOrigin(origin: string | undefined, requestHost?: string): boolean {
  if (!origin) return true;
  const parsedHost = extractHost(origin);
  if (!parsedHost) return false;

  if (requestHost && parsedHost === requestHost.toLowerCase()) {
    return true;
  }

  if (getConfiguredAllowedHosts().has(parsedHost)) {
    return true;
  }

  const appUrl = process.env.APP_URL?.trim();
  if (appUrl && appUrl !== 'MY_APP_URL') {
    const appHost = extractHost(appUrl);
    if (appHost && parsedHost === appHost) return true;
  }

  if (
    parsedHost.startsWith('localhost:') ||
    parsedHost === 'localhost' ||
    parsedHost.startsWith('127.0.0.1:') ||
    parsedHost === '127.0.0.1' ||
    parsedHost === 'aistudio.google.com' ||
    parsedHost.endsWith('.run.app') ||
    parsedHost.endsWith('.aistudio.google.com')
  ) {
    return true;
  }

  return false;
}

export function buildHelmetMiddleware(): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        mediaSrc: ["'self'"],
        workerSrc: ["'self'", 'blob:'],
        frameSrc: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'", 'https://aistudio.google.com', 'https://*.aistudio.google.com', 'https://*.run.app'],
      },
    },
    frameguard: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
}

export function buildCorsMiddleware(): RequestHandler {
  return (req, res, next) => {
    const requestHost = req.get('x-forwarded-host') || req.get('host') || undefined;
    const corsHandler = cors({
      origin(origin, callback) {
        if (isAllowedOrigin(origin, requestHost)) {
          callback(null, true);
        } else {
          callback(new CorsForbiddenError(`Origin ${origin ?? 'unknown'} is not permitted`));
        }
      },
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
      maxAge: 600,
    });
    corsHandler(req, res, next);
  };
}

export function buildCompressionMiddleware(): RequestHandler {
  return compression({
    filter: (req: Request, res) => {
      if (req.path.endsWith('/stream') || req.headers.accept === 'text/event-stream') {
        return false;
      }
      return compression.filter(req, res);
    },
  });
}

export function buildApiRateLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down and try again shortly.' },
  });
}

export function buildAiMutationRateLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'AI orchestration rate limit reached. Please wait a moment before triggering another plan.' },
  });
}

export class CorsForbiddenError extends Error {
  statusCode = 403;
}

export class HttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const apiErrorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof CorsForbiddenError) {
    res.status(403).json({ error: 'Cross-origin request blocked by security policy' });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
    });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Malformed JSON request body' });
    return;
  }
  const isProd = process.env.NODE_ENV === 'production';
  const msg = err instanceof Error ? err.message : 'Internal server error';
  if (isProd) {
    console.error('[ConferencePilot API Error]', msg);
    res.status(500).json({ error: 'An unexpected server error occurred' });
    return;
  }
  res.status(500).json({ error: msg });
};
