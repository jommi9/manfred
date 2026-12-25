import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { ProjectAgentActivity, ProjectState } from "../shared/contracts.js";
import { streamProjectActivity } from "./api.js";

/** What a project's card says its agents are doing. Stalled when none of those running has shown a sign of work for a while. */
export type ProjectAgentStatus = ProjectAgentActivity["status"] | "stalled";
type ProjectActivity = ReadonlyMap<string, ProjectAgentStatus>;

function agentStatus({ status, activeCount, stalled }: ProjectAgentActivity): ProjectAgentStatus {
  return status === "running" && stalled?.length && stalled.length === activeCount ? "stalled" : status;
}

/** Follow activity for all project cards together over one stream. */
export function useProjectActivity(enabled: boolean, setProjects?: Dispatch<SetStateAction<ProjectState[]>>): ProjectActivity {
  const [activity, setActivity] = useState<ProjectActivity>(() => new Map());

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void streamProjectActivity(controller.signal, ({ activity: reported, names }) => {
      const current = reported.map((item) => ({ projectId: item.projectId, status: agentStatus(item) }));
      setActivity((previous) => (
        previous.size === current.length && current.every(({ projectId, status }) => previous.get(projectId) === status)
          ? previous : new Map(current.map(({ projectId, status }) => [projectId, status]))
      ));
      if (!setProjects) return;
      const latest = new Map(names.map((project) => [project.id, project]));
      setProjects((previous) => {
        let changed = false;
        const next = previous.map((project) => {
          const named = latest.get(project.id);
          if (project.nameSource !== "default" || !named?.nameSource || named.nameSource === "default") return project;
          changed = true;
          return { ...project, name: named.name, nameSource: named.nameSource };
        });
        return changed ? next : previous;
      });
    });
    return () => controller.abort();
  }, [enabled, setProjects]);

  return activity;
}

export interface RunningConversations {
  /** Conversations running or cancelling. */
  running: ReadonlySet<string>;
  /** Those that have shown no sign of work for a while, with when they last did (epoch milliseconds). */
  stalled: ReadonlyMap<string, number>;
}

const NONE_RUNNING: RunningConversations = { running: new Set(), stalled: new Map() };

/** Tracks the currently running conversations of one project. */
export function useProjectRunningConversations(projectId: string, enabled: boolean): RunningConversations {
  const [conversations, setConversations] = useState(NONE_RUNNING);

  useEffect(() => {
    if (!enabled) {
      setConversations(NONE_RUNNING);
      return;
    }
    const controller = new AbortController();
    void streamProjectActivity(controller.signal, ({ activity }) => {
      const entry = activity.find((item) => item.projectId === projectId);
      const ids = entry?.conversationIds ?? [];
      const stalled = entry?.stalled ?? [];
      setConversations((previous) => (
        previous.running.size === ids.length && ids.every((id) => previous.running.has(id))
        && previous.stalled.size === stalled.length && stalled.every(({ conversationId, since }) => previous.stalled.get(conversationId) === since)
          ? previous
          : { running: new Set(ids), stalled: new Map(stalled.map(({ conversationId, since }) => [conversationId, since])) }
      ));
    });
    return () => controller.abort();
  }, [projectId, enabled]);

  return conversations;
}
