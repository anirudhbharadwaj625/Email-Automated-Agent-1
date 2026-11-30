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
}

async function loadReminders() {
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
  await Promise.allSettled([loadStatus(), loadDigest(), loadImportant(), loadReminders()]);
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

window.addEventListener("load", () => {
  setTimeout(() => {
    $("loader").classList.add("opacity-0");
    setTimeout(() => $("loader").remove(), 1000);
    $("hero").classList.remove("opacity-0");
  }, 400);
});
