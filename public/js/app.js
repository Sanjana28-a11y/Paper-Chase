(() => {
  function showToast(message, type = "info") {
    let region = document.querySelector(".toast-region");
    if (!region) {
      region = document.createElement("div");
      region.className = "toast-region";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      document.body.append(region);
    }

    const toast = document.createElement("div");
    toast.className = `toast${type === "success" ? " toast--success" : type === "error" ? " toast--error" : ""}`;
    toast.textContent = message;
    region.append(toast);
    window.setTimeout(() => toast.remove(), 3200);
  }

  async function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return;
    }

    const field = document.createElement("textarea");
    field.value = value;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    const copied = document.execCommand("copy");
    field.remove();
    if (!copied) throw new Error("Clipboard copy was not available.");
  }

  window.paperchaseToast = showToast;

  const navToggle = document.querySelector("[data-nav-toggle]");
  const sidebar = document.getElementById("app-sidebar");
  const backdrop = document.querySelector(".sidebar-backdrop");

  function setNavigationOpen(open) {
    const wasOpen = document.body.classList.contains("sidebar-open");
    document.body.classList.toggle("sidebar-open", open);
    if (navToggle) {
      navToggle.setAttribute("aria-expanded", String(open));
      navToggle.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    }
    if (backdrop) backdrop.tabIndex = open ? 0 : -1;
    if (sidebar && window.matchMedia("(max-width: 800px)").matches) sidebar.inert = !open;
    if (window.matchMedia("(max-width: 800px)").matches) document.body.style.overflow = open ? "hidden" : "";
    if (open) sidebar?.querySelector(".nav a")?.focus();
    else if (wasOpen && window.matchMedia("(max-width: 800px)").matches) navToggle?.focus();
  }

  if (navToggle && sidebar) {
    navToggle.addEventListener("click", () => {
      setNavigationOpen(navToggle.getAttribute("aria-expanded") !== "true");
    });
    backdrop?.addEventListener("click", () => setNavigationOpen(false));
    sidebar.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => setNavigationOpen(false)));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setNavigationOpen(false);
    });
    const updateNavigationMode = () => {
      if (window.matchMedia("(max-width: 800px)").matches) {
        sidebar.inert = !document.body.classList.contains("sidebar-open");
      } else {
        sidebar.inert = false;
        document.body.style.overflow = "";
      }
    };
    window.addEventListener("resize", updateNavigationMode);
    updateNavigationMode();
  }

  const currentPath = window.location.pathname;
  let activeNav = currentPath === "/" ? "dashboard" : "";
  if (currentPath.startsWith("/requests")) activeNav = "requests";
  else if (currentPath === "/clients") activeNav = "clients";
  else if (currentPath === "/templates") activeNav = "templates";
  else if (currentPath === "/outbox") activeNav = "outbox";
  else if (currentPath === "/mcp-info") activeNav = "mcp";
  else if (currentPath === "/settings") activeNav = "settings";
  document.querySelectorAll(".nav [data-nav]").forEach((link) => {
    if (link.dataset.nav === activeNav) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  document.querySelectorAll("[data-row-link]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("a,button,form,details,summary")) return;
      window.location.assign(row.dataset.rowLink);
    });
    row.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target === row) {
        event.preventDefault();
        window.location.assign(row.dataset.rowLink);
      }
    });
  });

  document.querySelectorAll("[data-dismiss]").forEach((button) => {
    button.addEventListener("click", () => {
      const target = document.querySelector(button.dataset.dismiss);
      if (target) target.hidden = true;
    });
  });

  document.querySelectorAll("[data-open-dialog]").forEach((button) => {
    button.addEventListener("click", () => document.querySelector(button.dataset.openDialog)?.showModal());
  });
  document.querySelectorAll("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog")?.close());
  });
  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const openDialog = document.querySelector("dialog[open]");
    if (openDialog) openDialog.close();
  });

  document.querySelectorAll("[data-confirm-form]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialog = document.querySelector(button.dataset.confirmDialog || "#confirm-dialog");
      if (!dialog) return;
      dialog.dataset.confirmForm = button.dataset.confirmForm;
      dialog.showModal();
    });
  });
  document.querySelectorAll("[data-confirm-submit]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialog = button.closest("dialog");
      const form = dialog?.dataset.confirmForm && document.querySelector(dialog.dataset.confirmForm);
      dialog?.close();
      form?.requestSubmit();
    });
  });

  const tabs = Array.from(document.querySelectorAll('[role="tab"][data-tab]'));
  if (tabs.length) {
    const requestedTab = new URLSearchParams(window.location.search).get("tab");
    const initialTab = tabs.find((item) => item.dataset.tab === requestedTab);
    if (initialTab) {
      tabs.forEach((item) => {
        const selected = item === initialTab;
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(item.getAttribute("aria-controls"));
        if (panel) panel.hidden = !selected;
      });
    }

    function selectTab(tab) {
      tabs.forEach((item) => {
        const selected = item === tab;
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(item.getAttribute("aria-controls"));
        if (panel) panel.hidden = !selected;
      });
      tab.focus();
    }

    async function loadActivityPage(pager, page, historyUrl, pushHistory) {
      const target = pager.dataset.partialUrl;
      const param = pager.dataset.pageParam || "page";
      const content = pager.closest(".activity-panel, .activity-page-card, .tab-panel")?.querySelector("#activity-content");
      if (!target || !content) return;
      const scrollPosition = window.scrollY;
      const container = pager.closest(".activity-panel, .activity-page-card, .tab-panel");
      container?.classList.add("is-loading");
      container?.setAttribute("aria-busy", "true");
      try {
        const response = await fetch(`${target}?${encodeURIComponent(param)}=${encodeURIComponent(page)}`, { headers: { "X-Requested-With": "fetch" } });
        if (!response.ok) throw new Error(`Activity request returned ${response.status}`);
        content.outerHTML = await response.text();
        if (pushHistory) window.history.pushState({ activity: true }, "", historyUrl);
        window.scrollTo(window.scrollX, scrollPosition);
      } catch (error) {
        showToast("Could not load activity. Use the page link to try again.", "error");
      } finally {
        container?.classList.remove("is-loading");
        container?.removeAttribute("aria-busy");
      }
    }
    document.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("[data-activity-pager] a[data-page]") : null;
      const pager = link?.closest("[data-activity-pager]");
      if (!link || !pager?.dataset.partialUrl) return;
      event.preventDefault();
      loadActivityPage(pager, link.dataset.page, link.href, true);
    });
    window.addEventListener("popstate", () => {
      document.querySelectorAll("[data-activity-pager][data-partial-url]").forEach((pager) => {
        const param = pager.dataset.pageParam || "page";
        const page = new URLSearchParams(window.location.search).get(param);
        if (page) loadActivityPage(pager, page, window.location.href, false);
      });
    });

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => selectTab(tab));
      tab.addEventListener("keydown", (event) => {
        let nextIndex = index;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        else return;
        event.preventDefault();
        selectTab(tabs[nextIndex]);
      });
    });
    document.querySelectorAll("[data-select-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        const tab = tabs.find((item) => item.dataset.tab === button.dataset.selectTab);
        if (tab) selectTab(tab);
      });
    });
  }

  function templateContent(id) {
    const template = document.getElementById(id);
    return template instanceof HTMLTemplateElement ? template.content.cloneNode(true) : null;
  }

  function renumberRows(container, rowSelector, fieldSelector, fieldData, namePrefix, numberSelector) {
    if (!container) return;
    container.querySelectorAll(rowSelector).forEach((row, index) => {
      row.querySelector(numberSelector)?.replaceChildren(document.createTextNode(String(index + 1)));
      row.querySelectorAll(fieldSelector).forEach((field) => {
        const key = field.dataset[fieldData];
        if (key) field.name = `${namePrefix}[${index}][${key}]`;
      });
    });
  }

  const documentList = document.querySelector("[data-document-list]");
  const documentRows = () => documentList ? Array.from(documentList.querySelectorAll("[data-document-row]")) : [];
  function addDocumentRow(name = "", description = "", required = "on") {
    const fragment = templateContent("wizard-document-template");
    if (!fragment || !documentList) return null;
    documentList.append(fragment);
    const row = documentRows().at(-1);
    if (!row) return null;
    row.querySelector('[data-document-field="name"]').value = name;
    row.querySelector('[data-document-field="description"]').value = description;
    row.querySelector('[data-document-field="required"]').value = required;
    reindexDocuments();
    return row;
  }
  function reindexDocuments() {
    renumberRows(documentList, "[data-document-row]", "[data-document-field]", "documentField", "documents", "[data-document-number]");
  }
  document.querySelector("[data-add-document-row]")?.addEventListener("click", () => addDocumentRow());
  document.querySelectorAll("[data-add-document]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!documentList) return;
      const emptyRow = documentRows().find((row) => !row.querySelector('[data-document-field="name"]').value.trim());
      if (emptyRow) emptyRow.querySelector('[data-document-field="name"]').value = button.dataset.addDocument || "";
      else addDocumentRow(button.dataset.addDocument || "");
    });
  });
  documentList?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest("[data-document-row]");
    if (!row) return;
    if (target.closest("[data-remove-document]")) row.remove();
    else {
      const direction = target.closest("[data-document-move]")?.dataset.documentMove;
      if (direction === "up" && row.previousElementSibling) documentList.insertBefore(row, row.previousElementSibling);
      if (direction === "down" && row.nextElementSibling) documentList.insertBefore(row.nextElementSibling, row);
    }
    reindexDocuments();
  });
  document.querySelector("[data-load-document-template]")?.addEventListener("change", (event) => {
    const select = event.currentTarget;
    const option = select.selectedOptions[0];
    if (!option?.dataset.items || !documentList) return;
    try {
      const items = JSON.parse(option.dataset.items);
      documentList.replaceChildren();
      items.forEach((item) => addDocumentRow(typeof item === "string" ? item : item.name, item.description || "", item.required === false ? "off" : "on"));
    } catch {
      showToast("Could not load this document list.", "error");
    }
  });

  const newClientList = document.querySelector("[data-new-client-list]");
  function reindexClients() {
    renumberRows(newClientList, "[data-new-client-row]", "[data-new-client-field]", "newClientField", "new_clients", "[data-new-client-number]");
  }
  document.querySelector("[data-add-client-row]")?.addEventListener("click", () => {
    const fragment = templateContent("wizard-client-template");
    if (!fragment || !newClientList) return;
    newClientList.append(fragment);
    reindexClients();
  });
  newClientList?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("[data-remove-client-row]")) return;
    target.closest("[data-new-client-row]")?.remove();
    reindexClients();
  });
  const clientPickerRows = Array.from(document.querySelectorAll("[data-client-picker-row]"));
  const clientSearch = document.querySelector("[data-client-picker-search]");
  const selectedClientChips = document.querySelector("[data-selected-client-chips]");
  function updateClientPicker() {
    const query = clientSearch?.value.trim().toLowerCase() || "";
    clientPickerRows.forEach((row) => { row.hidden = !row.dataset.search?.includes(query); });
    if (selectedClientChips) {
      selectedClientChips.replaceChildren();
      document.querySelectorAll('.client-picker-row input[type="checkbox"]:checked').forEach((checkbox) => {
        const row = checkbox.closest(".client-picker-row");
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "selected-client-chip";
        chip.textContent = row.querySelector("strong")?.textContent || checkbox.value;
        chip.setAttribute("aria-label", `Remove ${chip.textContent} from this request`);
        chip.addEventListener("click", () => {
          checkbox.checked = false;
          updateClientPicker();
        });
        selectedClientChips.append(chip);
      });
      const count = document.querySelector("[data-selected-client-count]");
      if (count) count.textContent = `${document.querySelectorAll('.client-picker-row input[type="checkbox"]:checked').length} selected`;
    }
  }
  clientSearch?.addEventListener("input", updateClientPicker);
  document.querySelectorAll('.client-picker-row input[type="checkbox"]').forEach((checkbox) => checkbox.addEventListener("change", updateClientPicker));
  document.querySelector("[data-select-all-clients]")?.addEventListener("click", () => {
    clientPickerRows.forEach((row) => {
      const checkbox = row.querySelector('input[type="checkbox"]');
      if (checkbox && !row.hidden) checkbox.checked = true;
    });
    updateClientPicker();
  });
  updateClientPicker();

  const scheduleList = document.querySelector("[data-schedule-list]");
  const scheduleRows = () => scheduleList ? Array.from(scheduleList.querySelectorAll("[data-schedule-row]")) : [];
  const defaultScheduleBody = "Hi {{client_name}},\n\nPlease upload the documents we still need:\n\n{{missing_list}}\n\nSecure upload link: {{upload_link}}\n\nThank you,\n{{firm_name}}";
  function reindexSchedule() {
    renumberRows(scheduleList, "[data-schedule-row]", "[data-step-field]", "stepField", "steps", "[data-step-number]");
    updateScheduleDates();
  }
  function addScheduleStep(values = {}) {
    const fragment = templateContent("wizard-step-template");
    if (!fragment || !scheduleList) return null;
    scheduleList.append(fragment);
    const row = scheduleRows().at(-1);
    if (!row) return null;
    const defaults = {
      kind: "reminder", anchor: "due_date", offset: "-7", repeat_every_days: "",
      subject: "Reminder: documents needed by {{due_date}}", enabled: "on", body: defaultScheduleBody
    };
    Object.entries({ ...defaults, ...values }).forEach(([key, value]) => {
      const field = row.querySelector(`[data-step-field="${key}"]`);
      if (field) field.value = value;
    });
    reindexSchedule();
    return row;
  }
  document.querySelector("[data-add-schedule-step]")?.addEventListener("click", () => addScheduleStep());
  scheduleList?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("[data-remove-step]")) return;
    target.closest("[data-schedule-row]")?.remove();
    reindexSchedule();
  });
  function setSchedulePreset(preset) {
    if (!scheduleList) return;
    if (preset === "custom") return;
    const presets = {
      gentle: [
        { offset: "-7", subject: "A week to go: {{missing_list}}" },
        { offset: "-2", subject: "Friendly reminder: {{missing_list}}" },
        { offset: "0", kind: "final_notice", subject: "Due today: {{missing_list}}" }
      ],
      standard: [
        { offset: "-14", subject: "Two weeks to go: {{missing_list}}" },
        { offset: "-7", subject: "One week to go: {{missing_list}}" },
        { offset: "-3", subject: "Three days to go: {{missing_list}}" },
        { offset: "-1", subject: "Due tomorrow: {{missing_list}}" },
        { offset: "0", kind: "final_notice", subject: "Due today: {{missing_list}}" },
        { offset: "2", kind: "escalate_to_firm", subject: "Escalation: documents overdue" }
      ],
      persistent: [
        { anchor: "activation", offset: "0", repeat_every_days: "2", subject: "Reminder: {{missing_list}}" },
        { anchor: "due_date", offset: "1", repeat_every_days: "1", kind: "final_notice", subject: "Overdue: {{missing_list}}" }
      ]
    };
    scheduleList.replaceChildren();
    (presets[preset] || []).forEach((step) => addScheduleStep(step));
  }
  document.querySelectorAll("[data-schedule-preset]").forEach((button) => {
    button.addEventListener("click", () => setSchedulePreset(button.dataset.schedulePreset));
  });

  const wizardCard = document.querySelector("[data-schedule-due-date]");
  function updateScheduleDates() {
    if (!scheduleList || !wizardCard) return;
    const due = document.querySelector('[name="due_date"]')?.value || wizardCard.dataset.scheduleDueDate;
    const activation = document.querySelector('[name="start_date"]')?.value || wizardCard.dataset.scheduleStartDate;
    const format = (date) => new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
    const difference = (first, second) => Math.round((new Date(`${first}T12:00:00Z`) - new Date(`${second}T12:00:00Z`)) / 86400000);
    scheduleRows().forEach((row) => {
      const anchor = row.querySelector('[data-step-field="anchor"]')?.value || "due_date";
      const offset = Number(row.querySelector('[data-step-field="offset"]')?.value || 0);
      const base = anchor === "activation" ? activation : due;
      const output = row.querySelector("[data-step-fire-date]");
      const warning = row.querySelector("[data-step-warning]");
      const timing = row.querySelector("[data-timing-copy]");
      if (timing) timing.textContent = offset < 0 ? `${Math.abs(offset)} days before ${anchor === "activation" ? "activation" : "the due date"}` : offset === 0 ? `On ${anchor === "activation" ? "activation" : "the due date"}` : `${offset} days after ${anchor === "activation" ? "activation" : "the due date"}`;
      if (warning) warning.textContent = "";
      if (!base || !/^\d{4}-\d{2}-\d{2}$/.test(base)) {
        if (output) { output.textContent = "after activation date is set"; output.dataset.stepFireDate = ""; }
        return;
      }
      const fire = new Date(`${base}T12:00:00Z`);
      fire.setUTCDate(fire.getUTCDate() + offset);
      const fireDate = fire.toISOString().slice(0, 10);
      if (output) { output.textContent = format(fireDate); output.dataset.stepFireDate = fireDate; }
      if (warning) {
        if (fireDate < wizardCard.dataset.simToday) warning.textContent = "This date is in the past.";
        else if (due && difference(fireDate, due) > 30) warning.textContent = "More than 30 days after the due date.";
      }
    });
  }
  scheduleList?.addEventListener("input", updateScheduleDates);
  scheduleList?.addEventListener("change", updateScheduleDates);
  document.querySelector('[name="due_date"]')?.addEventListener("change", updateScheduleDates);
  document.querySelector('[name="start_date"]')?.addEventListener("change", updateScheduleDates);
  reindexSchedule();
  const startModeInputs = Array.from(document.querySelectorAll('[name="start_mode"]'));
  const startDateInput = document.querySelector('[name="start_date"]');
  function updateStartDateInput() {
    if (!startDateInput || !startModeInputs.length) return;
    const scheduled = startModeInputs.find((input) => input.checked)?.value === "scheduled";
    startDateInput.disabled = !scheduled;
    startDateInput.required = scheduled;
  }
  startModeInputs.forEach((input) => input.addEventListener("change", updateStartDateInput));
  updateStartDateInput();

  const emailTemplateSelect = document.querySelector("[data-email-template]");
  emailTemplateSelect?.addEventListener("change", () => {
    const option = emailTemplateSelect.selectedOptions[0];
    const subject = document.querySelector('[name="initial_subject"]');
    const body = document.querySelector('[name="initial_body"]');
    if (!option?.dataset.subject || !subject || !body) return;
    subject.value = option.dataset.subject;
    body.value = option.dataset.body || "";
  });
  document.querySelector("[data-message-tone]")?.addEventListener("change", (event) => {
    const subject = document.querySelector('[name="initial_subject"]');
    const body = document.querySelector('[name="initial_body"]');
    if (!subject || !body) return;
    const templates = {
      friendly: ["Documents needed by {{due_date}}", "Hi {{client_name}},\n\nPlease upload the documents listed below by {{due_date}}. If you have any questions, just reply to this email.\n\n{{missing_list}}\n\nUpload securely: {{upload_link}}\n\nThank you,\n{{firm_name}}"],
      professional: ["Request for documents by {{due_date}}", "Dear {{client_name}},\n\nPlease provide the following documents by {{due_date}}:\n\n{{missing_list}}\n\nSecure upload link: {{upload_link}}\n\nRegards,\n{{firm_name}}"],
      firm: ["Action required: documents due {{due_date}}", "Hello {{client_name}},\n\nPlease submit the following documents by {{due_date}} so we can proceed:\n\n{{missing_list}}\n\nUpload securely: {{upload_link}}\n\nThank you,\n{{firm_name}}"]
    };
    [subject.value, body.value] = templates[event.currentTarget.value] || templates.friendly;
  });

  const wizardForm = document.querySelector("[data-wizard-form]");
  if (wizardForm) {
    let dirty = false;
    wizardForm.addEventListener("input", () => { dirty = true; });
    wizardForm.addEventListener("change", () => { dirty = true; });
    wizardForm.addEventListener("submit", () => { dirty = false; });
    window.addEventListener("beforeunload", (event) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = "";
    });
  }

  const previewButton = document.querySelector("[data-preview-email]");
  previewButton?.addEventListener("click", async () => {
    const form = previewButton.closest("form");
    const requestId = form?.action.match(/\/requests\/(\d+)\//)?.[1];
    const clientId = document.querySelector("[data-preview-client]")?.value;
    const subject = form?.querySelector('[name="initial_subject"], [name="subject"]')?.value || "";
    const body = form?.querySelector('[name="initial_body"], [name="body"]')?.value || "";
    if (!requestId || !clientId) {
      showToast("Add or select a client before previewing.", "error");
      return;
    }
    previewButton.disabled = true;
    try {
      const response = await fetch(`/requests/${requestId}/preview-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csrf: form.querySelector('[name="csrf"]')?.value, client_id: clientId, subject, body })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not render the email.");
      const dialog = document.getElementById("wizard-email-preview") || document.getElementById("email-preview-dialog");
      if (!dialog) throw new Error("Email preview dialog is unavailable.");
      const wizardPreview = dialog.id === "wizard-email-preview";
      dialog.querySelector(wizardPreview ? "[data-wizard-preview-to]" : "[data-preview-to-output]")?.replaceChildren(document.createTextNode(result.to));
      dialog.querySelector(wizardPreview ? "[data-wizard-preview-subject]" : "[data-preview-subject-output]")?.replaceChildren(document.createTextNode(result.subject));
      dialog.querySelector(wizardPreview ? "[data-wizard-preview-body]" : "[data-preview-body-output]")?.replaceChildren(document.createTextNode(result.body));
      dialog.showModal();
    } catch (error) {
      showToast(error.message || "Could not render the email.", "error");
    } finally {
      previewButton.disabled = false;
    }
  });

  document.querySelector("[data-client-csv]")?.addEventListener("change", async (event) => {
    const file = event.currentTarget.files?.[0];
    const form = event.currentTarget.closest("form");
    if (!file || !form) return;
    try {
      form.querySelector('[name="source"]').value = await file.text();
      form.querySelector('[name="format"]').value = "csv";
    } catch {
      showToast("Could not read the CSV file.", "error");
    }
  });
  document.querySelectorAll("[data-client-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialog = document.getElementById("edit-client-dialog");
      const form = dialog?.querySelector("[data-client-edit-form]");
      if (!dialog || !form) return;
      form.action = `/clients/${button.dataset.id}/update`;
      Object.entries(button.dataset).forEach(([key, value]) => {
        const field = form.querySelector(`[data-client-field="${key}"]`);
        if (field) field.value = value || "";
      });
      dialog.showModal();
    });
  });
  document.querySelectorAll("[data-client-archive]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialog = document.getElementById("archive-client-dialog");
      const form = dialog?.querySelector("[data-archive-client-form]");
      if (!dialog || !form) return;
      form.action = `/clients/${button.dataset.id}/archive`;
      dialog.querySelector("[data-archive-client-copy]").textContent = Number(button.dataset.activeRequests) > 0
        ? `${button.dataset.name} is on active requests. Archiving hides them from future work but keeps uploaded files and request history.`
        : "Existing request history and uploaded files will be preserved.";
      dialog.showModal();
    });
  });
  document.addEventListener("submit", (event) => {
    const form = event.target;
    const submitter = event.submitter;
    const message = submitter?.dataset.confirm || form.dataset.confirm;
    if (message && !window.confirm(message)) event.preventDefault();
  });

  const matrixRows = Array.from(document.querySelectorAll("[data-client-row]"));
  const search = document.getElementById("client-search");
  const filter = document.getElementById("matrix-filter");
  const noMatrixResults = document.getElementById("matrix-no-results");
  function filterMatrix() {
    if (!matrixRows.length) return;
    const query = search?.value.trim().toLowerCase() || "";
    const filterValue = filter?.value || "all";
    let visibleCount = 0;
    matrixRows.forEach((row) => {
      const matchesName = row.dataset.clientName.includes(query);
      const matchesFilter = filterValue === "all"
        || (filterValue === "missing" && row.dataset.missing === "true")
        || (filterValue === "complete" && row.dataset.status === "complete")
        || (filterValue === "escalated" && row.dataset.escalated === "true");
      row.hidden = !(matchesName && matchesFilter);
      if (!row.hidden) visibleCount += 1;
    });
    if (noMatrixResults) noMatrixResults.hidden = visibleCount > 0;
  }
  search?.addEventListener("input", filterMatrix);
  filter?.addEventListener("change", filterMatrix);

  const submissionDialog = document.getElementById("submission-dialog");
  const reviewForm = document.getElementById("review-form");
  const reviewReason = reviewForm?.querySelector('[name="reject_reason"]');
  document.querySelectorAll("[data-submission-id]").forEach((cell) => {
    cell.addEventListener("click", () => {
      if (!submissionDialog || !reviewForm) return;
      submissionDialog.querySelector("[data-submission-file]").textContent = cell.dataset.fileName || "";
      submissionDialog.querySelector("[data-submission-context]").textContent = `${cell.dataset.clientName} · ${cell.dataset.documentName}`;
      const status = cell.dataset.reviewStatus || "pending";
      const statusBadge = submissionDialog.querySelector("[data-submission-status]");
      statusBadge.className = `badge ${status === "accepted" ? "success" : status === "rejected" ? "danger" : "warning"}`;
      statusBadge.textContent = status === "pending" ? "Awaiting review" : status;
      const download = submissionDialog.querySelector("[data-submission-download]");
      download.href = cell.dataset.downloadUrl || "#";
      reviewForm.action = `/submissions/${cell.dataset.submissionId}/review`;
      reviewForm.querySelector('[name="review_status"]').value = "";
      if (reviewReason) {
        reviewReason.value = "";
        reviewReason.required = false;
        reviewReason.setCustomValidity("");
      }
      submissionDialog.showModal();
    });
  });
  reviewForm?.addEventListener("submit", (event) => {
    const status = event.submitter?.dataset.reviewStatus;
    if (!status) return;
    reviewForm.querySelector('[name="review_status"]').value = status;
    if (reviewReason) {
      reviewReason.required = status === "rejected";
      if (status === "rejected" && !reviewReason.value.trim()) {
        event.preventDefault();
        reviewReason.setCustomValidity("Add a reason so the client knows what to fix.");
        reviewReason.reportValidity();
      } else {
        reviewReason.setCustomValidity("");
      }
    }
  });
  reviewReason?.addEventListener("input", () => reviewReason.setCustomValidity(""));

  document.querySelectorAll("[data-preview-subject]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialog = document.getElementById("email-preview-dialog");
      if (!dialog) return;
      const decode = (value) => {
        try { return decodeURIComponent(value || ""); } catch { return value || ""; }
      };
      const values = {
        client_name: "Alex Client",
        firm_name: document.querySelector(".account-copy strong")?.textContent || "Your firm",
        due_date: document.querySelector(".request-due-line time")?.textContent || "the due date",
        days_left: "7",
        missing_list: "• Bank statement\n• Sales invoices",
        upload_link: `${window.location.origin}/u/example`
      };
      const renderSample = (template) => template.replace(/\{\{(client_name|firm_name|due_date|days_left|missing_list|upload_link)\}\}/g, (match, key) => values[key] || match);
      dialog.querySelector("[data-preview-subject-output]").textContent = renderSample(decode(button.dataset.previewSubject));
      dialog.querySelector("[data-preview-body-output]").textContent = renderSample(decode(button.dataset.previewBody));
      dialog.showModal();
    });
  });

  const outboxDialog = document.getElementById("outbox-dialog");
  function openEmailRow(row) {
    if (!outboxDialog) return;
    const decode = (value) => {
      try { return decodeURIComponent(value || ""); } catch { return value || ""; }
    };
    outboxDialog.querySelector("[data-email-to-output]").textContent = row.dataset.emailTo || "";
    outboxDialog.querySelector("[data-email-subject-output]").textContent = row.dataset.emailSubject || "";
    outboxDialog.querySelector("[data-email-body-output]").textContent = decode(row.dataset.emailBody);
    const status = outboxDialog.querySelector("[data-email-status-output]");
    status.textContent = row.dataset.emailStatus || "";
    status.className = `badge ${row.dataset.emailStatus === "sent" ? "success" : row.dataset.emailStatus === "failed" ? "danger" : "warning"}`;
    const created = outboxDialog.querySelector("[data-email-created-output]");
    created.dateTime = row.dataset.emailCreated || "";
    created.textContent = row.dataset.emailCreatedLabel || "";
    created.title = row.dataset.emailCreatedLabel || "";
    outboxDialog.showModal();
  }
  document.querySelectorAll("[data-email-row]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.closest("a,button")) {
        if (!event.target.closest("[data-open-email]")) return;
      }
      openEmailRow(row);
    });
    row.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target === row) {
        event.preventDefault();
        openEmailRow(row);
      }
    });
  });

  let activeMessageEditor = null;
  document.querySelectorAll('.schedule-form textarea[name="body"], .email-schedule-form textarea[name="initial_body"], .initial-email-form textarea[name="body"]').forEach((textarea) => {
    textarea.addEventListener("focus", () => { activeMessageEditor = textarea; });
  });
  document.querySelectorAll("[data-insert-placeholder]").forEach((button) => {
    button.addEventListener("click", () => {
      const target = activeMessageEditor || document.querySelector('.schedule-form textarea[name="body"], .email-schedule-form textarea[name="initial_body"], .initial-email-form textarea[name="body"]');
      if (!target) return;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      target.setRangeText(button.dataset.insertPlaceholder, start, end, "end");
      target.focus();
      target.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });

  document.querySelectorAll("[data-progress]").forEach((bar) => {
    const percent = Math.max(0, Math.min(100, Number(bar.dataset.progress) || 0));
    bar.style.width = `${percent}%`;
  });

  document.querySelectorAll("[data-upload-form]").forEach((form) => {
    const fileInput = form.querySelector('input[type="file"]');
    const submitButton = form.querySelector('button[type="submit"]');
    const selectedFile = form.querySelector("[data-selected-file]");
    const progress = form.querySelector("progress");

    fileInput?.addEventListener("change", () => {
      const files = Array.from(fileInput.files || []);
      if (selectedFile) selectedFile.textContent = files.map((file) => file.name).join(", ");
      if (submitButton) submitButton.disabled = files.length === 0;
    });

    form.addEventListener("submit", (event) => {
      if (!window.XMLHttpRequest || !window.FormData) return;
      event.preventDefault();
      if (!fileInput?.files?.length) {
        fileInput?.reportValidity();
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open("POST", form.action);
      if (progress) {
        progress.hidden = false;
        progress.value = 0;
      }
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = "Uploading…";
      }
      xhr.upload.addEventListener("progress", (uploadEvent) => {
        if (uploadEvent.lengthComputable && progress) progress.value = Math.round(uploadEvent.loaded / uploadEvent.total * 100);
      });
      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 400) {
          showToast("Upload received. Refreshing your checklist.", "success");
          window.location.reload();
          return;
        }
        const responseMessage = xhr.responseText.trim();
        const friendlyMessage = responseMessage.length > 0
          && responseMessage.length <= 180
          && !/[<>]/.test(responseMessage)
          ? responseMessage
          : "Upload failed. Check the file type and size, then try again.";
        showToast(friendlyMessage, "error");
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = "Upload";
        }
        if (progress) progress.hidden = true;
      });
      xhr.addEventListener("error", () => {
        showToast("Upload failed because of a connection problem. Please try again.", "error");
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = "Upload";
        }
        if (progress) progress.hidden = true;
      });
      xhr.send(new FormData(form));
    });
  });

  document.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest("[data-copy]");
    if (!button) return;

    try {
      await copyText(button.dataset.copy || "");
      showToast(button.dataset.copyMessage || "Copied to clipboard", "success");
    } catch (error) {
      showToast("Could not copy. Select and copy the text instead.", "error");
    }
  });
})();
