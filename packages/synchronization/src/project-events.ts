/** Project events are independent of the live page protocol and its client slots. */
export const PROJECT_EVENTS_PATH = "/sync/project-events";
export const PROJECT_EVENTS_SUBPROTOCOL = "squillpad-project.1";

export const PROJECT_EVENT_DOMAINS = [
  "hierarchy",
  "presence",
  "sharing",
  "persistence",
  "activity",
  "health",
  "templates",
  "diagram-modules",
  "profiles",
  "profile",
  "todo",
  "repository",
  "tags",
] as const;

export type ProjectEventDomain = (typeof PROJECT_EVENT_DOMAINS)[number];

export interface ProjectPresenceMember {
  readonly id: string;
  readonly username: string;
  readonly ipAddress: string;
}

/** Initial messages invalidate every accessible domain; subsequent messages invalidate changed domains. */
export interface ProjectEvent {
  readonly revision: number;
  readonly initial: boolean;
  readonly domains: readonly ProjectEventDomain[];
  readonly currentMemberId?: string;
  readonly participants?: readonly ProjectPresenceMember[];
  /** Only sent to authorized local host controls, independently of page client slots. */
  readonly connectedLanBrowsers?: number;
}
