// The click-to-edit overlay, loaded by StudioPreview.astro only when the page
// is inside the Studio's Preview tab.
import { enableVisualEditing } from "@sanity/visual-editing";

const here = () => location.pathname + location.search + location.hash;
let reload: ReturnType<typeof setTimeout> | undefined;

enableVisualEditing({
  // Keeps the address in the Studio in step with the page. Every link is a
  // full page load, so reporting the URL once per page is enough.
  history: {
    subscribe: (navigate) => {
      const report = () => navigate({ type: "push", title: document.title, url: here() });
      report();
      addEventListener("popstate", report);
      addEventListener("hashchange", report);
      return () => {
        removeEventListener("popstate", report);
        removeEventListener("hashchange", report);
      };
    },
    update: (u) => {
      if (u.type === "pop") history.back();
      else if (u.url !== here() && u.url !== location.href) u.type === "replace" ? location.replace(u.url) : location.assign(u.url);
    },
  },
  // Pages are rendered on the server, so an edit shows after a reload. Wait for
  // a pause in typing rather than reloading on every key.
  refresh: (payload) =>
    new Promise<void>((resolve) => {
      clearTimeout(reload);
      reload = setTimeout(() => {
        resolve();
        location.reload();
      }, payload.source === "manual" ? 0 : 1000);
    }),
});
