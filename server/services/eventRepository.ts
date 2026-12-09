import type Database from 'better-sqlite3';
import type {
  AgentMessage,
  AgentRecord,
  AgentRun,
  Attendee,
  Expense,
  FullConferencePlan,
  Revision,
  Risk,
} from '../../src/shared/types.ts';
import { getCachedPlan, safeJsonParse, setCachedPlan } from '../utils/safeHelpers.ts';
import { calculateBudgetSummary } from './budgetService.ts';
import { loadEventSnapshotForValidation, runDeterministicValidation } from './validationService.ts';

export function getFullConferencePlan(
  db: Database.Database,
  eventId: string,
  options?: { bypassCache?: boolean }
): FullConferencePlan | null {
  if (!options?.bypassCache) {
    const cached = getCachedPlan(db, eventId);
    if (cached) return cached;
  }

  const snapshot = loadEventSnapshotForValidation(db, eventId);
  if (!snapshot) return null;

  const validation = runDeterministicValidation(snapshot);
  const attendees = (
    db.prepare('SELECT * FROM attendees WHERE event_id = ? ORDER BY created_at DESC').all(eventId) as Array<
      Record<string, unknown>
    >
  ).map((a) => ({
    ...a,
    is_demo: Boolean(a.is_demo),
  })) as Attendee[];

  const expenses = db.prepare('SELECT * FROM expenses WHERE event_id = ? ORDER BY expense_date DESC').all(eventId) as Expense[];
  const budgetSummary = calculateBudgetSummary(snapshot.event.total_budget, snapshot.budgetAllocations, expenses);

  const tasks = (
    db.prepare('SELECT * FROM tasks WHERE event_id = ? ORDER BY due_date ASC').all(eventId) as Array<
      Record<string, unknown>
    >
  ).map((t) => ({
    ...t,
    dependencies_json: safeJsonParse<string[]>(t.dependencies_json, []),
  })) as FullConferencePlan['tasks'];

  const risks = db.prepare('SELECT * FROM risks WHERE event_id = ? ORDER BY created_at DESC').all(eventId) as Risk[];
  const agents = db.prepare('SELECT * FROM agents WHERE event_id = ?').all(eventId) as AgentRecord[];
  const agentRuns = (
    db.prepare('SELECT * FROM agent_runs WHERE event_id = ? ORDER BY created_at ASC').all(eventId) as Array<
      Record<string, unknown>
    >
  ).map((r) => ({
    ...r,
    input_json: safeJsonParse<Record<string, unknown>>(r.input_json, {}),
    output_json: safeJsonParse<Record<string, unknown>>(r.output_json, {}),
  })) as AgentRun[];

  const agentMessages = (
    db.prepare('SELECT * FROM agent_messages WHERE event_id = ? ORDER BY created_at ASC').all(eventId) as Array<
      Record<string, unknown>
    >
  ).map((m) => ({
    ...m,
    message_json: safeJsonParse<AgentMessage['message_json']>(m.message_json, { summary: '' }),
  })) as AgentMessage[];

  const revisions = (
    db.prepare('SELECT * FROM revisions WHERE event_id = ? ORDER BY revision_number DESC').all(eventId) as Array<
      Record<string, unknown>
    >
  ).map((rev) => ({
    ...rev,
    previous_value_json: safeJsonParse<Record<string, unknown>>(rev.previous_value_json, {}),
    new_value_json: safeJsonParse<Record<string, unknown>>(rev.new_value_json, {}),
  })) as Revision[];

  const plan: FullConferencePlan = {
    event: snapshot.event,
    tracks: snapshot.tracks,
    speakers: snapshot.speakers,
    rooms: snapshot.rooms,
    sessions: snapshot.sessions,
    workshops: snapshot.workshops,
    attendees,
    registrationCategories: snapshot.registrationCategories,
    budgetAllocations: snapshot.budgetAllocations,
    expenses,
    budgetSummary,
    tasks,
    risks,
    agents,
    agentRuns,
    agentMessages,
    revisions,
    validation,
  };

  setCachedPlan(db, eventId, plan);
  return plan;
}

export function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}
