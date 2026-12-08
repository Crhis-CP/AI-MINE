// The heat rule's window and half-life, shared by the hot ranking (hot.ts) and its hourly charts (participation-read.ts),
// so a chart's last hour is the board's heat. A module of its own: the two import each other's neighbours (TASK-0930).
export const HEAT_WINDOW_HOURS = 72;
export const HEAT_HALF_LIFE_HOURS = 24;
