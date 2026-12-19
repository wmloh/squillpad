const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
const projectList = document.querySelector("#project-list");
const notice = document.querySelector("#notice");
const refreshButton = document.querySelector("#refresh-projects");
const createForm = document.querySelector("#create-form");
const createFormView = document.querySelector("#create-form-view");
const successView = document.querySelector("#creation-success");
const creationSummary = document.querySelector("#creation-summary");
const openCreatedButton = document.querySelector("#open-created");
let createdProject = null;
const migrationPrompt = document.querySelector("#canvas-migration");
const migrationHeading = document.querySelector("#canvas-migration-heading");
const migrationDescription = document.querySelector("#canvas-migration-description");
let pendingMigration;

function setNotice(message, kind = "info") {
  notice.hidden = message === "";
  notice.textContent = message;
  notice.dataset.kind = kind;
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-SquillPad-Manager-Token": token,
      ...options.headers,
    },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "The request failed.");
  return body;
}

function renderProjects(projects) {
  projectList.replaceChildren();
  if (projects.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = "<h3>No projects yet</h3><p>Create your first project using the form.</p>";
    projectList.append(empty);
    return;
  }
  const template = document.querySelector("#project-template");
  for (const project of projects) {
    const card = template.content.firstElementChild.cloneNode(true);
    card.querySelector(".project-name").textContent = project.name;
    card.querySelector(".project-path").textContent = project.projectDirectory;
    card.querySelector(".project-port").textContent =
      project.defaultPort === 0 ? "Automatic port" : `Port ${project.defaultPort}`;
    const badge = card.querySelector(".status-badge");
    badge.textContent = project.available ? "Ready" : "Unavailable";
    badge.dataset.status = project.available ? "ready" : "problem";
    card.querySelector(".legacy-note").hidden = !project.legacyMetadata;
    const problem = card.querySelector(".project-problem");
    problem.hidden = project.available;
    problem.textContent = project.problem ?? "";
    const openButton = card.querySelector(".open-project");
    openButton.disabled = !project.available;
    openButton.title = project.available
      ? `Open ${project.name}`
      : (project.problem ?? "Project unavailable");
    openButton.addEventListener("click", () => openProject(project, openButton));
    projectList.append(card);
  }
}

async function loadProjects() {
  projectList.setAttribute("aria-busy", "true");
  refreshButton.disabled = true;
  try {
    const { projects } = await request("/api/projects");
    renderProjects(projects);
    setNotice("");
  } catch (error) {
    projectList.replaceChildren();
    setNotice(error.message, "error");
  } finally {
    projectList.setAttribute("aria-busy", "false");
    refreshButton.disabled = false;
  }
}

async function openProject(project, button, canvasMigration) {
  if (pendingMigration !== undefined) return;
  button.disabled = true;
  setNotice(
    canvasMigration === "migrate"
      ? `Backing up and migrating ${project.name}…`
      : `Preparing ${project.name}…`,
  );
  try {
    const result = await request("/api/open", {
      method: "POST",
      body: JSON.stringify({ id: project.id, canvasMigration }),
    });
    if (Number.isSafeInteger(result.migrationFiles)) {
      pendingMigration = { project, button };
      migrationHeading.textContent = `Migrate ${project.name}?`;
      const files =
        result.migrationFiles === 1 ? "1 canvas file" : `${result.migrationFiles} canvas files`;
      migrationDescription.textContent = `${files} can use the compact format. Approve migration to edit the notebook, or open the saved notebook read-only.`;
      setNotice("");
      migrationPrompt.hidden = false;
      migrationHeading.focus();
      return;
    }
    const portMessage = result.overridden
      ? ` Port ${project.defaultPort} was busy, so this run will use port ${result.port}.`
      : ` This run will use port ${result.port}.`;
    setNotice(`Opening ${project.name}.${portMessage} This chooser can now be closed.`);
    document.querySelectorAll("button, input").forEach((control) => (control.disabled = true));
    window.location.replace(result.url);
  } catch (error) {
    setNotice(error.message, "error");
    button.disabled = false;
  }
}

function finishMigrationPrompt(choice) {
  if (pendingMigration === undefined) return;
  const { project, button } = pendingMigration;
  pendingMigration = undefined;
  migrationPrompt.hidden = true;
  if (choice === undefined) {
    button.disabled = false;
    button.focus();
  } else {
    void openProject(project, button, choice);
  }
}

document
  .querySelector("#approve-canvas-migration")
  .addEventListener("click", () => finishMigrationPrompt("migrate"));
document
  .querySelector("#preview-legacy-canvas")
  .addEventListener("click", () => finishMigrationPrompt("read-only"));
document
  .querySelector("#cancel-canvas-migration")
  .addEventListener("click", () => finishMigrationPrompt());
migrationPrompt.addEventListener("keydown", (event) => {
  if (event.key === "Escape") finishMigrationPrompt();
});

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = document.querySelector("#create-project");
  const formData = new FormData(createForm);
  const details = {
    name: String(formData.get("name") ?? ""),
    directory: String(formData.get("directory") ?? ""),
    port: Number(formData.get("port")),
    passwordsRequired: formData.has("passwordsRequired"),
    lanHostingEnabled: formData.has("lanHostingEnabled"),
  };
  submitButton.disabled = true;
  submitButton.textContent = "Creating and building…";
  setNotice("Creating the project and preparing the SquillPad runtime. This can take a moment.");
  try {
    const result = await request("/api/create", {
      method: "POST",
      body: JSON.stringify(details),
    });
    createdProject = result.project;
    if (createdProject === null)
      throw new Error("The project was created, but its launcher could not be found.");
    creationSummary.textContent = `${createdProject.name} is ready at ${createdProject.projectDirectory}.`;
    createFormView.hidden = true;
    successView.hidden = false;
    openCreatedButton.focus();
    await loadProjects();
  } catch (error) {
    setNotice(error.message, "error");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Create project";
  }
});

openCreatedButton.addEventListener("click", () => {
  if (createdProject !== null) void openProject(createdProject, openCreatedButton);
});

document.querySelector("#back-to-projects").addEventListener("click", () => {
  createdProject = null;
  successView.hidden = true;
  createFormView.hidden = false;
  createForm.reset();
  document.querySelector("#project-port").value = "4173";
  document.querySelector("#project-name").focus();
});

refreshButton.addEventListener("click", loadProjects);

const hostList = document.querySelector("#host-list");
const hostForm = document.querySelector("#host-form");
const refreshHostsButton = document.querySelector("#refresh-hosts");
let checkingHosts = false;

function hostStatus(host) {
  if (host.online === true) return ["Online", "ready"];
  if (host.online === false) return ["Offline", "problem"];
  return [checkingHosts ? "Checking…" : "Not checked", "unknown"];
}

function renderHosts(hosts) {
  hostList.replaceChildren();
  if (hosts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = "<p>No network hosts yet. Add one by its address.</p>";
    hostList.append(empty);
    return;
  }
  const template = document.querySelector("#host-template");
  for (const host of hosts) {
    const row = template.content.firstElementChild.cloneNode(true);
    row.querySelector(".host-project").textContent = host.projectName;
    const [label, status] = hostStatus(host);
    const badge = row.querySelector(".host-status");
    badge.textContent = label;
    badge.dataset.status = status;
    const location =
      host.enteredAddress === host.address
        ? `${host.address}:${host.port}`
        : `${host.enteredAddress} (${host.address}:${host.port})`;
    const access = host.passwordsRequired ? "Password required" : "No passwords";
    row.querySelector(".host-meta").textContent = `${host.machineName} · ${location} · ${access}`;
    const problem = row.querySelector(".host-problem");
    problem.hidden = host.problem === null;
    problem.textContent = host.problem ?? "";
    const openButton = row.querySelector(".open-host");
    openButton.disabled = host.online === false;
    openButton.title =
      host.online === false
        ? "This host is not answering"
        : `Open the sign-in page for ${host.projectName}`;
    openButton.setAttribute("aria-label", `Open ${host.projectName} on ${host.machineName}`);
    openButton.addEventListener("click", () =>
      window.open(host.url, "_blank", "noopener,noreferrer"),
    );
    const removeButton = row.querySelector(".remove-host");
    removeButton.setAttribute("aria-label", `Remove ${host.projectName} on ${host.machineName}`);
    removeButton.addEventListener("click", () => removeHost(host, removeButton));
    hostList.append(row);
  }
}

async function hostRequest(operation) {
  hostList.setAttribute("aria-busy", "true");
  try {
    return await operation();
  } catch (error) {
    setNotice(error.message, "error");
    return undefined;
  } finally {
    hostList.setAttribute("aria-busy", "false");
  }
}

async function refreshHosts() {
  refreshHostsButton.disabled = true;
  checkingHosts = true;
  await hostRequest(async () => {
    const { hosts } = await request("/api/network-hosts/refresh", { method: "POST" });
    checkingHosts = false;
    renderHosts(hosts);
  });
  checkingHosts = false;
  refreshHostsButton.disabled = false;
}

async function loadHosts() {
  const listed = await hostRequest(async () => {
    const { hosts } = await request("/api/network-hosts");
    checkingHosts = hosts.length > 0;
    renderHosts(hosts);
    return hosts;
  });
  if (listed !== undefined && listed.length > 0) await refreshHosts();
}

async function removeHost(host, button) {
  button.disabled = true;
  const result = await hostRequest(() =>
    request("/api/network-hosts/remove", { method: "POST", body: JSON.stringify({ id: host.id }) }),
  );
  if (result === undefined) button.disabled = false;
  else {
    renderHosts(result.hosts);
    setNotice(`Removed ${host.projectName} on ${host.machineName}.`);
  }
}

hostForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const addButton = document.querySelector("#add-host");
  const formData = new FormData(hostForm);
  const port = String(formData.get("port") ?? "").trim();
  addButton.disabled = true;
  addButton.textContent = "Looking for host…";
  setNotice("");
  const result = await hostRequest(() =>
    request("/api/network-hosts", {
      method: "POST",
      body: JSON.stringify({
        address: String(formData.get("address") ?? ""),
        port: port === "" ? null : Number(port),
      }),
    }),
  );
  addButton.disabled = false;
  addButton.textContent = "Add host";
  if (result === undefined) return;
  renderHosts(result.hosts);
  hostForm.reset();
  setNotice(`Added ${result.host.projectName} on ${result.host.machineName}.`);
  document.querySelector("#host-address").focus();
});

refreshHostsButton.addEventListener("click", refreshHosts);

const themeButton = document.querySelector("#theme-toggle");
// Dark is the default; only a saved light choice changes it.
try {
  if (localStorage.getItem("squillpad-manager-theme") === "light")
    document.documentElement.dataset.theme = "light";
} catch {
  // Restricted storage keeps the default theme.
}
function updateThemeLabel() {
  const label = `Switch to ${document.documentElement.dataset.theme === "light" ? "dark" : "light"} mode`;
  themeButton.setAttribute("aria-label", label);
  themeButton.title = label;
}
updateThemeLabel();
themeButton.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  updateThemeLabel();
  try {
    localStorage.setItem("squillpad-manager-theme", next);
  } catch {
    // The theme still changes for this visit.
  }
});

if (token === "") setNotice("This project manager URL is missing its session token.", "error");
else {
  void loadProjects();
  void loadHosts();
}
