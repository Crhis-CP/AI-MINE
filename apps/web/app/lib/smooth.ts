// A smooth line through the hourly heat points (TASK-0930, Owner 2026-12-08: “就是很正常的线”). Hourly heat decays
// between reports and jumps when one arrives, which joined with straight segments reads as a saw. A monotone cubic
// (Fritsch–Carlson) passes through every point, never overshoots between two of them (no peak or dip that the data does
// not have) and never bends backwards, so the values stay exactly what they were.

export type Point = readonly [number, number];

/** The SVG path data of a smooth line through `points` (x increasing), starting with M. */
export function smoothLine(points: readonly Point[]): string {
  const n = points.length;
  if (n === 0) return "";
  const f = (v: number) => v.toFixed(1);
  if (n < 3) return points.map(([x, y], i) => `${i ? "L" : "M"}${f(x)} ${f(y)}`).join(" ");
  const dx: number[] = [],
    slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(points[i + 1]![0] - points[i]![0]);
    slope.push(dx[i]! === 0 ? 0 : (points[i + 1]![1] - points[i]![1]) / dx[i]!);
  }
  const tangent: number[] = [slope[0]!];
  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1]!,
      b = slope[i]!;
    tangent.push(a * b <= 0 ? 0 : (3 * (dx[i - 1]! + dx[i]!)) / ((2 * dx[i]! + dx[i - 1]!) / a + (dx[i]! + 2 * dx[i - 1]!) / b));
  }
  tangent.push(slope[n - 2]!);
  let d = `M${f(points[0]![0])} ${f(points[0]![1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = points[i]!,
      [x1, y1] = points[i + 1]!,
      h = dx[i]! / 3;
    d += ` C${f(x0 + h)} ${f(y0 + tangent[i]! * h)} ${f(x1 - h)} ${f(y1 - tangent[i + 1]! * h)} ${f(x1)} ${f(y1)}`;
  }
  return d;
}

/** The same line closed down to `base`, for the wash under it. */
export function smoothArea(points: readonly Point[], base: number): string {
  if (points.length < 2) return "";
  return `${smoothLine(points)} L${points[points.length - 1]![0].toFixed(1)} ${base} L${points[0]![0].toFixed(1)} ${base} Z`;
}
