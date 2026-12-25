// What lies over the page, the topmost last: a sheet, the search layer, a picture seen large. Back takes the nearest
// thing away first (shell/Offline.tsx asks), so a reader who only wants the window gone keeps the page under it.
const layers: Array<() => void> = [];

/** Notes a layer that is there now, and how it is put away; what it returns says that it has gone. */
export function addLayer(close: () => void): () => void {
  layers.push(close);
  return () => {
    layers.splice(layers.indexOf(close), 1);
  };
}
export const topLayer = (): (() => void) | undefined => layers.at(-1);
