import { createHash } from "node:crypto";
import { calendarFail as fail } from "../business-workspaces/project-calendar-schema.js";

export const GOOGLE_TASKS_READ_SCOPE = "https://www.googleapis.com/auth/tasks.readonly";
export const GOOGLE_TASKS_ORIGIN = "https://tasks.googleapis.com";
const CHICAGO = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const DAY_MS = 86_400_000;
const MAX_REQUESTS = 100;
const MAX_TASKS = 500;

export type ProjectCalendarDueTask = {
  id: string;
  title: string;
  dueDate: string;
  daysLeft: number;
  shortForm: number | null;
  longForm: number | null;
};

export type ProjectCalendarDueTaskFeed = {
  state: "ready" | "connection_required" | "tasks_permission_required";
  today: string;
  through: string;
  observedAt: string | null;
  tasks: ProjectCalendarDueTask[];
  truncated: boolean;
};

export function chicagoTaskDay(at: Date) {
  const parts = new Map(CHICAGO.formatToParts(at).map(({ type, value }) => [type, value]));
  return { today: [parts.get("year"), parts.get("month"), parts.get("day")].join("-"), hour: Number(parts.get("hour")) };
}

function midnight(date: string) {
  return Date.parse(date + "T00:00:00.000Z");
}

export function googleTaskWindow(at: Date) {
  const { today } = chicagoTaskDay(at);
  return { today, through: new Date(midnight(today) + 5 * DAY_MS).toISOString().slice(0, 10) };
}

type Window = ReturnType<typeof googleTaskWindow>;
type ProviderObject = Record<string, unknown>;
type RequestPage = (url: URL) => Promise<ProviderObject>;

function providerObject(value: unknown): ProviderObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  return value as ProviderObject;
}

function providerId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 1024 || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  }
  return value;
}

function nextPage(value: unknown, seen: Set<string>): string | undefined {
  if (value === undefined) return undefined;
  const token = providerId(value);
  if (seen.has(token)) fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  seen.add(token);
  return token;
}

function pageItems(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  return value;
}

function counts(title: string, notes: string) {
  function read(pattern: RegExp): number | null {
    return explicit(title, pattern) ?? explicit(notes, pattern);
  }

  function explicit(text: string, pattern: RegExp): number | null {
    const found = text.match(pattern)?.[1];
    return found === undefined ? null : Number(found);
  }

  return {
    shortForm: read(/(?:^|[^\p{L}\p{N}.,-])(\d{1,4})\s*(?:SF|short[\s-]+forms?)\b/iu),
    longForm: read(/(?:^|[^\p{L}\p{N}.,-])(\d{1,4})\s*(?:LF|long[\s-]+forms?)\b/iu),
  };
}

function taskRow(value: unknown, listId: string, window: Window): ProjectCalendarDueTask | null {
  const item = providerObject(value);
  if (item.deleted === true || item.hidden === true || item.status === "completed" || item.due === undefined) return null;
  if (item.status !== "needsAction" || typeof item.due !== "string" || !/^\d{4}-\d{2}-\d{2}T/iu.test(item.due) || !Number.isFinite(Date.parse(item.due))) {
    fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  }
  // Google Tasks stores the date only. Projecting its timestamp into Chicago would shift UTC midnight to the prior day.
  const dueDate = item.due.slice(0, 10);
  const day = midnight(dueDate);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== dueDate) fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  if (dueDate < window.today || dueDate > window.through) return null;
  const providerTaskId = providerId(item.id);
  if (item.title !== undefined && (typeof item.title !== "string" || item.title.length > 1024) ||
      item.notes !== undefined && (typeof item.notes !== "string" || item.notes.length > 8192)) {
    fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
  }
  const title = (typeof item.title === "string" ? item.title : "").replace(/[\u0000-\u001f\u007f]/gu, " ").trim() || "Untitled task";
  return {
    id: createHash("sha256").update(JSON.stringify([listId, providerTaskId])).digest("hex"),
    title,
    dueDate,
    daysLeft: (day - midnight(window.today)) / DAY_MS,
    ...counts(title, typeof item.notes === "string" ? item.notes : ""),
  };
}

export async function listGoogleDueTasks(window: Window, request: RequestPage) {
  const lists = new Set<string>();
  const listPages = new Set<string>();
  const tasks = new Map<string, ProjectCalendarDueTask>();
  let requests = 0;
  let truncated = false;

  async function page(url: URL) {
    if (requests >= MAX_REQUESTS) {
      truncated = true;
      return null;
    }
    requests++;
    return request(url);
  }

  const listsUrl = new URL("/tasks/v1/users/@me/lists", GOOGLE_TASKS_ORIGIN);
  listsUrl.searchParams.set("maxResults", "100");
  listsUrl.searchParams.set("fields", "nextPageToken,items(id)");
  for (;;) {
    const result = await page(listsUrl);
    if (!result) break;
    for (const item of pageItems(result.items)) lists.add(providerId(providerObject(item).id));
    const token = nextPage(result.nextPageToken, listPages);
    if (!token) break;
    listsUrl.searchParams.set("pageToken", token);
  }

  for (const listId of lists) {
    if (listId === "." || listId === "..") fail("PROJECT_CALENDAR_PROVIDER_UNAVAILABLE");
    const tasksUrl = new URL("/tasks/v1/lists/" + encodeURIComponent(listId) + "/tasks", GOOGLE_TASKS_ORIGIN);
    tasksUrl.search = new URLSearchParams({
      dueMin: window.today + "T00:00:00Z",
      dueMax: window.through + "T23:59:59Z",
      showCompleted: "false",
      showDeleted: "false",
      showHidden: "false",
      showAssigned: "true",
      maxResults: "100",
      fields: "nextPageToken,items(id,title,notes,status,due,deleted,hidden)",
    }).toString();
    const tokens = new Set<string>();
    for (;;) {
      const result = await page(tasksUrl);
      if (!result) break;
      for (const item of pageItems(result.items)) {
        const task = taskRow(item, listId, window);
        if (task && !tasks.has(task.id)) {
          if (tasks.size >= MAX_TASKS) {
            truncated = true;
            break;
          }
          tasks.set(task.id, task);
        }
      }
      if (truncated) break;
      const token = nextPage(result.nextPageToken, tokens);
      if (!token) break;
      tasksUrl.searchParams.set("pageToken", token);
    }
    if (truncated) break;
  }

  return {
    tasks: [...tasks.values()].sort((a, b) =>
      a.daysLeft - b.daysLeft || a.title.localeCompare(b.title, "en") || a.id.localeCompare(b.id)),
    truncated,
  };
}
