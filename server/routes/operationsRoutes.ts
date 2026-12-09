import type Database from 'better-sqlite3';
import { Router } from 'express';
import { z } from 'zod';
import type { BudgetAllocation, Expense } from '../../src/shared/types.ts';
import { calculateBudgetSummary, validateBudgetAllocations } from '../services/budgetService.ts';
import {
  adjustCategoryCountOnStatusChange,
  reconcileEventRegistrationCategories,
} from '../services/registrationService.ts';
import { invalidateEventPlanCache, requireEventExists, safeJsonParse, uid } from '../utils/safeHelpers.ts';

export function createOperationsRouter(db: Database.Database): Router {
  const router = Router();

  // REGISTRATION & ATTENDEES
  router.get('/events/:id/attendees', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const attendees = (
      db
        .prepare('SELECT * FROM attendees WHERE event_id = ? ORDER BY created_at DESC')
        .all(req.params.id) as Array<Record<string, unknown>>
    ).map((a) => ({ ...a, is_demo: Boolean(a.is_demo) }));
    res.json({ attendees });
  });

  router.post('/events/:id/attendees', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          name: z.string().min(2).max(120),
          email: z.string().email().max(200),
          category: z.enum(['General', 'VIP', 'Student', 'Speaker', 'Sponsor', 'Media', 'Staff']).default('General'),
          ticket_type: z.string().max(80).default('Standard Pass'),
          is_demo: z.boolean().default(false),
        })
        .strict();
      const b = schema.parse(req.body);
      reconcileEventRegistrationCategories(db, req.params.id);
      const cat = db
        .prepare('SELECT * FROM registration_categories WHERE event_id = ? AND category_name = ?')
        .get(req.params.id, b.category) as { id: string; capacity: number; registered_count: number } | undefined;

      const regStatus = cat && cat.registered_count >= cat.capacity ? 'Waitlisted' : 'Confirmed';
      const id = uid('att');
      const now = new Date().toISOString();

      db.transaction(() => {
        db.prepare(
          `INSERT INTO attendees (id, event_id, name, email, category, registration_status, check_in_status, ticket_type, is_demo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Not Checked In', ?, ?, ?)`
        ).run(id, req.params.id, b.name, b.email, b.category, regStatus, b.ticket_type, b.is_demo ? 1 : 0, now);

        if (cat && regStatus === 'Confirmed') {
          db.prepare('UPDATE registration_categories SET registered_count = registered_count + 1 WHERE id = ?').run(cat.id);
        }
      })();

      invalidateEventPlanCache(db, req.params.id);
      const created = db.prepare('SELECT * FROM attendees WHERE id = ?').get(id) as Record<string, unknown>;
      res.status(201).json({ ...created, is_demo: Boolean(created.is_demo) });
    } catch (err) {
      next(err);
    }
  });

  router.put('/attendees/:attendeeId', (req, res, next) => {
    try {
      const schema = z
        .object({
          registration_status: z.enum(['Confirmed', 'Waitlisted', 'Cancelled']).optional(),
          check_in_status: z.enum(['Not Checked In', 'Checked In']).optional(),
        })
        .strict();
      const b = schema.parse(req.body);
      const existingAtt = db
        .prepare('SELECT event_id, category, registration_status FROM attendees WHERE id = ?')
        .get(req.params.attendeeId) as { event_id: string; category: string; registration_status: string } | undefined;
      if (!existingAtt) {
        res.status(404).json({ error: 'Attendee not found' });
        return;
      }

      db.transaction(() => {
        db.prepare(
          `UPDATE attendees SET
            registration_status = COALESCE(?, registration_status),
            check_in_status = COALESCE(?, check_in_status)
          WHERE id = ?`
        ).run(b.registration_status ?? null, b.check_in_status ?? null, req.params.attendeeId);

        if (b.registration_status) {
          adjustCategoryCountOnStatusChange(
            db,
            existingAtt.event_id,
            existingAtt.category,
            existingAtt.registration_status,
            b.registration_status
          );
        }
      })();

      invalidateEventPlanCache(db, existingAtt.event_id);
      const updated = db.prepare('SELECT * FROM attendees WHERE id = ?').get(req.params.attendeeId) as Record<
        string,
        unknown
      >;
      res.json({ ...updated, is_demo: Boolean(updated.is_demo) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/events/:id/registration/stats', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const categories = reconcileEventRegistrationCategories(db, req.params.id);
    const liveCount = (
      db.prepare('SELECT COUNT(*) as c FROM attendees WHERE event_id = ? AND is_demo = 0').get(req.params.id) as {
        c: number;
      }
    ).c;
    const demoCount = (
      db.prepare('SELECT COUNT(*) as c FROM attendees WHERE event_id = ? AND is_demo = 1').get(req.params.id) as {
        c: number;
      }
    ).c;
    res.json({ categories, liveAttendeeRecords: liveCount, demoAttendeeRecords: demoCount });
  });

  // BUDGET
  router.get('/events/:id/budget', (req, res) => {
    const ev = db.prepare('SELECT total_budget, currency FROM events WHERE id = ?').get(req.params.id) as
      | { total_budget: number; currency: string }
      | undefined;
    if (!ev) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const allocations = db
      .prepare('SELECT * FROM budget_allocations WHERE event_id = ?')
      .all(req.params.id) as BudgetAllocation[];
    const expenses = db
      .prepare('SELECT * FROM expenses WHERE event_id = ? ORDER BY expense_date DESC')
      .all(req.params.id) as Expense[];
    const summary = calculateBudgetSummary(ev.total_budget, allocations, expenses);
    const issues = validateBudgetAllocations(ev.total_budget, allocations);
    res.json({ totalBudget: ev.total_budget, currency: ev.currency, allocations, expenses, summary, issues });
  });

  router.put('/events/:id/budget', (req, res, next) => {
    try {
      const schema = z
        .object({
          allocations: z.array(
            z.object({
              id: z.string().max(80).optional(),
              category: z.string().min(1).max(120),
              department: z.string().max(120).default('Finance'),
              estimated_amount: z.number().min(0).max(1000000000),
              actual_amount: z.number().min(0).max(1000000000).default(0),
              description: z.string().max(500).default(''),
            })
          ),
        })
        .strict();
      const { allocations } = schema.parse(req.body);
      const ev = db.prepare('SELECT total_budget FROM events WHERE id = ?').get(req.params.id) as
        | { total_budget: number }
        | undefined;
      if (!ev) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }

      db.transaction(() => {
        db.prepare('DELETE FROM budget_allocations WHERE event_id = ?').run(req.params.id);
        const ins = db.prepare(
          `INSERT INTO budget_allocations (id, event_id, category, department, estimated_amount, actual_amount, description) VALUES (?, ?, ?, ?, ?, ?, ?)`
        );
        for (const a of allocations) {
          ins.run(a.id || uid('bdg'), req.params.id, a.category, a.department, a.estimated_amount, a.actual_amount, a.description);
        }
      })();

      invalidateEventPlanCache(db, req.params.id);
      const saved = db
        .prepare('SELECT * FROM budget_allocations WHERE event_id = ?')
        .all(req.params.id) as BudgetAllocation[];
      const summary = calculateBudgetSummary(ev.total_budget, saved);
      const issues = validateBudgetAllocations(ev.total_budget, saved);
      res.json({ allocations: saved, summary, issues });
    } catch (err) {
      next(err);
    }
  });

  router.post('/events/:id/budget/expenses', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          category: z.string().min(1).max(120),
          amount: z.number().min(0).max(1000000000),
          description: z.string().min(1).max(500),
          expense_date: z.string().min(4).max(40),
        })
        .strict();
      const b = schema.parse(req.body);
      const id = uid('exp');
      db.transaction(() => {
        db.prepare(
          `INSERT INTO expenses (id, event_id, category, amount, description, expense_date) VALUES (?, ?, ?, ?, ?, ?)`
        ).run(id, req.params.id, b.category, b.amount, b.description, b.expense_date);
        db.prepare(`UPDATE budget_allocations SET actual_amount = actual_amount + ? WHERE event_id = ? AND category = ?`).run(
          b.amount,
          req.params.id,
          b.category
        );
      })();
      invalidateEventPlanCache(db, req.params.id);
      res.status(201).json(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id));
    } catch (err) {
      next(err);
    }
  });

  router.post('/events/:id/budget/recalculate', (req, res) => {
    const ev = db.prepare('SELECT total_budget FROM events WHERE id = ?').get(req.params.id) as
      | { total_budget: number }
      | undefined;
    if (!ev) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const allocations = db
      .prepare('SELECT * FROM budget_allocations WHERE event_id = ?')
      .all(req.params.id) as BudgetAllocation[];
    const expenses = db.prepare('SELECT * FROM expenses WHERE event_id = ?').all(req.params.id) as Expense[];
    res.json({
      summary: calculateBudgetSummary(ev.total_budget, allocations, expenses),
      issues: validateBudgetAllocations(ev.total_budget, allocations),
    });
  });

  // TASKS
  router.get('/events/:id/tasks', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const tasks = (
      db.prepare('SELECT * FROM tasks WHERE event_id = ? ORDER BY due_date ASC').all(req.params.id) as Array<
        Record<string, unknown>
      >
    ).map((t) => ({
      ...t,
      dependencies_json: safeJsonParse<string[]>(t.dependencies_json, []),
    }));
    res.json({ tasks });
  });

  router.post('/events/:id/tasks', (req, res, next) => {
    try {
      if (!requireEventExists(db, req.params.id)) {
        res.status(404).json({ error: 'Conference not found' });
        return;
      }
      const schema = z
        .object({
          title: z.string().min(2).max(160),
          description: z.string().max(1000).default(''),
          department: z.string().max(80).default('Venue'),
          assigned_role: z.string().max(80).default('Coordinator'),
          priority: z.enum(['Critical', 'High', 'Medium', 'Low']).default('Medium'),
          status: z.enum(['Not Started', 'In Progress', 'Completed', 'Blocked']).default('Not Started'),
          due_date: z.string().min(4).max(40),
          notes: z.string().max(1000).default(''),
        })
        .strict();
      const b = schema.parse(req.body);
      const id = uid('tsk');
      db.prepare(
        `INSERT INTO tasks (id, event_id, title, description, department, assigned_role, priority, status, due_date, dependencies_json, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`
      ).run(id, req.params.id, b.title, b.description, b.department, b.assigned_role, b.priority, b.status, b.due_date, b.notes);
      invalidateEventPlanCache(db, req.params.id);
      res.status(201).json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
    } catch (err) {
      next(err);
    }
  });

  router.put('/tasks/:taskId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM tasks WHERE id = ?').get(req.params.taskId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }
      const schema = z
        .object({
          status: z.enum(['Not Started', 'In Progress', 'Completed', 'Blocked']).optional(),
          priority: z.enum(['Critical', 'High', 'Medium', 'Low']).optional(),
          notes: z.string().max(1000).optional(),
        })
        .strict();
      const b = schema.parse(req.body);
      db.prepare(
        `UPDATE tasks SET
          status = COALESCE(?, status),
          priority = COALESCE(?, priority),
          notes = COALESCE(?, notes)
        WHERE id = ?`
      ).run(b.status ?? null, b.priority ?? null, b.notes ?? null, req.params.taskId);
      invalidateEventPlanCache(db, existing.event_id);
      res.json(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.taskId));
    } catch (err) {
      next(err);
    }
  });

  // RISKS
  router.get('/events/:id/risks', (req, res) => {
    if (!requireEventExists(db, req.params.id)) {
      res.status(404).json({ error: 'Conference not found' });
      return;
    }
    const risks = db.prepare('SELECT * FROM risks WHERE event_id = ? ORDER BY created_at DESC').all(req.params.id);
    res.json({ risks });
  });

  router.put('/risks/:riskId', (req, res, next) => {
    try {
      const existing = db.prepare('SELECT event_id FROM risks WHERE id = ?').get(req.params.riskId) as
        | { event_id: string }
        | undefined;
      if (!existing) {
        res.status(404).json({ error: 'Risk not found' });
        return;
      }
      const schema = z
        .object({
          status: z.enum(['Open', 'Resolved', 'Acknowledged']),
        })
        .strict();
      const b = schema.parse(req.body);
      db.prepare('UPDATE risks SET status = ? WHERE id = ?').run(b.status, req.params.riskId);
      invalidateEventPlanCache(db, existing.event_id);
      res.json(db.prepare('SELECT * FROM risks WHERE id = ?').get(req.params.riskId));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
