import type Database from 'better-sqlite3';
import { Router } from 'express';
import { z } from 'zod';
import {
  listMissionsForEvent,
  resolveMissionApproval,
  runAutonomousMission,
} from '../agents/autonomousEngine.ts';
import { listToolsMetadata } from '../agents/toolRegistry.ts';
import { subscribeEventStream, unsubscribeEventStream } from '../orchestration/agentOrchestrator.ts';
import { getFullConferencePlan } from '../services/eventRepository.ts';
import { buildAiMutationRateLimiter } from '../middleware/security.ts';
import { invalidateEventPlanCache, requireEventExists, safeJsonParse } from '../utils/safeHelpers.ts';

export function createAgentsRouter(db: Database.Database): Router {
  const router = Router();
  const aiMutationLimiter = buildAiMutationRateLimiter();

  router.get('/events/:id/agents', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const agents = db.prepare('SELECT * FROM agents WHERE event_id = ?').all(req.params.id);
    res.json({ agents });
  });

  router.get('/events/:id/agents/activity', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const runs = (
      db.prepare('SELECT * FROM agent_runs WHERE event_id = ? ORDER BY created_at DESC').all(req.params.id) as Array<
        Record<string, unknown>
      >
    ).map((r) => ({
      ...r,
      input_json: safeJsonParse(r.input_json, {}),
      output_json: safeJsonParse(r.output_json, {}),
    }));
    res.json({ runs });
  });

  router.get('/events/:id/agents/messages', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const messages = (
      db
        .prepare('SELECT * FROM agent_messages WHERE event_id = ? ORDER BY created_at ASC')
        .all(req.params.id) as Array<Record<string, unknown>>
    ).map((m) => ({
      ...m,
      message_json: safeJsonParse(m.message_json, {}),
    }));
    res.json({ messages });
  });

  router.get('/events/:id/agents/stream', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    if (!subscribeEventStream(req.params.id, res)) {
      res.status(429).json({ error: 'Too many active event stream listeners' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ eventId: req.params.id })}\n\n`);

    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepalive);
      unsubscribeEventStream(req.params.id, res);
    });
  });

  router.get('/events/:id/missions', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    res.json({
      missions: listMissionsForEvent(db, req.params.id),
      tools: listToolsMetadata(),
    });
  });

  router.post('/events/:id/missions', aiMutationLimiter, async (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          objective: z.string().min(3).max(2000),
          mode: z.enum(['groq', 'gemini', 'demo']).optional(),
        })
        .strict();
      const parsed = schema.parse(req.body);
      const mission = await runAutonomousMission(db, req.params.id, parsed.objective, parsed.mode);
      invalidateEventPlanCache(db, req.params.id);
      const plan = getFullConferencePlan(db, req.params.id);
      res.status(201).json({ mission, plan });
    } catch (err) {
      next(err);
    }
  });

  router.post('/missions/:missionId/approve', async (req, res, next) => {
    try {
      const schema = z.object({ note: z.string().max(500).optional() }).strict().optional();
      const parsed = schema.parse(req.body);
      const mission = await resolveMissionApproval(db, req.params.missionId, 'approved', parsed?.note);
      invalidateEventPlanCache(db, mission.event_id);
      const plan = getFullConferencePlan(db, mission.event_id);
      res.json({ mission, plan });
    } catch (err) {
      next(err);
    }
  });

  router.post('/missions/:missionId/reject', async (req, res, next) => {
    try {
      const schema = z.object({ note: z.string().max(500).optional() }).strict().optional();
      const parsed = schema.parse(req.body);
      const mission = await resolveMissionApproval(db, req.params.missionId, 'rejected', parsed?.note);
      invalidateEventPlanCache(db, mission.event_id);
      const plan = getFullConferencePlan(db, mission.event_id);
      res.json({ mission, plan });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
