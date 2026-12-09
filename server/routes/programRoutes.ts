import type Database from 'better-sqlite3';
import { Router } from 'express';
import { z } from 'zod';
import { loadEventSnapshotForValidation, runDeterministicValidation } from '../services/validationService.ts';
import { invalidateEventPlanCache, requireEventExists, safeJsonParse, uid } from '../utils/safeHelpers.ts';

export function createProgramRouter(db: Database.Database): Router {
  const router = Router();

  // TRACKS
  router.get('/events/:id/tracks', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const tracks = db.prepare('SELECT * FROM tracks WHERE event_id = ?').all(req.params.id);
    res.json({ tracks });
  });

  router.post('/events/:id/tracks', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120),
          description: z.string().max(1000).default(''),
          category: z.string().max(80).default('General'),
          coordinator: z.string().max(120).default('Track Coordinator'),
          expected_attendees: z.number().int().min(0).max(200000).default(150),
        })
        .strict();
      const body = schema.parse(req.body);
      const id = uid('trk');
      db.prepare(
        `INSERT INTO tracks (id, event_id, name, description, category, coordinator, status, expected_attendees) VALUES (?, ?, ?, ?, ?, ?, 'Active', ?)`
      ).run(id, req.params.id, body.name, body.description, body.category, body.coordinator, body.expected_attendees);
      invalidateEventPlanCache(db, req.params.id);
      res.status(201).json(db.prepare('SELECT * FROM tracks WHERE id = ?').get(id));
    } catch (err) {
      next(err);
    }
  });

  router.put('/tracks/:trackId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM tracks WHERE id = ?').get(req.params.trackId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Track not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120).optional(),
          description: z.string().max(1000).optional(),
          category: z.string().max(80).optional(),
          coordinator: z.string().max(120).optional(),
          status: z.enum(['Active', 'Draft', 'Archived']).optional(),
          expected_attendees: z.number().int().min(0).max(200000).optional(),
        })
        .strict();
      const body = schema.parse(req.body);
      db.prepare(
        `UPDATE tracks SET
          name = COALESCE(?, name),
          description = COALESCE(?, description),
          category = COALESCE(?, category),
          coordinator = COALESCE(?, coordinator),
          status = COALESCE(?, status),
          expected_attendees = COALESCE(?, expected_attendees)
        WHERE id = ?`
      ).run(
        body.name ?? null,
        body.description ?? null,
        body.category ?? null,
        body.coordinator ?? null,
        body.status ?? null,
        body.expected_attendees ?? null,
        req.params.trackId
      );
      invalidateEventPlanCache(db, existing.event_id);
      res.json(db.prepare('SELECT * FROM tracks WHERE id = ?').get(req.params.trackId));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tracks/:trackId', (req, res) => {
    const existing = db.prepare('SELECT event_id FROM tracks WHERE id = ?').get(req.params.trackId) as
      | { event_id: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Track not found' });
      return;
    }
    db.prepare('DELETE FROM tracks WHERE id = ?').run(req.params.trackId);
    invalidateEventPlanCache(db, existing.event_id);
    res.json({ deleted: true });
  });

  // SPEAKERS
  router.get('/events/:id/speakers', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const speakers = (
      db.prepare('SELECT * FROM speakers WHERE event_id = ?').all(req.params.id) as Array<Record<string, unknown>>
    ).map((s) => ({
      ...s,
      expertise_json: safeJsonParse<string[]>(s.expertise_json, []),
      availability_json: safeJsonParse(s.availability_json, {}),
    }));
    res.json({ speakers });
  });

  router.post('/events/:id/speakers', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120),
          designation: z.string().max(120).default('Speaker'),
          organization: z.string().max(160).default('Independent'),
          biography: z.string().max(3000).default(''),
          email: z.string().email().max(200).or(z.string().min(3).max(200)),
          role_type: z.enum(['Keynote', 'Guest', 'Panelist', 'Workshop Instructor']).default('Guest'),
          expertise_json: z.array(z.string().max(80)).max(20).default([]),
          preferred_duration: z.number().int().min(15).max(240).default(45),
          confirmation_status: z.enum(['Invited', 'Pending', 'Confirmed', 'Declined']).default('Invited'),
        })
        .strict();
      const b = schema.parse(req.body);
      const id = uid('spk');
      db.prepare(
        `INSERT INTO speakers (
          id, event_id, name, designation, organization, biography, email,
          role_type, expertise_json, availability_json, preferred_duration,
          travel_requirements, accommodation_requirements, confirmation_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?)`
      ).run(
        id,
        req.params.id,
        b.name,
        b.designation,
        b.organization,
        b.biography,
        b.email,
        b.role_type,
        JSON.stringify(b.expertise_json),
        JSON.stringify({ days: [], start_time: '09:00', end_time: '18:00' }),
        b.preferred_duration,
        b.confirmation_status
      );
      invalidateEventPlanCache(db, req.params.id);
      const created = db.prepare('SELECT * FROM speakers WHERE id = ?').get(id) as Record<string, unknown>;
      res.status(201).json({
        ...created,
        expertise_json: safeJsonParse<string[]>(created.expertise_json, []),
        availability_json: safeJsonParse(created.availability_json, {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/speakers/:speakerId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM speakers WHERE id = ?').get(req.params.speakerId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Speaker not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120).optional(),
          designation: z.string().max(120).optional(),
          organization: z.string().max(160).optional(),
          email: z.string().max(200).optional(),
          role_type: z.enum(['Keynote', 'Guest', 'Panelist', 'Workshop Instructor']).optional(),
          confirmation_status: z.enum(['Invited', 'Pending', 'Confirmed', 'Declined']).optional(),
          preferred_duration: z.number().int().min(15).max(240).optional(),
        })
        .strict();
      const b = schema.parse(req.body);
      db.prepare(
        `UPDATE speakers SET
          name = COALESCE(?, name),
          designation = COALESCE(?, designation),
          organization = COALESCE(?, organization),
          email = COALESCE(?, email),
          role_type = COALESCE(?, role_type),
          confirmation_status = COALESCE(?, confirmation_status),
          preferred_duration = COALESCE(?, preferred_duration)
        WHERE id = ?`
      ).run(
        b.name ?? null,
        b.designation ?? null,
        b.organization ?? null,
        b.email ?? null,
        b.role_type ?? null,
        b.confirmation_status ?? null,
        b.preferred_duration ?? null,
        req.params.speakerId
      );
      invalidateEventPlanCache(db, existing.event_id);
      const updated = db.prepare('SELECT * FROM speakers WHERE id = ?').get(req.params.speakerId) as Record<
        string,
        unknown
      >;
      res.json({
        ...updated,
        expertise_json: safeJsonParse<string[]>(updated.expertise_json, []),
        availability_json: safeJsonParse(updated.availability_json, {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/speakers/:speakerId', (req, res) => {
    const existing = db.prepare('SELECT event_id FROM speakers WHERE id = ?').get(req.params.speakerId) as
      | { event_id: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Speaker not found' });
      return;
    }
    db.prepare('DELETE FROM speakers WHERE id = ?').run(req.params.speakerId);
    invalidateEventPlanCache(db, existing.event_id);
    res.json({ deleted: true });
  });

  // SESSIONS
  router.get('/events/:id/sessions', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const sessions = db.prepare('SELECT * FROM sessions WHERE event_id = ? ORDER BY start_time ASC').all(req.params.id);
    res.json({ sessions });
  });

  router.post('/events/:id/sessions', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          title: z.string().min(2).max(180),
          description: z.string().max(2000).default(''),
          track_id: z.string().nullable().default(null),
          speaker_id: z.string().nullable().default(null),
          room_id: z.string().nullable().default(null),
          session_type: z.string().max(80).default('Technical Talk'),
          start_time: z.string().min(8).max(40),
          end_time: z.string().min(8).max(40),
          expected_attendees: z.number().int().min(0).max(200000).default(100),
        })
        .strict();
      const b = schema.parse(req.body);
      const id = uid('ses');
      db.prepare(
        `INSERT INTO sessions (id, event_id, track_id, speaker_id, room_id, title, description, session_type, start_time, end_time, expected_attendees, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scheduled')`
      ).run(
        id,
        req.params.id,
        b.track_id,
        b.speaker_id,
        b.room_id,
        b.title,
        b.description,
        b.session_type,
        b.start_time,
        b.end_time,
        b.expected_attendees
      );

      invalidateEventPlanCache(db, req.params.id);
      const snapshot = loadEventSnapshotForValidation(db, req.params.id)!;
      const validation = runDeterministicValidation(snapshot);
      res.status(201).json({ session: db.prepare('SELECT * FROM sessions WHERE id = ?').get(id), validation });
    } catch (err) {
      next(err);
    }
  });

  router.put('/sessions/:sessionId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM sessions WHERE id = ?').get(req.params.sessionId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }
      const schema = z
        .object({
          title: z.string().min(2).max(180).optional(),
          description: z.string().max(2000).optional(),
          track_id: z.string().nullable().optional(),
          speaker_id: z.string().nullable().optional(),
          room_id: z.string().nullable().optional(),
          session_type: z.string().max(80).optional(),
          start_time: z.string().min(8).max(40).optional(),
          end_time: z.string().min(8).max(40).optional(),
          expected_attendees: z.number().int().min(0).max(200000).optional(),
          status: z.enum(['Scheduled', 'Draft', 'Conflict', 'Cancelled']).optional(),
        })
        .strict();
      const b = schema.parse(req.body);
      db.prepare(
        `UPDATE sessions SET
          title = COALESCE(?, title),
          description = COALESCE(?, description),
          track_id = CASE WHEN ? THEN ? ELSE track_id END,
          speaker_id = CASE WHEN ? THEN ? ELSE speaker_id END,
          room_id = CASE WHEN ? THEN ? ELSE room_id END,
          session_type = COALESCE(?, session_type),
          start_time = COALESCE(?, start_time),
          end_time = COALESCE(?, end_time),
          expected_attendees = COALESCE(?, expected_attendees),
          status = COALESCE(?, status)
        WHERE id = ?`
      ).run(
        b.title ?? null,
        b.description ?? null,
        b.track_id !== undefined ? 1 : 0,
        b.track_id ?? null,
        b.speaker_id !== undefined ? 1 : 0,
        b.speaker_id ?? null,
        b.room_id !== undefined ? 1 : 0,
        b.room_id ?? null,
        b.session_type ?? null,
        b.start_time ?? null,
        b.end_time ?? null,
        b.expected_attendees ?? null,
        b.status ?? null,
        req.params.sessionId
      );

      invalidateEventPlanCache(db, existing.event_id);
      const snapshot = loadEventSnapshotForValidation(db, existing.event_id)!;
      const validation = runDeterministicValidation(snapshot);
      db.prepare(`UPDATE events SET validation_status = ?, updated_at = ? WHERE id = ?`).run(
        validation.decision,
        new Date().toISOString(),
        existing.event_id
      );

      res.json({ session: db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.params.sessionId), validation });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/sessions/:sessionId', (req, res) => {
    const existing = db.prepare('SELECT event_id FROM sessions WHERE id = ?').get(req.params.sessionId) as
      | { event_id: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    db.prepare('DELETE FROM sessions WHERE id = ?').run(req.params.sessionId);
    invalidateEventPlanCache(db, existing.event_id);
    res.json({ deleted: true });
  });

  router.post('/events/:id/sessions/validate', (req, res) => {
    const snapshot = loadEventSnapshotForValidation(db, req.params.id);
    if (!snapshot) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    res.json(runDeterministicValidation(snapshot));
  });

  // ROOMS
  router.get('/events/:id/rooms', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const rooms = (
      db.prepare('SELECT * FROM rooms WHERE event_id = ?').all(req.params.id) as Array<Record<string, unknown>>
    ).map((r) => ({
      ...r,
      equipment_json: safeJsonParse<string[]>(r.equipment_json, []),
      accessibility_json: safeJsonParse<string[]>(r.accessibility_json, []),
      availability_json: safeJsonParse(r.availability_json, {}),
    }));
    res.json({ rooms });
  });

  router.post('/events/:id/rooms', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120),
          room_type: z.enum([
            'Auditorium',
            'Conference Room',
            'Workshop Room',
            'Breakout Room',
            'Virtual Stage',
            'Networking Lounge',
          ]),
          capacity: z.number().int().min(1).max(250000),
          equipment_json: z.array(z.string().max(80)).max(30).default(['Projector', 'Microphone']),
          accessibility_json: z.array(z.string().max(80)).max(30).default(['Step-free access']),
        })
        .strict();
      const b = schema.parse(req.body);
      const id = uid('rm');
      db.prepare(
        `INSERT INTO rooms (id, event_id, name, room_type, capacity, equipment_json, accessibility_json, availability_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        req.params.id,
        b.name,
        b.room_type,
        b.capacity,
        JSON.stringify(b.equipment_json),
        JSON.stringify(b.accessibility_json),
        JSON.stringify({ start_time: '08:00', end_time: '19:00', available_days: [] })
      );
      invalidateEventPlanCache(db, req.params.id);
      const created = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id) as Record<string, unknown>;
      res.status(201).json({
        ...created,
        equipment_json: safeJsonParse<string[]>(created.equipment_json, []),
        accessibility_json: safeJsonParse<string[]>(created.accessibility_json, []),
        availability_json: safeJsonParse(created.availability_json, {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/rooms/:roomId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM rooms WHERE id = ?').get(req.params.roomId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Room not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120).optional(),
          room_type: z.string().max(80).optional(),
          capacity: z.number().int().min(1).max(250000).optional(),
          equipment_json: z.array(z.string().max(80)).max(30).optional(),
        })
        .strict();
      const b = schema.parse(req.body);
      db.prepare(
        `UPDATE rooms SET
          name = COALESCE(?, name),
          room_type = COALESCE(?, room_type),
          capacity = COALESCE(?, capacity),
          equipment_json = COALESCE(?, equipment_json)
        WHERE id = ?`
      ).run(
        b.name ?? null,
        b.room_type ?? null,
        b.capacity ?? null,
        b.equipment_json ? JSON.stringify(b.equipment_json) : null,
        req.params.roomId
      );
      invalidateEventPlanCache(db, existing.event_id);
      const updated = db.prepare('SELECT * FROM rooms WHERE id = ?').get(req.params.roomId) as Record<string, unknown>;
      res.json({
        ...updated,
        equipment_json: safeJsonParse<string[]>(updated.equipment_json, []),
        accessibility_json: safeJsonParse<string[]>(updated.accessibility_json, []),
        availability_json: safeJsonParse(updated.availability_json, {}),
      });
    } catch (err) {
      next(err);
    }
  });

  // WORKSHOPS
  router.get('/events/:id/workshops', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const workshops = db.prepare('SELECT * FROM workshops WHERE event_id = ? ORDER BY start_time ASC').all(req.params.id);
    res.json({ workshops });
  });

  router.post('/events/:id/workshops', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          title: z.string().min(2).max(160),
          description: z.string().max(2000).default(''),
          topic: z.string().max(120).default('Technical Lab'),
          instructor_id: z.string().nullable().default(null),
          room_id: z.string().nullable().default(null),
          track_id: z.string().nullable().default(null),
          start_time: z.string().min(8).max(40),
          end_time: z.string().min(8).max(40),
          capacity: z.number().int().min(1).max(10000).default(50),
          required_materials: z.string().max(400).default('Laptop'),
          prerequisites: z.string().max(400).default('None'),
        })
        .strict();
      const b = schema.parse(req.body);
      const id = uid('wsh');
      db.prepare(
        `INSERT INTO workshops (id, event_id, title, description, topic, instructor_id, room_id, track_id, start_time, end_time, capacity, registered_count, required_materials, prerequisites)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        id,
        req.params.id,
        b.title,
        b.description,
        b.topic,
        b.instructor_id,
        b.room_id,
        b.track_id,
        b.start_time,
        b.end_time,
        b.capacity,
        b.required_materials,
        b.prerequisites
      );

      invalidateEventPlanCache(db, req.params.id);
      const snapshot = loadEventSnapshotForValidation(db, req.params.id)!;
      res.status(201).json({
        workshop: db.prepare('SELECT * FROM workshops WHERE id = ?').get(id),
        validation: runDeterministicValidation(snapshot),
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/workshops/:workshopId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM workshops WHERE id = ?').get(req.params.workshopId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Workshop not found' });
        return;
      }
      const schema = z
        .object({
          title: z.string().min(2).max(160).optional(),
          instructor_id: z.string().nullable().optional(),
          room_id: z.string().nullable().optional(),
          start_time: z.string().min(8).max(40).optional(),
          end_time: z.string().min(8).max(40).optional(),
          capacity: z.number().int().min(1).max(10000).optional(),
        })
        .strict();
      const b = schema.parse(req.body);
      db.prepare(
        `UPDATE workshops SET
          title = COALESCE(?, title),
          instructor_id = CASE WHEN ? THEN ? ELSE instructor_id END,
          room_id = CASE WHEN ? THEN ? ELSE room_id END,
          start_time = COALESCE(?, start_time),
          end_time = COALESCE(?, end_time),
          capacity = COALESCE(?, capacity)
        WHERE id = ?`
      ).run(
        b.title ?? null,
        b.instructor_id !== undefined ? 1 : 0,
        b.instructor_id ?? null,
        b.room_id !== undefined ? 1 : 0,
        b.room_id ?? null,
        b.start_time ?? null,
        b.end_time ?? null,
        b.capacity ?? null,
        req.params.workshopId
      );
      invalidateEventPlanCache(db, existing.event_id);
      const snapshot = loadEventSnapshotForValidation(db, existing.event_id)!;
      res.json({
        workshop: db.prepare('SELECT * FROM workshops WHERE id = ?').get(req.params.workshopId),
        validation: runDeterministicValidation(snapshot),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
