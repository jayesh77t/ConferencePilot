import type Database from 'better-sqlite3';
import { Router, type Response } from 'express';
import { buildCsv, getFullConferencePlan } from '../services/eventRepository.ts';

function sendCsvDownload(res: Response, filename: string, csv: string): void {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(csv);
}

export function createExportRouter(db: Database.Database): Router {
  const router = Router();

  router.get('/events/:id/export/schedule.csv', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const trkMap = new Map(plan.tracks.map((t) => [t.id, t.name]));
    const spkMap = new Map(plan.speakers.map((s) => [s.id, s.name]));
    const rmMap = new Map(plan.rooms.map((r) => [r.id, r.name]));

    const csv = buildCsv(
      ['Session ID', 'Title', 'Type', 'Track', 'Speaker', 'Room', 'Start Time', 'End Time', 'Expected Attendees', 'Status'],
      plan.sessions.map((s) => [
        s.id,
        s.title,
        s.session_type,
        s.track_id ? trkMap.get(s.track_id) ?? '' : 'Plenary',
        s.speaker_id ? spkMap.get(s.speaker_id) ?? '' : 'Unassigned',
        s.room_id ? rmMap.get(s.room_id) ?? '' : 'Unassigned',
        s.start_time,
        s.end_time,
        s.expected_attendees,
        s.status,
      ])
    );
    sendCsvDownload(res, 'conference-schedule.csv', csv);
  });

  router.get('/events/:id/export/speakers.csv', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const csv = buildCsv(
      ['Speaker ID', 'Name', 'Designation', 'Organization', 'Email', 'Role', 'Status', 'Preferred Duration'],
      plan.speakers.map((s) => [
        s.id,
        s.name,
        s.designation,
        s.organization,
        s.email,
        s.role_type,
        s.confirmation_status,
        s.preferred_duration,
      ])
    );
    sendCsvDownload(res, 'conference-speakers.csv', csv);
  });

  router.get('/events/:id/export/budget.csv', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const csv = buildCsv(
      ['Category', 'Department', 'Estimated', 'Actual', 'Description'],
      plan.budgetAllocations.map((b) => [b.category, b.department, b.estimated_amount, b.actual_amount, b.description])
    );
    sendCsvDownload(res, 'conference-budget.csv', csv);
  });

  router.get('/events/:id/export/attendees.csv', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const csv = buildCsv(
      ['ID', 'Name', 'Email', 'Category', 'Registration Status', 'Check-in Status', 'Ticket Type', 'Record Type'],
      plan.attendees.map((a) => [
        a.id,
        a.name,
        a.email,
        a.category,
        a.registration_status,
        a.check_in_status,
        a.ticket_type,
        a.is_demo ? 'Demo' : 'Live',
      ])
    );
    sendCsvDownload(res, 'conference-attendees.csv', csv);
  });

  router.get('/events/:id/export/tasks.csv', (req, res) => {
    const plan = getFullConferencePlan(db, req.params.id);
    if (!plan) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const csv = buildCsv(
      ['Task ID', 'Title', 'Department', 'Assigned Role', 'Priority', 'Status', 'Due Date'],
      plan.tasks.map((t) => [t.id, t.title, t.department, t.assigned_role, t.priority, t.status, t.due_date])
    );
    sendCsvDownload(res, 'conference-tasks.csv', csv);
  });

  return router;
}
