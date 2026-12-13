"use strict";

// Keep the public, login-free guide as the single source for the dashboard.
const guideView = (() => {
  const view = document.getElementById("guide-view");
  const status = view.querySelector("[role=status]");
  const retry = view.querySelector("button");

  function isRoute(route) {
    return /^guide(?:\/[a-z0-9-]+)?$/.test(route);
  }

  function focusSection(route) {
    const target = document.getElementById(route);
    if (!target || !view.contains(target)) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }

  async function load() {
    retry.hidden = true;
    status.textContent = "Henter elevguiden…";
    try {
      const response = await fetch("./guide", { redirect: "error", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Guide unavailable");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const main = page.querySelector("main.guide");
      if (!main?.querySelector("h1")) throw new Error("Missing guide");

      // Public #topics and dashboard #topics have different destinations.
      for (const heading of main.querySelectorAll("h2[id]")) {
        heading.id = "guide/" + heading.id;
        heading.closest("section").setAttribute("aria-labelledby", heading.id);
      }
      for (const link of main.querySelectorAll('a[href^="#"]')) {
        link.setAttribute("href", "#guide/" + link.hash.slice(1));
      }
      for (const link of main.querySelectorAll('a[href^="./#"]')) {
        link.setAttribute("href", link.hash);
      }
      main.querySelector(".guide-context")?.remove();
      const hadFocus = view.contains(document.activeElement);
      view.replaceChildren(...main.childNodes);
      if (view.hidden) return;
      if (hadFocus) {
        const title = view.querySelector("h1");
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
      focusSection(location.hash.slice(1));
    } catch {
      status.textContent = "Kunne ikke hente elevguiden. Tjek forbindelsen og prøv igen.";
      retry.hidden = false;
    }
  }

  retry.addEventListener("click", load);
  load();
  return { isRoute, focusSection };
})();
