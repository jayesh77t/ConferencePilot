import type Database from 'better-sqlite3';
import { Router } from 'express';
import { z } from 'zod';
import { CreateEventSchema } from '../../src/shared/types.ts';
import { runDynamicReplan, runMultiAgentPlanning } from '../orchestration/agentOrchestrator.ts';
import { getFullConferencePlan } from '../services/eventRepository.ts';
import { loadEventSnapshotForValidation, runDeterministicValidation } from '../services/validationService.ts';
import { buildAiMutationRateLimiter } from '../middleware/security.ts';
import {
  daysBetweenInclusive,
  invalidateEventPlanCache,
  safeJsonParse,
  uid,
} from '../utils/safeHelpers.ts';

export function createEventsRouter(db: Database.Database): Router {
  const router = Router();
  const aiMutationLimiter = buildAiMutationRateLimiter();

  router.get('/events', (_req, res) => {
    const rows = db.prepare('SELECT * FROM events ORDER BY is_demo DESC, created_at DESC').all() as Array<
      Record<string, unknown>
    >;
    const events = rows.map((row) => ({
      ...row,
      configuration_json: safeJsonParse(row.configuration_json, {}),
      is_demo: Boolean(row.is_demo),
    }));
    res.json({ events });
  });

  router.post('/events', (req, res, next) => {
    try {
      const parsed = CreateEventSchema.parse(req.body);
      if (parsed.end_date < parsed.start_date) {
        res.status(400).json({ error: 'End date must be on or after start date.' });
        return;
      }

      const id = uid('evt');
      const now = new Date().toISOString();
      const duration = daysBetweenInclusive(parsed.start_date, parsed.end_date);

      db.prepare(
        `INSERT INTO events (
          id, name, organization, description, category, format, start_date, end_date,
          timezone, duration, expected_attendees, total_budget, currency, venue_name,
          venue_capacity, configuration_json, status, validation_status, is_demo, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', 'PENDING', 0, ?, ?)`
      ).run(
        id,
        parsed.name,
        parsed.organization,
        parsed.description,
        parsed.category,
        parsed.format,
        parsed.start_date,
        parsed.end_date,
        parsed.timezone,
        duration,
        parsed.expected_attendees,
        parsed.total_budget,
        parsed.currency,
        parsed.venue_name,
        parsed.venue_capacity,
        JSON.stringify(parsed.configuration_json),
        now,
        now
      );

      const created = getFullConferencePlan(db, id);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.get('/events/:id', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    res.json(plan);
  });

  router.put('/events/:id', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }

      const updateSchema = z
        .object({
          name: z.string().min(2).max(160).optional(),
          organization: z.string().min(2).max(160).optional(),
          description: z.string().min(2).max(3000).optional(),
          currency: z.enum(['INR', 'USD']).optional(),
          expected_attendees: z.number().int().min(1).max(200000).optional(),
          total_budget: z.number().min(0).max(1000000000).optional(),
          venue_capacity: z.number().int().min(1).max(250000).optional(),
          timezone: z.string().min(2).max(80).optional(),
        })
        .strict();
      const patch = updateSchema.parse(req.body);
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE events SET
          name = COALESCE(?, name),
          organization = COALESCE(?, organization),
          description = COALESCE(?, description),
          currency = COALESCE(?, currency),
          expected_attendees = COALESCE(?, expected_attendees),
          total_budget = COALESCE(?, total_budget),
          venue_capacity = COALESCE(?, venue_capacity),
          timezone = COALESCE(?, timezone),
          updated_at = ?
        WHERE id = ?`
      ).run(
        patch.name ?? null,
        patch.organization ?? null,
        patch.description ?? null,
        patch.currency ?? null,
        patch.expected_attendees ?? null,
        patch.total_budget ?? null,
        patch.venue_capacity ?? null,
        patch.timezone ?? null,
        now,
        req.params.id
      );

      invalidateEventPlanCache(db, req.params.id);
      res.json(getFullConferencePlan(db, req.params.id));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/events/:id', (req, res) => {
    const info = db.prepare('DELETE FROM events WHERE id = ?').run(req.params.id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    invalidateEventPlanCache(db, req.params.id);
    res.json({ deleted: true, id: req.params.id });
  });

  router.post('/events/:id/plan', aiMutationLimiter, async (req, res, next) => {
    try {
      const bodySchema = z
        .object({
          mode: z.enum(['groq', 'gemini', 'demo']).optional(),
          injectDemoConflict: z.boolean().optional(),
        })
        .strict()
        .optional();
      const opts = bodySchema.parse(req.body);
      const result = await runMultiAgentPlanning(db, req.params.id, opts);
      invalidateEventPlanCache(db, req.params.id);
      const fullPlan = getFullConferencePlan(db, req.params.id);
      res.json({ result, plan: fullPlan });
    } catch (err) {
      next(err);
    }
  });

  router.get('/events/:id/plan', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    res.json(plan);
  });

  router.post('/events/:id/validate', (req, res) => {
    const snapshot = loadEventSnapshotForValidation(db, req.params.id);
    if (!snapshot) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const report = runDeterministicValidation(snapshot);
    db.prepare(`UPDATE events SET validation_status = ?, status = ?, updated_at = ? WHERE id = ?`).run(
      report.decision,
      report.decision === 'REJECTED_NEEDS_REVISION' ? 'Needs Revision' : 'Approved',
      new Date().toISOString(),
      req.params.id
    );
    invalidateEventPlanCache(db, req.params.id);
    res.json(report);
  });

  router.post('/events/:id/replan', aiMutationLimiter, async (req, res, next) => {
    try {
      const schema = z
        .object({
          type: z.enum([
            'speaker_unavailable',
            'room_unavailable',
            'increase_attendees',
            'reduce_budget',
            'add_track',
            'custom',
          ]),
          targetId: z.string().max(120).optional(),
          newValue: z.union([z.number(), z.string().max(200)]).optional(),
          reason: z.string().min(3).max(500),
        })
        .strict();
      const parsed = schema.parse(req.body);
      const comparison = await runDynamicReplan(db, req.params.id, parsed);
      invalidateEventPlanCache(db, req.params.id);
      const plan = getFullConferencePlan(db, req.params.id);
      res.json({ comparison, plan });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
