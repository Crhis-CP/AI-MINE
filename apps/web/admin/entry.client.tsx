// Keep the hydration bootstrap outside shared dependency chunks loaded by page extensions.
import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";
import "../shared/older-browsers.ts";
import { createRenderErrorHandler } from "../shared/render-recovery.ts";

const documentRelease = document.querySelector('meta[name="amp-release"]')?.getAttribute("content") ?? null;
const onCaughtError = createRenderErrorHandler(documentRelease);
// A script loaded on demand that is not served any more: the site has moved on to another release since the page came.
window.addEventListener("vite:preloadError", ({ payload }) => void onCaughtError(payload, {}));

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter />
    </StrictMode>,
    { onCaughtError },
  );
});
