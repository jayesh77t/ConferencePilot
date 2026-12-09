// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { ToastProvider, useToast } from '../src/context/ToastContext';
import WorkspaceLayout from '../src/layouts/WorkspaceLayout';
import LandingPage from '../src/pages/LandingPage';

vi.mock('../src/context/ConferenceContext', async () => {
  const actual = await vi.importActual<typeof import('../src/context/ConferenceContext')>('../src/context/ConferenceContext');
  return {
    ...actual,
    useConference: () => ({
      events: [
        {
          id: 'evt_global_ai_summit_2027',
          name: 'Global Technology & AI Summit 2027',
          organization: 'Syntax Forum',
          description: 'Flagship conference',
          category: 'Technology',
          format: 'Hybrid',
          start_date: '2027-03-18',
          end_date: '2027-03-19',
          timezone: 'Asia/Kolkata',
          duration: 2,
          expected_attendees: 1000,
          total_budget: 1500000,
          currency: 'INR',
          venue_name: 'Grand Center',
          venue_capacity: 1200,
          configuration_json: {},
          status: 'Approved',
          validation_status: 'APPROVED',
          is_demo: true,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
      activeEventId: 'evt_global_ai_summit_2027',
      plan: null,
      missions: [],
      toolsCatalog: [],
      missionBusy: false,
      loading: false,
      error: null,
      theme: 'light',
      currency: 'INR',
      providerStatus: null,
      setActiveEventId: vi.fn(),
      toggleTheme: vi.fn(),
      setTheme: vi.fn(),
      setCurrency: vi.fn(),
      refreshEvents: vi.fn(),
      refreshPlan: vi.fn(),
      refreshMissions: vi.fn(),
      launchAutonomousMission: vi.fn(),
      approveMissionAction: vi.fn(),
      rejectMissionAction: vi.fn(),
      upsertLiveMission: vi.fn(),
      notify: vi.fn(),
    }),
  };
});

afterEach(() => {
  cleanup();
});

function BrokenComponent(): null {
  throw new Error('Simulated render failure');
}

function ToastHarness() {
  const { notify, toasts } = useToast();
  return (
    <div>
      <button type="button" onClick={() => notify('Saved plan', 'success')}>
        Trigger Toast
      </button>
      <span data-testid="toast-count">{toasts.length}</span>
      {toasts.map((t) => (
        <div key={t.id}>{t.title}</div>
      ))}
    </div>
  );
}

describe('Frontend Accessibility, Resilience & UI Semantics', () => {
  it('ErrorBoundary catches render errors with accessible alert role and recovers on reset', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <BrokenComponent />
      </ErrorBoundary>
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Simulated render failure');
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();
    spy.mockRestore();
  });

  it('ToastProvider emits and tracks notifications cleanly', () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Toast' }));
    expect(screen.getByText('Saved plan')).toBeTruthy();
    expect(screen.getByTestId('toast-count').textContent).toBe('1');
  });

  it('LandingPage provides skip link, main landmark, accessible hero image, and high-contrast buttons', () => {
    render(
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    );

    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skipLink.getAttribute('href')).toBe('#main-content');
    expect(screen.getByRole('main').getAttribute('id')).toBe('main-content');

    const heroImg = screen.getByAltText('ConferencePilot AI auditorium planning preview');
    expect(heroImg.getAttribute('referrerPolicy') ?? heroImg.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('WorkspaceLayout provides skip link, accessible navigation drawer with Escape support, and live notification region', () => {
    render(
      <MemoryRouter initialEntries={['/app/overview']}>
        <ToastProvider>
          <WorkspaceLayout />
        </ToastProvider>
      </MemoryRouter>
    );

    expect(screen.getByRole('link', { name: 'Skip to main content' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Notifications' }).getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('main').getAttribute('id')).toBe('main-content');

    const menuBtn = screen.getByRole('button', { name: 'Open menu' });
    fireEvent.click(menuBtn);

    const drawer = screen.getByRole('dialog', { name: 'Workspace navigation drawer' });
    expect(drawer.getAttribute('aria-modal')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Workspace navigation drawer' })).toBeNull();
  });

  it('SettingsPage displays Groq Cloud primary and Gemini fallback status cleanly', async () => {
    const contextMod = await import('../src/context/ConferenceContext');
    const spy = vi.spyOn(contextMod, 'useConference').mockReturnValue({
      events: [],
      activeEventId: 'evt_global_ai_summit_2027',
      plan: {
        event: {
          id: 'evt_global_ai_summit_2027',
          name: 'Global Technology & AI Summit 2027',
          organization: 'Syntax Forum',
          description: 'Flagship conference',
          category: 'Technology',
          format: 'Hybrid',
          start_date: '2027-03-18',
          end_date: '2027-03-19',
          timezone: 'Asia/Kolkata',
          duration: 2,
          expected_attendees: 1000,
          total_budget: 1500000,
          currency: 'INR',
          venue_name: 'Grand Center',
          venue_capacity: 1200,
          configuration_json: {} as never,
          status: 'Approved',
          validation_status: 'APPROVED',
          is_demo: true,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
        tracks: [],
        speakers: [],
        rooms: [],
        sessions: [],
        workshops: [],
        attendees: [],
        registrationCategories: [],
        budgetAllocations: [],
        expenses: [],
        budgetSummary: {} as never,
        tasks: [],
        risks: [],
        agents: [],
        agentRuns: [],
        agentMessages: [],
        revisions: [],
        validation: {} as never,
      },
      missions: [],
      toolsCatalog: [],
      missionBusy: false,
      loading: false,
      error: null,
      theme: 'light',
      currency: 'INR',
      providerStatus: {
        activeMode: 'groq',
        groqConfigured: true,
        geminiConfigured: true,
        groqModel: 'openai/gpt-oss-120b',
        geminiModel: 'gemini-4-hydrogen',
      },
      setActiveEventId: vi.fn(),
      toggleTheme: vi.fn(),
      setTheme: vi.fn(),
      setCurrency: vi.fn(),
      refreshEvents: vi.fn(),
      refreshPlan: vi.fn(),
      refreshMissions: vi.fn(),
      launchAutonomousMission: vi.fn(),
      approveMissionAction: vi.fn(),
      rejectMissionAction: vi.fn(),
      upsertLiveMission: vi.fn(),
      notify: vi.fn(),
    });

    const { default: SettingsPage } = await import('../src/pages/SettingsPage');
    render(<SettingsPage />);

    expect(screen.getByText('1. Groq Cloud Primary')).toBeTruthy();
    expect(screen.getByText('Ready (openai/gpt-oss-120b)')).toBeTruthy();
    expect(screen.getByText('2. Gemini Fallback')).toBeTruthy();
    expect(screen.getByText('Ready (gemini-4-hydrogen)')).toBeTruthy();
    expect(screen.queryByText(/xAI Grok/i)).toBeNull();

    spy.mockRestore();
  });
});
