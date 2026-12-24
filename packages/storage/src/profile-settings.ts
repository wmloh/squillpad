import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import {
  DEFAULT_PROFILE_SETTINGS,
  EMPTY_TODO,
  applyTodoCommand,
  clearScheduledTodo,
  nextScheduledTodoClear,
  type TodoData,
  isProfileSettings,
  isProfileUsername,
  isPortableProfileUsername,
  PROFILE_SETTINGS_SCHEMA_VERSION,
  serializeCanonicalJson,
  repairProfileSettingsRecord,
  type ProfileSettings,
  type ProfileSettingsRecord,
} from "@squillpad/core-model";

import { assertRegularFile, replaceFile } from "./filesystem-safety.js";

export const PROFILE_SETTINGS_DIRECTORY = "profiles";

/** Owns the canonical, settings-only profile files for one project. */
export class ProfileSettingsStore {
  readonly #projectRoot: string;
  readonly #directory: string;
  #profiles = new Map<string, ProfileSettings>();
  #mutationQueue: Promise<unknown> = Promise.resolve();
  #writeQueue: Promise<void> = Promise.resolve();
  #repositoryOperationActive = false;
  readonly #changeListeners = new Set<(username: string, domain: "profile" | "todo") => void>();

  private constructor(projectRoot: string) {
    this.#projectRoot = resolve(projectRoot);
    this.#directory = join(this.#projectRoot, PROFILE_SETTINGS_DIRECTORY);
  }

  static async open(projectRoot: string): Promise<ProfileSettingsStore> {
    const store = new ProfileSettingsStore(projectRoot);
    await store.reload();
    return store;
  }

  /** Returns one loaded profile without exposing account credentials or sessions. */
  get(username: string): ProfileSettings | undefined {
    const settings = this.#profiles.get(username);
    return settings === undefined ? undefined : cloneProfileSettings(settings);
  }

  usernames(): readonly string[] {
    return [...this.#profiles.keys()];
  }

  /** Lists every settings-only profile currently loaded from the project. */
  list(): readonly ProfileSettingsRecord[] {
    return [...this.#profiles.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([username, settings]) => ({
        schemaVersion: PROFILE_SETTINGS_SCHEMA_VERSION,
        username,
        settings: cloneProfileSettings(settings),
      }));
  }

  /** Loads canonical profile files, also repairing outdated preference fields. */
  async reload(): Promise<void> {
    await this.#writeQueue;
    let entries;
    try {
      const status = await lstat(this.#directory);
      if (status.isSymbolicLink() || !status.isDirectory()) {
        throw new Error("The profile settings path must be a real directory");
      }
      entries = await readdir(this.#directory, { withFileTypes: true });
    } catch (error) {
      if (isFileSystemError(error, "ENOENT")) {
        this.#profiles.clear();
        return;
      }
      throw error;
    }

    const next = new Map<string, ProfileSettings>();
    const repaired = new Map<string, ProfileSettings>();
    for (const entry of entries) {
      const username = profileUsernameFromFilename(entry.name);
      if (entry.isSymbolicLink() || !entry.isFile() || username === undefined) {
        throw new Error(`Invalid profile settings entry: ${join(this.#directory, entry.name)}`);
      }
      assertNativeProfileName(username);
      const path = join(this.#directory, entry.name);
      const status = await lstat(path);
      if (status.nlink !== 1) throw new Error(`Profile settings file must not be linked: ${path}`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
      } catch (error) {
        throw new Error(`Profile settings file ${path} is malformed: ${errorMessage(error)}`);
      }
      const validation = repairProfileSettingsRecord(parsed);
      if (!validation.success) {
        throw new Error(
          `Profile settings file ${path} is invalid: ${formatIssues(validation.issues)}`,
        );
      }
      if (validation.data.username !== username) {
        throw new Error(`Profile settings file ${path} has a mismatched profile name`);
      }
      next.set(username, cloneProfileSettings(validation.data.settings));
      if (validation.data !== parsed) repaired.set(username, validation.data.settings);
    }
    for (const [username, settings] of repaired) await this.#persist(username, settings);
    this.#profiles = next;
  }

  /** Replaces one complete profile settings record and persists it atomically. */
  save(username: string, settings: ProfileSettings): Promise<ProfileSettings> {
    return this.#exclusive(async () => {
      assertProfileUsername(username);
      assertProfileSettings(settings);
      const previous = this.#profiles.get(username);
      const { todo: _todo, ...preferences } = settings;
      const next = cloneProfileSettings({
        ...(previous?.diagramLibraryStates === undefined
          ? {}
          : { diagramLibraryStates: previous.diagramLibraryStates }),
        ...(previous?.diagramConnectorPreferences === undefined
          ? {}
          : { diagramConnectorPreferences: previous.diagramConnectorPreferences }),
        ...preferences,
        ...(previous?.todo === undefined ? {} : { todo: previous.todo }),
      });
      this.#profiles.set(username, next);
      try {
        await this.#persist(username, next);
      } catch (error) {
        if (previous === undefined) this.#profiles.delete(username);
        else this.#profiles.set(username, previous);
        throw error;
      }
      if (JSON.stringify(previous) !== JSON.stringify(next)) {
        for (const listener of this.#changeListeners) listener(username, "profile");
      }
      return cloneProfileSettings(next);
    });
  }

  /** Merges one complete imported settings object into the existing profile. */
  merge(username: string, settings: ProfileSettings): Promise<ProfileSettings> {
    return this.#exclusive(async () => {
      assertProfileUsername(username);
      assertProfileSettings(settings);
      const current = this.#profiles.get(username) ?? DEFAULT_PROFILE_SETTINGS;
      const next = mergeProfileSettings(current, settings);
      const previous = this.#profiles.get(username);
      this.#profiles.set(username, next);
      try {
        await this.#persist(username, next);
      } catch (error) {
        if (previous === undefined) this.#profiles.delete(username);
        else this.#profiles.set(username, previous);
        throw error;
      }
      if (JSON.stringify(previous) !== JSON.stringify(next)) {
        for (const listener of this.#changeListeners) listener(username, "profile");
      }
      return cloneProfileSettings(next);
    });
  }

  /** Observes committed profile changes, including scheduled task clearing. */
  onChange(listener: (username: string, domain: "profile" | "todo") => void): () => void {
    this.#changeListeners.add(listener);
    return () => {
      this.#changeListeners.delete(listener);
    };
  }

  /** Mutates task state independently of preference updates. */
  updateTodo(
    username: string,
    command?: unknown,
    fallback = DEFAULT_PROFILE_SETTINGS,
  ): Promise<TodoData> {
    return this.#exclusive(async () => {
      assertProfileUsername(username);
      const current = this.#profiles.get(username) ?? fallback;
      const before = current.todo ?? EMPTY_TODO;
      const at = new Date().toISOString();
      const cleared = clearScheduledTodo(before, at);
      const todo = command === undefined ? cleared : applyTodoCommand(cleared, command, at);
      if (todo !== before) {
        const next = { ...current, todo };
        assertProfileSettings(next);
        await this.#persist(username, next);
        this.#profiles.set(username, next);
        for (const listener of this.#changeListeners) listener(username, "todo");
      }
      return structuredClone(todo);
    });
  }

  /**
   * Rewrites every profile's task descriptions, saving and announcing only changed profiles.
   * Returns the usernames whose tasks could not be saved; their tasks are left as they were.
   */
  rewriteTodoDescriptions(
    rewrite: (description: string) => string | undefined,
  ): Promise<readonly string[]> {
    return this.#exclusive(async () => {
      const failed: string[] = [];
      for (const [username, settings] of [...this.#profiles]) {
        const todo = rewriteTodoData(settings.todo, rewrite);
        if (todo === undefined) continue;
        const next = { ...settings, todo };
        try {
          assertProfileSettings(next);
          await this.#persist(username, next);
        } catch {
          failed.push(username);
          continue;
        }
        this.#profiles.set(username, next);
        for (const listener of this.#changeListeners) listener(username, "todo");
      }
      return failed;
    });
  }

  nextScheduledTodoClear(now = Date.now()): number | undefined {
    let deadline = Infinity;
    for (const settings of this.#profiles.values()) {
      if (settings.todo !== undefined) {
        deadline = Math.min(deadline, nextScheduledTodoClear(settings.todo, now) ?? Infinity);
      }
    }
    return Number.isFinite(deadline) ? deadline : undefined;
  }

  async clearScheduledTodos(): Promise<void> {
    for (const [username, settings] of this.#profiles) {
      if (settings.todo !== undefined) await this.updateTodo(username);
    }
  }

  /** Waits for all atomic profile writes already queued by this host. */
  async flush(): Promise<void> {
    await this.#mutationQueue;
    await this.#writeQueue;
  }

  /** Prevents profile writes while a repository snapshot is being inspected or replaced. */
  async beginRepositoryOperation(): Promise<() => void> {
    const result = this.#mutationQueue.then(async () => {
      if (this.#repositoryOperationActive) {
        throw new Error("Another repository snapshot operation is already running");
      }
      this.#repositoryOperationActive = true;
      await this.#writeQueue;
    });
    this.#mutationQueue = result.catch(() => undefined);
    await result;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#repositoryOperationActive = false;
    };
  }

  #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(async () => {
      if (this.#repositoryOperationActive) {
        throw new Error("Repository snapshot operation in progress; retry shortly");
      }
      return operation();
    });
    this.#mutationQueue = result.catch(() => undefined);
    return result;
  }

  async #persist(username: string, settings: ProfileSettings): Promise<void> {
    assertNativeProfileName(username);
    await ensureProfileDirectory(this.#directory);
    const path = join(this.#directory, `${username}.json`);
    const contents = serializeCanonicalJson({
      schemaVersion: PROFILE_SETTINGS_SCHEMA_VERSION,
      username,
      settings,
    });
    const temporaryPath = join(
      this.#directory,
      `.${basename(path)}.${process.pid}.${Date.now()}.${randomBytes(8).toString("hex")}.tmp`,
    );
    const operation = this.#writeQueue.then(async () => {
      try {
        await assertRegularFile(path, true);
        await writeFile(temporaryPath, contents, {
          flush: true,
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
        await replaceFile(temporaryPath, path, () => ensureProfileDirectory(this.#directory));
      } catch (error) {
        await unlink(temporaryPath).catch(() => undefined);
        throw error;
      }
    });
    this.#writeQueue = operation.catch(() => undefined);
    await operation;
  }
}

export function profileSettingsRelativePath(username: string): string {
  assertProfileUsername(username);
  return `${PROFILE_SETTINGS_DIRECTORY}/${username}.json`;
}

/** Applies a description rewrite to every task; undefined when no description changes. */
function rewriteTodoData(
  todo: TodoData | undefined,
  rewrite: (description: string) => string | undefined,
): TodoData | undefined {
  if (todo === undefined) return undefined;
  let groups: Record<string, TodoData["groups"][string]> | undefined;
  for (const [groupId, group] of Object.entries(todo.groups)) {
    let tasks: Record<string, (typeof group.tasks)[string]> | undefined;
    for (const [taskId, task] of Object.entries(group.tasks)) {
      const description = rewrite(task.description);
      if (description === undefined) continue;
      tasks ??= { ...group.tasks };
      tasks[taskId] = { ...task, description };
    }
    if (tasks === undefined) continue;
    groups ??= { ...todo.groups };
    groups[groupId] = { ...group, tasks };
  }
  return groups === undefined ? undefined : { ...todo, groups };
}

function mergeProfileSettings(
  current: ProfileSettings,
  importedSettings: ProfileSettings,
): ProfileSettings {
  // Favorites and board pins reference this project, so an import never replaces them.
  const {
    favoritePageIds: _importedFavorites,
    homeBoardPins: _importedPins,
    diagramLibraryStates: _importedDiagramLibraryStates,
    todo: _importedTodo,
    ...imported
  } = importedSettings;
  const { favoritePageIds, homeBoardPins, ...currentPortable } = current;
  return {
    ...currentPortable,
    ...imported,
    application: { ...current.application, ...imported.application },
    drawing: {
      ...current.drawing,
      ...imported.drawing,
      pen: { ...current.drawing.pen, ...imported.drawing.pen },
      highlighter: { ...current.drawing.highlighter, ...imported.drawing.highlighter },
      shape: { ...current.drawing.shape, ...imported.drawing.shape },
      table: { ...imported.drawing.table },
    },
    drawingPalettes: {
      ...current.drawingPalettes,
      ...imported.drawingPalettes,
      pen: clonePalette(imported.drawingPalettes.pen),
      highlighter: clonePalette(imported.drawingPalettes.highlighter),
      shape: clonePalette(imported.drawingPalettes.shape),
    },
    ...optionalFavorites(favoritePageIds),
    ...(homeBoardPins === undefined ? {} : { homeBoardPins: structuredClone(homeBoardPins) }),
  };
}

function optionalFavorites(
  favoritePageIds: ProfileSettings["favoritePageIds"],
): Pick<ProfileSettings, "favoritePageIds"> {
  return favoritePageIds === undefined ? {} : { favoritePageIds: [...favoritePageIds] };
}

function cloneProfileSettings(settings: ProfileSettings): ProfileSettings {
  return {
    ...settings,
    application: { ...settings.application },
    drawing: {
      ...settings.drawing,
      pen: { ...settings.drawing.pen },
      highlighter: { ...settings.drawing.highlighter },
      shape: { ...settings.drawing.shape },
      table: { ...settings.drawing.table },
    },
    drawingPalettes: {
      pen: clonePalette(settings.drawingPalettes.pen),
      highlighter: clonePalette(settings.drawingPalettes.highlighter),
      shape: clonePalette(settings.drawingPalettes.shape),
    },
    ...optionalFavorites(settings.favoritePageIds),
    ...(settings.diagramConnectorPreferences === undefined
      ? {}
      : { diagramConnectorPreferences: structuredClone(settings.diagramConnectorPreferences) }),
    ...(settings.diagramLibraryStates === undefined
      ? {}
      : { diagramLibraryStates: structuredClone(settings.diagramLibraryStates) }),
    ...(settings.todo === undefined ? {} : { todo: structuredClone(settings.todo) }),
    ...(settings.homeBoardPins === undefined
      ? {}
      : { homeBoardPins: structuredClone(settings.homeBoardPins) }),
    ...(settings.keyboardShortcuts === undefined
      ? {}
      : { keyboardShortcuts: cloneShortcutOverrides(settings.keyboardShortcuts) }),
  };
}

function cloneShortcutOverrides(
  overrides: NonNullable<ProfileSettings["keyboardShortcuts"]>,
): NonNullable<ProfileSettings["keyboardShortcuts"]> {
  return Object.fromEntries(
    Object.entries(overrides).map(([id, chords]) => [id, [...(chords ?? [])]]),
  );
}

function clonePalette(
  palette: ProfileSettings["drawingPalettes"]["pen"],
): ProfileSettings["drawingPalettes"]["pen"] {
  return { ...palette, slots: palette.slots.map((slot) => ({ ...slot })) };
}

async function ensureProfileDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const status = await lstat(directory);
  if (status.isSymbolicLink() || !status.isDirectory()) {
    throw new Error("The profile settings path must be a real directory");
  }
}

function profileUsernameFromFilename(filename: string): string | undefined {
  if (!filename.endsWith(".json")) return undefined;
  const username = filename.slice(0, -".json".length);
  return isProfileUsername(username) ? username : undefined;
}

function assertNativeProfileName(username: string): void {
  if (process.platform === "win32" && !isPortableProfileUsername(username)) {
    throw new Error(
      "Windows reserves the profile filename for " +
        username +
        ". Open the original notebook on a POSIX host.",
    );
  }
}

function assertProfileUsername(username: string): void {
  if (!isProfileUsername(username)) throw new Error("Profile name is invalid");
}

function assertProfileSettings(settings: unknown): asserts settings is ProfileSettings {
  if (!isProfileSettings(settings)) throw new Error("Profile settings are invalid");
}

function formatIssues(issues: readonly { path: string; message: string }[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ");
}

function isFileSystemError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
