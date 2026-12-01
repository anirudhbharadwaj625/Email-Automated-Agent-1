const $ = (id) => document.getElementById(id);

const toast = $("toast");
let toastTimer;

function showToast(message, kind = "ok") {
  toast.textContent = message;
  toast.style.borderColor =
    kind === "error" ? "rgba(255,140,130,.55)" : "rgba(168,220,159,.55)";
  toast.classList.remove("opacity-0", "translate-y-3");
  toast.classList.add("opacity-100", "translate-y-0");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("opacity-0", "translate-y-3");
    toast.classList.remove("opacity-100", "translate-y-0");
  }, 4200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

function inline(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

/** Safe minimal Markdown renderer for LLM-generated digest text. */
function renderMarkdown(source) {
  const lines = String(source || "").split(/\r?\n/);
  let html = "";
  let inList = false;
  const closeList = () => {
    if (inList) {
      html += "</ul>";
      inList = false;
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (line.startsWith("## ") || line.startsWith("# ")) {
      closeList();
      html += `<h2>${inline(line.replace(/^#+\s*/, ""))}</h2>`;
      continue;
    }
    if (/^[-*] /.test(line)) {
      if (!inList) {
        html += "<ul>";
        inList = true;
      }
      html += `<li>${inline(line.slice(2))}</li>`;
      continue;
    }
    closeList();
    html += `<p>${inline(line)}</p>`;
  }
  closeList();
  return html || '<p class="text-cream/40">Nothing to show.</p>';
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatRelative(value) {
  const delta = new Date(value).getTime() - Date.now();
  const minutes = Math.max(1, Math.round(Math.abs(delta) / 60000));
  if (minutes < 60) return delta >= 0 ? `in ${minutes}m` : `${minutes}m overdue`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return delta >= 0 ? `in ${hours}h` : `${hours}h overdue`;
  const days = Math.round(hours / 24);
  return delta >= 0 ? `in ${days}d` : `${days}d overdue`;
}

function emptyState(message) {
  return `<p class="py-6 text-sm text-cream/35">${escapeHtml(message)}</p>`;
}

function loadingState(message) {
  return `<p class="flex items-center gap-2 py-6 text-sm text-cream/45"><span class="inline-block h-4 w-4 animate-spin rounded-full border-2 border-cream/20 border-t-glow" aria-hidden="true"></span>${escapeHtml(message)}</p>`;
}

let calendarEventsAll = [];
let calendarShown = 0;
const CALENDAR_PAGE = 5;

let tasksAll = [];
let tasksShown = 0;
const TASK_PAGE = 5;

function scoreColor(score) {
  const value = Number(score) || 0;
  if (value >= 0.8) return "text-[#ff9c8f] border-[#ff9c8f]/40";
  if (value >= 0.6) return "text-glow border-glow/40";
  return "text-cream/50 border-cream/20";
}

function buttonDraft(messageId, label = "Draft reply") {
  return `<button data-draft="${escapeHtml(messageId)}" class="button-ghost mt-4 px-4 py-2 text-[10px] uppercase tracking-[0.16em]">${label} &rarr;</button>`;
}

async function loadStatus() {
  const data = await api("/api/status");
  $("statUnread").textContent = data.unread;
  $("statImportant").textContent = data.important;
  $("statPending").textContent = data.pending;
  $("statDrafts").textContent = data.drafts;
  $("account").textContent = `${data.account} · ${data.model}`;
  $("lastSync").textContent = data.lastSyncAt
    ? `Last sync ${formatDate(data.lastSyncAt)}`
    : "No sync recorded yet";
}

async function loadDigest() {
  const since = $("since").value;
  $("digestBody").innerHTML = '<p class="text-cream/40">Regrowing the digest…</p>';
  try {
    const data = await api(`/api/digest?since=${encodeURIComponent(since)}`);
    $("digestHeadline").textContent = `${data.headline || ""}${data.cached ? " · cached result" : ""}`;
    $("digestBody").innerHTML = renderMarkdown(data.markdown);
    if (data.errors?.length) showToast(data.errors[0], "error");
  } catch (error) {
    $("digestBody").innerHTML = emptyState(`Could not load digest: ${error.message}`);
  }
}

async function loadImportant() {
  $("importantList").innerHTML = loadingState("Loading important…");
  try {
    const data = await api("/api/important?limit=20");
    $("importantList").innerHTML = data.length
      ? data
          .map(
            (message) => `
          <div class="card-hover rounded-xl border border-cream/10 p-4">
            <div class="flex items-start justify-between gap-3">
              <p class="text-sm font-medium leading-snug">${escapeHtml(message.subject)}</p>
              <span class="shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${scoreColor(message.importance?.score)}">${Number(message.importance?.score || 0).toFixed(2)}</span>
            </div>
            <p class="mt-2 text-xs text-cream/45">${escapeHtml(message.from)} · ${formatDate(message.date)}</p>
            <p class="mt-2 text-xs leading-relaxed text-cream/60">${escapeHtml(message.importance?.reason || message.snippet || "")}</p>
            ${buttonDraft(message._id)}
          </div>`
          )
          .join("")
      : emptyState("Nothing above the importance threshold.");
    bindDraftButtons($("importantList"));
  } catch (error) {
    $("importantList").innerHTML = emptyState(error.message);
  }
}

async function loadReminders() {
  $("reminderList").innerHTML = loadingState("Loading reminders…");
  try {
    const data = await api("/api/reminders");
    $("reminderList").innerHTML = data.length
      ? data
          .map(
            (item) => `
          <div class="card-hover rounded-xl border border-cream/10 p-4">
            <div class="flex items-start justify-between gap-3">
              <p class="text-sm font-medium leading-snug">${escapeHtml(item.subject)}</p>
              <span class="shrink-0 rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wider ${item.status === "overdue" ? "border-[#ff9c8f]/50 text-[#ff9c8f]" : "border-glow/40 text-glow"}">${item.status === "overdue" ? "Overdue" : "Due"}</span>
            </div>
            <p class="mt-2 text-xs text-cream/45">${escapeHtml(item.fromName)} · ${formatRelative(item.deadlineAt)}</p>
            ${buttonDraft(item.messageId, item.draftId ? "Redraft" : "Draft reply")}
          </div>`
          )
          .join("")
      : emptyState("No pending responses. You are all caught up.");
    bindDraftButtons($("reminderList"));
  } catch (error) {
    $("reminderList").innerHTML = emptyState(error.message);
  }
}

function renderCalendar(events = []) {
  calendarEventsAll = events;
  calendarShown = Math.min(CALENDAR_PAGE, events.length);
  $("calendarCount").textContent = `${events.length} event(s)`;
  renderCalendarPage();
}

function renderCalendarPage() {
  const events = calendarEventsAll;
  $("calendarList").innerHTML = events.length
    ? events
        .slice(0, calendarShown)
        .map(
          (event) => `
          <div class="card-hover rounded-xl border border-cream/10 p-4">
            <p class="text-sm font-medium leading-snug">${escapeHtml(event.title || "Untitled event")}</p>
            <p class="mt-2 text-xs text-cream/45">${escapeHtml(
              event.allDay ? "All day" : `${formatTime(event.startsAt)}–${formatTime(event.endsAt)}`
            )}</p>
          </div>`
        )
        .join("")
    : emptyState("Nothing in Google Calendar today. Your work window is free.");
  const more = events.length - calendarShown;
  const button = $("calendarLoadMore");
  button.classList.toggle("hidden", more <= 0);
  button.textContent = more > 0 ? `Load more (${more})` : "Load more";
}

function loadMoreCalendar() {
  calendarShown = Math.min(calendarShown + CALENDAR_PAGE, calendarEventsAll.length);
  renderCalendarPage();
}

function renderTasks(tasks = []) {
  tasksAll = tasks;
  tasksShown = Math.min(TASK_PAGE, tasks.length);
  $("taskCount").textContent = `${tasks.length} open`;
  renderTasksPage();
}

function renderTasksPage() {
  const tasks = tasksAll;
  $("taskList").innerHTML = tasks.length
    ? tasks
        .slice(0, tasksShown)
        .map(
          (task) => `
            <div class="card-hover rounded-xl border border-cream/10 p-4">
              <div class="flex items-start justify-between gap-3">
                <p class="text-sm font-medium leading-snug">${escapeHtml(task.title)}</p>
                ${
                  task.priority === "high"
                    ? '<span class="shrink-0 rounded-full border border-[#ff9c8f]/50 px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#ff9c8f]">high</span>'
                    : ""
                }
              </div>
              <button data-done="${escapeHtml(task._id)}" class="button-ghost mt-3 px-4 py-2 text-[10px] uppercase tracking-[0.16em]">Done &rarr;</button>
            </div>`
        )
        .join("")
    : emptyState("No open tasks. Add one above.");
  $("taskList").querySelectorAll("[data-done]").forEach((button) => {
    button.addEventListener("click", () => finishTask(button.dataset.done));
  });
  const more = tasks.length - tasksShown;
  const button = $("taskLoadMore");
  button.classList.toggle("hidden", more <= 0);
  button.textContent = more > 0 ? `Load more (${more})` : "Load more";
}

function loadMoreTasks() {
  tasksShown = Math.min(tasksShown + TASK_PAGE, tasksAll.length);
  renderTasksPage();
}

function renderPlan(plan, tasks = []) {
  if (!plan) {
    $("scheduleHeadline").textContent = "No suggested plan yet. Press Grow schedule.";
    $("scheduleList").innerHTML = emptyState("Nothing suggested yet.");
    $("summaryResult").classList.add("hidden");
    return;
  }

  $("scheduleHeadline").textContent = plan.headline || "";
  const titleById = new Map(tasks.map((task) => [task._id, task.title]));
  $("scheduleList").innerHTML = plan.blocks.length
    ? plan.blocks
        .map(
          (block) => `
          <div class="card-hover rounded-xl border border-cream/10 p-4">
            <div class="flex items-start justify-between gap-3">
              <p class="text-sm font-medium leading-snug">${formatTime(block.startsAt)}–${formatTime(block.endsAt)} · ${escapeHtml(block.title)}</p>
              ${
                block.priority === "high"
                  ? '<span class="shrink-0 rounded-full border border-[#ff9c8f]/50 px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#ff9c8f]">high</span>'
                  : ""
              }
            </div>
            <details class="mt-3">
              <summary class="text-[11px] text-cream/45">Why this time?</summary>
              <p class="mt-2 text-xs leading-relaxed text-cream/55">${escapeHtml(block.reason)}</p>
            </details>
            ${
              block.calendarEventId
                ? '<p class="mt-3 text-[11px] text-glow">In Calendar</p>'
                : `<button data-approve="${escapeHtml(block.id)}" class="button-ghost mt-3 px-4 py-2 text-[10px] uppercase tracking-[0.16em]">Add to Calendar &rarr;</button>`
            }
          </div>`
        )
        .join("")
    : emptyState("No suggested blocks. Add tasks and press Grow schedule.");

  if (plan.unscheduled?.length) {
    const names = plan.unscheduled.map((id) => escapeHtml(titleById.get(id) || "task")).join(", ");
    $("scheduleList").insertAdjacentHTML(
      "beforeend",
      `<details class="mt-4 border-t border-cream/10 pt-4">
        <summary class="text-xs text-cream/45">Not fitted today (${plan.unscheduled.length})</summary>
        <p class="mt-2 text-xs leading-relaxed text-cream/40">${names}</p>
      </details>`
    );
  }

  $("summaryResult").classList.toggle("hidden", !plan.summary);
  if (plan.summary) {
    $("summaryDraftId").textContent = plan.summaryDraftId
      ? `Saved as Gmail draft ${plan.summaryDraftId}`
      : "";
    $("summaryBody").textContent = plan.summary;
  }

  $("scheduleList").querySelectorAll("[data-approve]").forEach((button) => {
    button.addEventListener("click", () => approveCalendarBlock(button.dataset.approve));
  });
}

async function loadPlanner() {
  $("taskList").innerHTML = loadingState("Loading tasks…");
  $("taskLoadMore").classList.add("hidden");
  $("calendarList").innerHTML = loadingState("Loading calendar…");
  $("calendarLoadMore").classList.add("hidden");
  $("scheduleList").innerHTML = loadingState("Loading plan…");
  $("taskCount").textContent = "";
  $("calendarCount").textContent = "";
  try {
    const data = await api("/api/planner");
    $("plannerDate").textContent = data.day.label;
    renderCalendar(data.events);
    renderTasks(data.tasks);
    renderPlan(data.plan, data.tasks);
  } catch (error) {
    $("plannerDate").textContent = "Could not load planner";
    $("taskList").innerHTML = emptyState(error.message);
    $("taskLoadMore").classList.add("hidden");
    $("calendarList").innerHTML = emptyState("Could not load calendar.");
    $("calendarLoadMore").classList.add("hidden");
    $("scheduleList").innerHTML = emptyState("Could not load plan.");
  }
}

async function addTask(event) {
  event.preventDefault();
  const button = $("taskSubmit");
  button.disabled = true;
  button.textContent = "Adding…";
  try {
    const due = $("taskDue").value;
    await api("/api/planner/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: $("taskTitle").value.trim(),
        notes: $("taskNotes").value.trim(),
        priority: $("taskPriority").value,
        dueAt: due ? new Date(due).toISOString() : undefined,
      }),
    });
    $("taskTitle").value = "";
    $("taskNotes").value = "";
    $("taskDue").value = "";
    showToast("Task added");
    await loadPlanner();
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Add task";
  }
}

async function finishTask(id) {
  try {
    await api(`/api/planner/tasks/${encodeURIComponent(id)}/done`, { method: "POST" });
    showToast("Task marked done");
    await loadPlanner();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function growSchedule() {
  const button = $("buildSchedule");
  button.disabled = true;
  button.textContent = "Growing…";
  try {
    const plan = await api("/api/planner/schedule", { method: "POST", body: JSON.stringify({}) });
    const data = await api("/api/planner");
    renderPlan(plan, data.tasks);
    showToast("Schedule grown");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Grow schedule";
  }
}

async function approveCalendarBlock(blockId) {
  try {
    const result = await api("/api/planner/approve", {
      method: "POST",
      body: JSON.stringify({ blockId }),
    });
    showToast(result.alreadyCreated ? "Already in Calendar" : "Added to Calendar");
    await loadPlanner();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function growSummary() {
  const button = $("buildSummary");
  button.disabled = true;
  button.textContent = "Growing…";
  try {
    const result = await api("/api/planner/summary", {
      method: "POST",
      body: JSON.stringify({}),
    });
    $("summaryResult").classList.remove("hidden");
    $("summaryDraftId").textContent = `Saved as Gmail draft ${result.draftId}`;
    $("summaryBody").textContent = result.markdown;
    showToast("Evening note saved to Gmail Drafts");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Grow evening note";
  }
}

function bindDraftButtons(container) {
  container.querySelectorAll("[data-draft]").forEach((button) => {
    button.addEventListener("click", () => {
      $("draftTarget").value = button.dataset.draft;
      $("draftInstructions").value = "";
      $("composer").scrollIntoView({ behavior: "smooth", block: "center" });
      createDraft(button.dataset.draft, "");
    });
  });
}

async function createDraft(target, instructions) {
  const button = $("draftSubmit");
  button.disabled = true;
  button.textContent = "Growing…";
  try {
    const draft = await api("/api/drafts", {
      method: "POST",
      body: JSON.stringify({ target, instructions }),
    });
    $("draftResult").classList.remove("hidden");
    $("draftSubject").textContent = draft.subject;
    $("draftTo").textContent = `To ${draft.to}`;
    $("draftId").textContent = `Draft ${draft.draftId}`;
    $("draftBody").textContent = draft.body;
    showToast("Draft saved to Gmail Drafts");
    await Promise.allSettled([loadStatus(), loadReminders()]);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Grow draft";
  }
}

async function growNewDraft(event) {
  event.preventDefault();
  const button = $("newDraftSubmit");
  button.disabled = true;
  button.textContent = "Growing…";
  try {
    const draft = await api("/api/drafts/new", {
      method: "POST",
      body: JSON.stringify({
        to: $("newDraftTo").value.trim(),
        subject: $("newDraftSubject").value.trim(),
        instructions: $("newDraftInstructions").value.trim(),
      }),
    });
    $("draftResult").classList.remove("hidden");
    $("draftSubject").textContent = draft.subject;
    $("draftTo").textContent = `To ${draft.to}`;
    $("draftId").textContent = `Draft ${draft.draftId}`;
    $("draftBody").textContent = draft.body;
    $("newDraftInstructions").value = "";
    showToast("New message saved to Gmail Drafts");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "Grow new message";
  }
}

async function syncMail() {
  showToast("Syncing your inbox…");
  try {
    const result = await api("/api/sync", { method: "POST" });
    showToast(`Synced ${result.threads} thread(s), ${result.newPending} reply reminder(s)`);
    await refreshAll();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function refreshAll() {
  await Promise.allSettled([loadStatus(), loadDigest(), loadImportant(), loadReminders(), loadPlanner()]);
}

function enterDashboard(section) {
  $("hero").classList.add("hidden");
  $("dashboard").classList.remove("hidden");
  requestAnimationFrame(() => $("dashboard").classList.remove("opacity-0"));
  refreshAll();
  if (section) {
    setTimeout(() => $(section)?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
  }
}

// --- Ambient sound (muted by default) ---------------------------------------
let audioContext;
let masterGain;

function toggleSound(button) {
  const wasPressed = button.getAttribute("aria-pressed") === "true";
  if (!audioContext) {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) {
      showToast("Ambient audio is unavailable in this browser", "error");
      return;
    }
    audioContext = new AudioCtor();
    const filter = audioContext.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 420;
    masterGain = audioContext.createGain();
    masterGain.gain.value = 0;
    filter.connect(masterGain).connect(audioContext.destination);
    for (const frequency of [110, 164.8, 220]) {
      const oscillator = audioContext.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      const voiceGain = audioContext.createGain();
      voiceGain.gain.value = 0.3;
      oscillator.connect(voiceGain).connect(filter);
      oscillator.start();
    }
  }
  void audioContext.resume();
  const now = audioContext.currentTime;
  masterGain.gain.cancelScheduledValues(now);
  masterGain.gain.linearRampToValueAtTime(wasPressed ? 0 : 0.035, now + 0.8);
  button.setAttribute("aria-pressed", String(!wasPressed));
}

// --- Wire up -----------------------------------------------------------------
$("enter").addEventListener("click", () => enterDashboard());
document.querySelectorAll("[data-goto]").forEach((button) => {
  button.addEventListener("click", () => enterDashboard(button.dataset.goto));
});
$("syncHero").addEventListener("click", syncMail);
$("syncHeroMobile").addEventListener("click", syncMail);
$("syncBtn").addEventListener("click", syncMail);
$("refreshDigest").addEventListener("click", loadDigest);
$("refreshPlanner").addEventListener("click", loadPlanner);
$("calendarLoadMore").addEventListener("click", loadMoreCalendar);
$("taskLoadMore").addEventListener("click", loadMoreTasks);
$("taskForm").addEventListener("submit", addTask);
$("buildSchedule").addEventListener("click", growSchedule);
$("buildSummary").addEventListener("click", growSummary);
$("sound").addEventListener("click", (event) => toggleSound(event.currentTarget));

// Help tooltips: hover, click/tap, and keyboard focus all open them.
const closeHelpTips = () => {
  document.querySelectorAll(".help-wrap.is-open").forEach((wrap) => wrap.classList.remove("is-open"));
};
document.querySelectorAll(".help-wrap").forEach((wrap) => {
  const open = () => {
    closeHelpTips();
    wrap.classList.add("is-open");
  };
  wrap.addEventListener("mouseenter", open);
  wrap.addEventListener("mouseleave", () => {
    if (!wrap.contains(document.activeElement)) wrap.classList.remove("is-open");
  });
  wrap.addEventListener("focusin", open);
  wrap.addEventListener("focusout", () => {
    if (!wrap.matches(":hover")) wrap.classList.remove("is-open");
  });
  wrap.addEventListener("click", (event) => {
    event.preventDefault();
    open();
  });
});
document.addEventListener("click", (event) => {
  if (event.target.closest(".help-wrap")) return;
  closeHelpTips();
  const active = document.activeElement;
  if (active?.classList.contains("help-tip")) active.blur();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closeHelpTips();
  const active = document.activeElement;
  if (active?.classList.contains("help-tip")) active.blur();
});

$("draftForm").addEventListener("submit", (event) => {
  event.preventDefault();
  createDraft($("draftTarget").value.trim(), $("draftInstructions").value.trim());
});
$("newDraftForm").addEventListener("submit", growNewDraft);

window.addEventListener("load", () => {
  setTimeout(() => {
    $("loader").classList.add("opacity-0");
    setTimeout(() => $("loader").remove(), 1000);
    $("hero").classList.remove("opacity-0");
  }, 400);
});
