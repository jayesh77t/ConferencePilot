import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { FullConferencePlan } from '../../src/shared/types.ts';

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

export function daysBetweenInclusive(start: string, end: string): number {
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return 1;
  return Math.floor((e - s) / 86400000) + 1;
}

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') {
    return raw !== undefined && raw !== null ? (raw as T) : fallback;
  }
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return fallback;
  }
}

export function requireEventExists(db: Database.Database, eventId: string): boolean {
  const row = db.prepare('SELECT 1 FROM events WHERE id = ?').get(eventId);
  return Boolean(row);
}

interface CacheEntry {
  plan: FullConferencePlan;
  expiresAt: number;
}

const PLAN_CACHE_TTL_MS = 30_000;
const MAX_CACHED_EVENTS_PER_DB = 100;
const dbPlanCaches = new WeakMap<Database.Database, Map<string, CacheEntry>>();

function getDbCache(db: Database.Database): Map<string, CacheEntry> {
  let cache = dbPlanCaches.get(db);
  if (!cache) {
    cache = new Map<string, CacheEntry>();
    dbPlanCaches.set(db, cache);
  }
  return cache;
}

export function getCachedPlan(db: Database.Database, eventId: string): FullConferencePlan | null {
  const cache = getDbCache(db);
  const entry = cache.get(eventId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(eventId);
    return null;
  }
  return entry.plan;
}

export function setCachedPlan(db: Database.Database, eventId: string, plan: FullConferencePlan): void {
  const cache = getDbCache(db);
  if (cache.size >= MAX_CACHED_EVENTS_PER_DB && !cache.has(eventId)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(eventId, {
    plan,
    expiresAt: Date.now() + PLAN_CACHE_TTL_MS,
  });
}

export function invalidateEventPlanCache(db: Database.Database, eventId?: string): void {
  const cache = dbPlanCaches.get(db);
  if (!cache) return;
  if (eventId) {
    cache.delete(eventId);
  } else {
    cache.clear();
  }
}
