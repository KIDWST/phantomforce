const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

function suggestedValue(value, limit) {
  return typeof value === "string" && value.length <= limit && !/[\p{Cc}\u2028\u2029]/u.test(value)
    ? value.trim() : "";
}

const contactConflicts = {
  JOB_CLIENT_EXISTS: "A saved client already uses this billing email. Choose that client in the project.",
  JOB_CLIENT_EMAIL_AMBIGUOUS: "More than one CRM contact uses this email. Check Clients before making another record.",
  JOB_CLIENT_EMAIL_NOT_ACTIVE: "A CRM contact already uses this email. Review it in Clients.",
  JOB_CLIENT_RETRY_CONFLICT: "The original client save could not be checked. Refresh the saved clients before continuing.",
  JOB_CLIENT_REPLAY_UNAVAILABLE: "The original client is unavailable. Review the saved client list before continuing.",
};

export function mountProjectClientCreate(root, { suggested, isCurrent, save, onSaved, onExisting, onState }) {
  const add = root.querySelector("[data-job-client-add]");
  const status = root.querySelector("[data-job-client-status]");
  const slot = root.querySelector("[data-job-client-fields]");
  let editor, attempt = null, saving = false, request;
  const current = () => root.isConnected && isCurrent();
  const report = text => { status.textContent = text; };

  function controlState() {
    const locked = Boolean(attempt);
    for (const input of editor.querySelectorAll("input")) input.disabled = locked;
    const button = editor.querySelector("[data-job-client-save]");
    button.disabled = saving;
    button.textContent = saving ? "Saving client…" : locked ? "Retry original client save" : "Save client";
    editor.querySelector("[data-job-client-cancel]").disabled = locked;
    editor.setAttribute("aria-busy", String(saving));
    onState({ open: true, locked });
  }

  function close(restoreFocus) {
    if (!editor) return;
    slot.replaceChildren();
    editor = null;
    add.hidden = false;
    add.setAttribute("aria-expanded", "false");
    onState({ open: false, locked: false });
    if (restoreFocus) add.focus();
  }

  function open() {
    if (!current() || editor || add.disabled) return;
    report("");
    slot.innerHTML = '<fieldset data-job-client-editor class="business-form-grid"><legend>New client</legend>' +
      '<label>Name<input name="jobClientName" maxlength="160" value="' + escape(suggestedValue(suggested?.name, 160)) + '"></label>' +
      '<label>Company (optional)<input name="jobClientCompany" maxlength="180" value="' + escape(suggestedValue(suggested?.company, 180)) + '"></label>' +
      '<label>Billing email (optional)<input type="email" name="jobClientEmail" maxlength="200" value="' + escape(suggestedValue(suggested?.email, 200)) + '"></label>' +
      '<div class="business-form-footer business-form-wide">' +
        '<button type="button" class="business-button business-button-primary" data-job-client-save>Save client</button>' +
        '<button type="button" class="business-button business-button-subtle" data-job-client-cancel>Cancel</button>' +
      '</div></fieldset>';
    editor = slot.firstElementChild;
    add.hidden = true;
    add.setAttribute("aria-expanded", "true");
    controlState();
    editor.querySelector('[name="jobClientName"]').focus();
  }

  async function submit() {
    if (!current() || !editor || saving) return;
    if (!attempt) {
      const name = editor.querySelector('[name="jobClientName"]');
      const company = editor.querySelector('[name="jobClientCompany"]');
      const email = editor.querySelector('[name="jobClientEmail"]');
      if (!name.value.trim()) {
        report("Enter the client’s name.");
        name.focus();
        return;
      }
      if (!email.reportValidity()) return;
      attempt = Object.freeze({
        requestId: crypto.randomUUID(),
        name: name.value.trim(),
        organization: company.value.trim(),
        email: email.value.trim().toLowerCase(),
      });
    }

    saving = true;
    request = new AbortController();
    controlState();
    report("");
    try {
      const result = await save(attempt, request.signal);
      if (!current()) return;
      if (result.ok) {
        const contact = result.contact;
        attempt = null;
        close(false);
        onSaved(contact);
        report("Client saved and selected.");
      } else if (result.uncertain) {
        report("The client save could not be confirmed. Retry the original save.");
      } else {
        attempt = null;
        const message = contactConflicts[result.code] || result.error || "The client could not be saved.";
        if (result.code === "JOB_CLIENT_EXISTS") {
          close(false);
          onExisting();
        }
        report(message);
      }
    } catch {
      if (current()) report("The client save could not be confirmed. Retry the original save.");
    } finally {
      request = null;
      saving = false;
      if (current() && editor) controlState();
    }
  }

  add.addEventListener("click", open);
  slot.addEventListener("click", event => {
    if (!current()) return;
    if (event.target.closest("[data-job-client-save]")) void submit();
    else if (event.target.closest("[data-job-client-cancel]") && !attempt) {
      close(true);
      report("");
    }
  });
  slot.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target.matches("input")) {
      event.preventDefault();
      void submit();
    }
  });

  return {
    sync() { if (current() && editor) controlState(); },
    destroy() { request?.abort(); },
  };
}
