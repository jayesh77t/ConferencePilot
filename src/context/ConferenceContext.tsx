import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, type ProviderStatusResponse, type ToolMetadataItem } from '../services/api';
import type { AgentMission, ConferenceEvent, CurrencyCode, FullConferencePlan } from '../shared/types';
import { type ToastMessage, useToast } from './ToastContext';

interface ConferenceContextValue {
  events: ConferenceEvent[];
  activeEventId: string;
  plan: FullConferencePlan | null;
  missions: AgentMission[];
  toolsCatalog: ToolMetadataItem[];
  missionBusy: boolean;
  loading: boolean;
  error: string | null;
  theme: 'dark' | 'light';
  currency: CurrencyCode;
  providerStatus: ProviderStatusResponse | null;
  setActiveEventId: (id: string) => void;
  toggleTheme: () => void;
  setTheme: (theme: 'dark' | 'light') => void;
  setCurrency: (currency: CurrencyCode) => void;
  refreshEvents: () => Promise<void>;
  refreshPlan: (eventId?: string, signal?: AbortSignal) => Promise<void>;
  refreshMissions: (eventId?: string, signal?: AbortSignal) => Promise<void>;
  launchAutonomousMission: (objective: string) => Promise<AgentMission | null>;
  approveMissionAction: (missionId: string, note?: string) => Promise<AgentMission | null>;
  rejectMissionAction: (missionId: string, note?: string) => Promise<AgentMission | null>;
  upsertLiveMission: (mission: AgentMission) => void;
  notify: (title: string, tone?: ToastMessage['tone']) => void;
}

const ConferenceContext = createContext<ConferenceContextValue | null>(null);

export const DEMO_EVENT_ID = 'evt_global_ai_summit_2027';

export function ConferenceProvider({ children }: { children: React.ReactNode }) {
  const { notify } = useToast();
  const [events, setEvents] = useState<ConferenceEvent[]>([]);
  const [activeEventId, setActiveEventId] = useState<string>(DEMO_EVENT_ID);
  const [plan, setPlan] = useState<FullConferencePlan | null>(null);
  const [missions, setMissions] = useState<AgentMission[]>([]);
  const [toolsCatalog, setToolsCatalog] = useState<ToolMetadataItem[]>([]);
  const [missionBusy, setMissionBusy] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [theme, setThemeState] = useState<'dark' | 'light'>('light');
  const [currency, setCurrency] = useState<CurrencyCode>('INR');
  const [providerStatus, setProviderStatus] = useState<ProviderStatusResponse | null>(null);

  const applyThemeToDom = useCallback((next: 'dark' | 'light') => {
    if (next === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme, applyThemeToDom]);

  const setTheme = useCallback((next: 'dark' | 'light') => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const refreshEvents = useCallback(async () => {
    const res = await api.listEvents();
    setEvents(res.events);
  }, []);

  const refreshMissions = useCallback(
    async (targetId?: string, signal?: AbortSignal) => {
      const id = targetId ?? activeEventId;
      if (!id) return;
      try {
        const res = await api.listMissions(id, signal);
        setMissions(res.missions);
        setToolsCatalog(res.tools);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Ignore transient mission fetch error on init
      }
    },
    [activeEventId]
  );

  const refreshPlan = useCallback(
    async (targetId?: string, signal?: AbortSignal) => {
      const id = targetId ?? activeEventId;
      if (!id) return;
      setLoading(true);
      setError(null);
      try {
        const data = await api.getEventPlan(id, signal);
        setPlan(data);
        setCurrency(data.event.currency || 'INR');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load conference plan');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [activeEventId]
  );

  const upsertLiveMission = useCallback((incoming: AgentMission) => {
    setMissions((prev) => {
      const idx = prev.findIndex((m) => m.id === incoming.id);
      if (idx === -1) return [incoming, ...prev];
      const next = [...prev];
      next[idx] = incoming;
      return next;
    });
  }, []);

  const launchAutonomousMission = useCallback(
    async (objective: string): Promise<AgentMission | null> => {
      if (!activeEventId || !objective.trim()) return null;
      setMissionBusy(true);
      try {
        const res = await api.launchMission(activeEventId, objective.trim());
        upsertLiveMission(res.mission);
        setPlan(res.plan);
        await refreshMissions(activeEventId);
        if (res.mission.status === 'Needs Approval') {
          notify('Mission paused: organizer approval required before guarded action.', 'warning');
        } else if (res.mission.status === 'Failed') {
          notify(res.mission.error_message || 'Mission failed during execution.', 'error');
        } else {
          notify(`Agents completed objective (${res.mission.complexity} path).`, 'success');
        }
        return res.mission;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to execute autonomous mission', 'error');
        return null;
      } finally {
        setMissionBusy(false);
      }
    },
    [activeEventId, notify, refreshMissions, upsertLiveMission]
  );

  const approveMissionAction = useCallback(
    async (missionId: string, note?: string): Promise<AgentMission | null> => {
      setMissionBusy(true);
      try {
        const res = await api.approveMission(missionId, note);
        upsertLiveMission(res.mission);
        setPlan(res.plan);
        await refreshMissions(activeEventId);
        notify('Approved action executed and database verified.', res.mission.status === 'Failed' ? 'error' : 'success');
        return res.mission;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Approval execution failed', 'error');
        return null;
      } finally {
        setMissionBusy(false);
      }
    },
    [activeEventId, notify, refreshMissions, upsertLiveMission]
  );

  const rejectMissionAction = useCallback(
    async (missionId: string, note?: string): Promise<AgentMission | null> => {
      setMissionBusy(true);
      try {
        const res = await api.rejectMission(missionId, note);
        upsertLiveMission(res.mission);
        setPlan(res.plan);
        await refreshMissions(activeEventId);
        notify('Guarded action rejected. Database left unchanged.', 'info');
        return res.mission;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Rejection failed', 'error');
        return null;
      } finally {
        setMissionBusy(false);
      }
    },
    [activeEventId, notify, refreshMissions, upsertLiveMission]
  );

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const [evRes, prov] = await Promise.all([
          api.listEvents(controller.signal),
          api.getProviderStatus(controller.signal),
        ]);
        setEvents(evRes.events);
        setProviderStatus(prov);
        const initialId =
          evRes.events.find((e) => e.id === DEMO_EVENT_ID)?.id ?? evRes.events[0]?.id ?? DEMO_EVENT_ID;
        setActiveEventId(initialId);
        const [full, missionData] = await Promise.all([
          api.getEventPlan(initialId, controller.signal),
          api.listMissions(initialId, controller.signal),
        ]);
        setPlan(full);
        setMissions(missionData.missions);
        setToolsCatalog(missionData.tools);
        setCurrency(full.event.currency || 'INR');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to initialize ConferencePilot AI');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!activeEventId) return;
    const controller = new AbortController();
    void refreshPlan(activeEventId, controller.signal);
    void refreshMissions(activeEventId, controller.signal);
    return () => controller.abort();
  }, [activeEventId, refreshPlan, refreshMissions]);

  const value = useMemo<ConferenceContextValue>(
    () => ({
      events,
      activeEventId,
      plan,
      missions,
      toolsCatalog,
      missionBusy,
      loading,
      error,
      theme,
      currency,
      providerStatus,
      setActiveEventId,
      toggleTheme,
      setTheme,
      setCurrency,
      refreshEvents,
      refreshPlan,
      refreshMissions,
      launchAutonomousMission,
      approveMissionAction,
      rejectMissionAction,
      upsertLiveMission,
      notify,
    }),
    [
      events,
      activeEventId,
      plan,
      missions,
      toolsCatalog,
      missionBusy,
      loading,
      error,
      theme,
      currency,
      providerStatus,
      toggleTheme,
      setTheme,
      refreshEvents,
      refreshPlan,
      refreshMissions,
      launchAutonomousMission,
      approveMissionAction,
      rejectMissionAction,
      upsertLiveMission,
      notify,
    ]
  );

  return <ConferenceContext.Provider value={value}>{children}</ConferenceContext.Provider>;
}

export function useConference() {
  const ctx = useContext(ConferenceContext);
  if (!ctx) throw new Error('useConference must be used inside ConferenceProvider');
  return ctx;
}
