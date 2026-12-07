import { z } from "zod";

/** A post's media address: an http(s) URL or a same-site path (served through the media proxy). Shared by /api/site and /api/v3. */
export const postMediaUrl = z.union([z.url({ protocol: /^https?$/ }), z.string().regex(/^\/(?!\/)[^\\\s]*$/)]);
export const postMediaSourceSet = z.string().refine(
  (value) =>
    value.split(",").every((candidate) => {
      const [url, descriptor, ...extra] = candidate.trim().split(/\s+/);
      if (extra.length || !postMediaUrl.safeParse(url).success) return false;
      if (descriptor === undefined) return true;
      const match = /^(\d+(?:\.\d+)?)(w|x)$/.exec(descriptor);
      return !!match && Number(match[1]) > 0 && Number.isFinite(Number(match[1])) && (match[2] === "x" || /^\d+$/.test(match[1]));
    }),
  "Expected safe media URLs with optional positive width or density descriptors",
);
