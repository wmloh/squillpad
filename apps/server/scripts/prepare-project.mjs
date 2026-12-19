import { readLanHostingEnabled, readPasswordsRequired } from "@squillpad/core-model";
import { createProject, openProject } from "@squillpad/storage";

export async function prepareProject(
  projectDirectory,
  { name, launcherOnly, passwordsRequired, lanHostingEnabled },
) {
  const session = launcherOnly
    ? await openProject(projectDirectory)
    : await createProject(projectDirectory, { title: name, passwordsRequired, lanHostingEnabled });
  try {
    const { settings } = await session.loadNotebook();
    return {
      passwordsRequired: readPasswordsRequired(settings.metadata),
      lanHostingEnabled: readLanHostingEnabled(settings.metadata),
    };
  } finally {
    await session.close();
  }
}
