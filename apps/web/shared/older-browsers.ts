// The oldest browsers the pages are built for (Vite's own floor: iOS 16.4, Chrome 111) lack one thing they use:
// AbortSignal.any came with iOS 17.4 and Chrome 116. Without it no read that can be called off is ever sent: on an iPhone
// that stops at iOS 16 what is saved would load for ever, and no page could check for what was withdrawn.
AbortSignal.any ??= (signals) => {
  const either = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) either.abort(signal.reason);
    else signal.addEventListener("abort", () => either.abort(signal.reason), { signal: either.signal });
  }
  return either.signal;
};
