"use strict";

const projectAccess = (() => {
  const get = id => document.getElementById(id);
  const dialog = get("project-dialog");
  const form = get("project-action");
  const fields = get("project-fields");
  const save = get("save-project");
  const cancel = get("cancel-project");
  const search = get("project-search");
  const notice = get("project-notice");
  const labels = { approved: "Godkendt", rejected: "Afvist", suspended: "Sat på pause", pending: "Afventer" };
  const time = new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short" });
  let data, selected = "mine", submit, busy = false, revision = 0;
  const expanded = new Set();

  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }

  function button(text, fn, cls = "secondary") {
    const el = node("button", text, "button " + cls);
    el.type = "button";
    el.addEventListener("click", fn);
    return el;
  }

  async function request(body) {
    const result = await fetch("./api/projects", {
      cache: "no-store",
      ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(14000),
    });
    if (result.status === 401) location.replace("./login#projekter");
    const reply = await result.json().catch(() => null);
    if (!result.ok || !reply) throw new Error(reply?.error || "Kunne ikke hente projekter. Prøv igen.");
    return reply;
  }

  async function reload() {
    const rev = ++revision;
    get("reload-projects").disabled = true;
    try {
      const current = await request();
      if (rev !== revision) return;
      data = current;
      if (!data.me.canApprove) selected = "mine";
      const banner = get("project-mode");
      banner.dataset.mode = data.mode;
      banner.hidden = false;
      banner.replaceChildren(node("strong", data.mode === "audit" ? "Observation" : "Skrivekontrol aktiv"),
        node("span", data.mode === "audit"
          ? "Explore og eksterne MQTT-klienter kan stadig sende uden godkendelse. Brokeren registrerer, hvad der ville blive afvist."
          : "Kun gruppen og dens enheder kan skrive på godkendte stier. Eksterne afsendere skal bruge en enhedsnøgle via TLS eller WSS. Klassens demo er åben."));
      renderTabs();
      render();
    } catch (error) {
      notice.textContent = error.message;
      if (!data) get("project-subtitle").textContent = "Tryk på Opdatér for at prøve igen.";
    } finally {
      if (rev === revision) get("reload-projects").disabled = false;
    }
  }

  function renderTabs() {
    const tabs = [["mine", "Mine projekter"]];
    get("project-tabs").hidden = !data.me.canApprove;
    if (data.me.canApprove) {
      const waiting = data.projects.filter(p => p.status === "pending").length;
      tabs.push(["pending", "Anmodninger (" + waiting + ")"], ["all", "Alle projekter"], ["audit", "Skriveforsøg"]);
    }
    get("project-tabs").replaceChildren(...tabs.map(([key, title]) => {
      const tab = button(title, () => {
        selected = key;
        search.value = "";
        renderTabs();
        render();
        get("project-tabs").querySelector('[aria-pressed="true"]').focus();
      }, "");
      tab.className = "";
      tab.setAttribute("aria-pressed", selected === key);
      return tab;
    }));
  }

  function field(name, label, placeholder, maxLength, optional = false) {
    const wrap = node("label", null, "filter-group");
    const input = node(maxLength > 120 ? "textarea" : "input");
    input.name = name;
    input.placeholder = placeholder;
    input.required = !optional;
    input.maxLength = maxLength;
    input.autocomplete = "off";
    wrap.append(node("span", label), input);
    fields.append(wrap);
    return input;
  }

  function open(title, actionText, handler) {
    fields.replaceChildren();
    get("project-action-title").textContent = title;
    get("project-error").textContent = "";
    save.textContent = actionText;
    save.hidden = !actionText;
    cancel.textContent = actionText ? "Annuller" : "Luk";
    submit = handler;
    if (!dialog.open) dialog.showModal();
    queueMicrotask(() => (fields.querySelector("input,textarea") || (actionText ? save : cancel)).focus());
  }

  function showSecret(title, description, entries) {
    open(title, "");
    fields.append(node("p", description));
    for (const [label, value] of entries) {
      const row = node("div", null, "project-copy");
      const code = node("code", value);
      const copy = button("Kopiér", async () => {
        try {
          await navigator.clipboard.writeText(value);
          copy.textContent = "Kopieret";
        } catch {
          get("project-error").textContent = "Markér og kopiér teksten manuelt.";
        }
      });
      copy.setAttribute("aria-label", "Kopiér " + label.toLowerCase());
      row.append(node("strong", label), code, copy);
      fields.append(row);
    }
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !submit) return;
    busy = save.disabled = cancel.disabled = true;
    get("project-error").textContent = "";
    try {
      await submit(Object.fromEntries(new FormData(form)));
    } catch (error) {
      get("project-error").textContent = error.message;
    } finally {
      busy = save.disabled = cancel.disabled = false;
    }
  };
  dialog.addEventListener("cancel", e => { if (busy) e.preventDefault(); });
  dialog.addEventListener("close", () => { fields.replaceChildren(); submit = null; });
  cancel.onclick = () => dialog.close();

  async function act(body, message) {
    const result = await request(body);
    if (result.code) {
      showSecret("Invitér til " + body.root, "Del denne engangskode privat med én fra gruppen. Den udløber efter 15 minutter.", [["Gruppekode", result.code]]);
    } else if (result.password) {
      showSecret("Enhedsnøgle til " + body.root,
        "Gem nøglen nu. Den vises kun én gang. Brug den på enheden med certifikatkontrol. Hold den ude af Git og browserkode.",
        [["MQTT med TLS", data.domain + ":8883"], ["Brugernavn", result.username], ["Adgangsnøgle", result.password]]);
    } else {
      dialog.close();
    }
    if (body.action === "request" || body.action === "join") {
      selected = "mine";
      search.value = "";
    }
    notice.textContent = message;
    await reload();
  }

  function confirmAction(p, action, title, actionText, detail, extra = {}, note = false) {
    open(title, actionText, values => act({ action, root: p.root, ...extra, ...values }, "Projektet er opdateret."));
    fields.append(node("code", p.root + "/#"), node("p", detail));
    if (note) field("note", "Besked til gruppen (valgfri)", "Skriv en kort begrundelse", 300, true);
  }

  get("request-project").onclick = () => {
    open("Anmod om en projektsti", "Send anmodning", values => act(
      { action: "request", ...values }, "Anmodning sendt. Du kan følge status under Mine projekter."));
    field("title", "Projektnavn", "Drivhus i H3", 100);
    const root = field("root", "Rodsti", "h3-drivhus", 48);
    root.pattern = "[A-Za-z0-9][A-Za-z0-9_\\-]{1,47}";
    root.title = "Brug 2–48 bogstaver fra A til Z, tal, bindestreg eller understregning. Begynd med et bogstav eller tal.";
    root.spellcheck = false;
    root.autocapitalize = "none";
    const preview = node("code", "h3-drivhus/sensor/temperatur");
    root.oninput = () => { preview.textContent = (root.value || root.placeholder) + "/sensor/temperatur"; };
    fields.append(node("p", "Skriv kun første led. Et topic i projektet kan fx være"), preview);
    field("description", "Hold og formål (valgfrit)", "H3, gruppe 7. Vi måler temperatur og fugt i drivhuset.", 500, true);
  };

  get("join-project").onclick = () => {
    open("Bliv medlem af en gruppe", "Tilmeld", values => act(
      { action: "join", code: values.code.trim() }, "Du er nu med i projektgruppen."));
    field("code", "Gruppekode fra projektets ejer", "Indsæt engangskoden", 64);
  };

  function newTopic(p) {
    open("Nyt topic", "Åbn i Send besked", ({ suffix }) => {
      const topic = p.root + "/" + suffix.trim();
      if (!suffix.trim() || /[+#\0]/.test(topic)) throw new Error("Vælg et konkret topic uden + og #.");
      if (composer.sending) throw new Error("Vent på den igangværende afsendelse.");
      dialog.close();
      openPublishTopic(topic);
    });
    const suffix = field("suffix", "Emne under " + p.root + "/", "sensor/temperatur", 511 - p.root.length);
    suffix.autocapitalize = "none";
    suffix.spellcheck = false;
    const topic = node("code", p.root + "/sensor/temperatur");
    suffix.oninput = () => { topic.textContent = p.root + "/" + (suffix.value || suffix.placeholder); };
    fields.append(topic, node("p", "Topicet bliver synligt på brokeren, når du sender den første besked."));
  }

  function addTools(p, details) {
    const owner = p.ownerSub === data.me.sub;
    const member = p.members.some(m => m.sub === data.me.sub);
    const review = data.me.canApprove;
    const active = p.status === "approved";
    const tools = node("div", null, "project-actions");
    if (active && member) tools.append(button("Nyt topic", () => newTopic(p), "primary"));
    if (active && owner) {
      tools.append(button("Invitér medlem", () => confirmAction(p, "invite", "Invitér medlem",
        "Opret gruppekode", "En kode giver én person adgang til at skrive på hele projektstien.")),
      button("Opret enhed", () => {
        open("Opret enhed", "Opret nøgle", values => act({ action: "device", root: p.root, ...values }, "Enheden er oprettet."));
        field("label", "Enhedsnavn", "Drivhusets Arduino", 80);
        fields.append(node("p", "Enheden får en unik nøgle til " + p.root + "/#. Brug en ny nøgle pr. enhed."));
      }));
    }
    if (review && p.status === "pending") {
      tools.append(button("Godkend", () => confirmAction(p, "approve", "Godkend projektstien", "Godkend",
        "Giv " + p.ownerName + " og gruppens enheder skriveadgang til projektstien.", {}, true), "primary"),
      button("Afvis", () => confirmAction(p, "reject", "Afvis anmodningen", "Afvis", "Stien bliver ledig igen.", {}, true)));
    }
    if (review && active) tools.append(button("Sæt på pause", () => confirmAction(p, "suspend", "Sæt projektet på pause",
      "Sæt på pause", "Gruppens skrivetilladelser sættes på pause. I observationstilstand kan beskeder stadig blive leveret.", {}, true)));
    if (review && p.status === "suspended") tools.append(button("Genåbn", () => confirmAction(p, "resume", "Genåbn projektet",
      "Genåbn", "Gendan gruppens og enhedernes tilladelser.", {}, true)));
    if (tools.childElementCount) details.append(tools);
    function line(text, action) {
      const el = node("div", null, "project-person");
      el.append(node("span", text));
      if (action) el.append(action);
      details.append(el);
    }
    for (const m of p.members) {
      const isOwner = m.sub === p.ownerSub;
      line(m.name + (isOwner ? " (ejer)" : ""), !isOwner && owner &&
        button("Fjern", () => confirmAction(p, "removeMember", "Fjern medlem", "Fjern",
          m.name + " mister sin projekttilladelse. Tilbagekald særskilt eventuelle delte enhedsnøgler.", { sub: m.sub })));
    }
    for (const d of p.devices) {
      line(d.label + " · " + d.username, button("Tilbagekald nøgle", () => confirmAction(p, "revokeDevice",
        "Tilbagekald enhedsnøgle", "Tilbagekald", "Enheden " + d.label + " skal bruge en ny nøgle for at logge ind igen.", { username: d.username })));
    }
  }

  function projectRow(p) {
    const row = node("details", null, "project-row");
    row.open = expanded.has(p.root) || selected === "pending";
    row.ontoggle = () => row.open ? expanded.add(p.root) : expanded.delete(p.root);
    const head = node("summary");
    const name = node("div");
    name.append(node("strong", p.title), node("code", p.root + "/#"));
    head.append(name, node("span", p.ownerName), node("span", labels[p.status], "project-state " + p.status));
    const details = node("div", null, "project-body");
    details.append(node("p", "Anmodet " + time.format(p.createdAt)));
    if (p.description) details.append(node("p", p.description));
    if (p.decisionNote) details.append(node("p", "Besked fra godkenderen · " + p.decisionNote));
    addTools(p, details);
    row.append(head, details);
    return row;
  }

  function auditRow(item) {
    const row = node("div", null, "project-attempt");
    const topic = node("div");
    const kind = { connect: "Forbindelse", will: "Last Will", publish: "MQTT", explore: "Explore" }[item.kind];
    topic.append(node("code", item.topic || kind), node("small", item.clientId || "Ukendt klient"));
    const seen = node("div");
    const blocked = data.mode === "enforce" || item.kind === "connect" || item.topic.startsWith("$");
    seen.append(node("strong", item.count + " forsøg"), node("small", time.format(item.lastAt)));
    const why = node("div");
    why.append(node("span", item.reason), node("small", (kind || "MQTT") + (blocked ? " · afvises" : " · ville blive afvist")));
    row.append(topic, why, seen);
    return row;
  }

  function render() {
    if (!data) return;
    const audit = selected === "audit";
    const titles = {
      mine: ["Mine projekter", "Åbn et projekt for at se gruppen og sende til et nyt topic."],
      pending: ["Anmodninger", "Gennemgå projektets formål og den ønskede rodsti."],
      all: ["Alle projekter", "Åbn en sti for at se gruppen, styre nøgler eller sætte projektet på pause."],
      audit: ["Skriveforsøg", "Op til 500 kombinationer med aktivitet de seneste syv dage. Gentagelser tælles pr. klient, topic, type og årsag."],
    };
    [get("project-title").textContent, get("project-subtitle").textContent] = titles[selected];
    const query = search.value.trim().toLowerCase();
    const rows = audit ? data.audit : data.projects.filter(p => selected === "all" ||
      (selected === "pending" ? p.status === "pending" : p.members.some(m => m.sub === data.me.sub)));
    const visible = rows.filter(p => [p.root,p.title,p.ownerName,p.topic,p.clientId,p.reason]
      .some(value => value && value.toLowerCase().includes(query)));
    const empty = query ? "Ingen resultater. Prøv en anden søgning."
      : { mine: "Du er ikke med i et projekt endnu. Anmod om en sti, eller brug en gruppekode.",
        all: "Der er endnu ingen projekter.", pending: "Alle anmodninger er behandlet.",
        audit: "Der er endnu ingen registrerede forsøg uden skrivetilladelse." }[selected];
    get("project-list").replaceChildren(...(visible.length
      ? visible.map(audit ? auditRow : projectRow)
      : [node("p", empty, "project-empty")]));
  }

  search.oninput = render;
  get("reload-projects").onclick = () => { notice.textContent = ""; reload(); };
  return { reload };
})();
