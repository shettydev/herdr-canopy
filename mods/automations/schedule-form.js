export const DAYS = [["Sun", "Sunday"], ["Mon", "Monday"], ["Tue", "Tuesday"], ["Wed", "Wednesday"], ["Thu", "Thursday"], ["Fri", "Friday"], ["Sat", "Saturday"]];
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAYS = [1, 2, 3, 4, 5];

function clockParts(time, period) {
  const match = /^(0?[1-9]|1[0-2])(?::([0-5]\d))?$/.exec(time.trim());
  if (!match || !["AM", "PM"].includes(period)) return null;
  return { hour: Number(match[1]) % 12 + (period === "PM" ? 12 : 0), minute: Number(match[2] ?? 0) };
}

function clockDisplay(hour, minute) {
  return { time: `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`, period: hour < 12 ? "AM" : "PM" };
}

export function readRecurringSchedule(expression) {
  const aliases = { daily: "0 9 * * *", weekdays: "0 9 * * 1-5", weekly: "0 9 * * 1", midnight: "0 0 * * *" };
  const cron = expression.trim().toLowerCase();
  const normalized = Object.hasOwn(aliases, cron.replace(/^@/, "")) ? aliases[cron.replace(/^@/, "")] : cron;
  const match = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+(\*|[0-7](?:-[0-7])?(?:,[0-7](?:-[0-7])?)*)$/.exec(normalized);
  if (!match || Number(match[1]) > 59 || Number(match[2]) > 23) return null;
  const days = new Set();
  if (match[3] === "*") EVERY_DAY.forEach((day) => days.add(day));
  else {
    for (const part of match[3].split(",")) {
      const [first, last = first] = part.split("-").map(Number);
      if (last < first) return null;
      for (let day = first; day <= last; day++) days.add(day % 7);
    }
  }
  return { ...clockDisplay(Number(match[2]), Number(match[1])), days: [...days].sort() };
}

export function recurringExpression(days, time, period) {
  const clock = clockParts(time, period);
  if (!clock || !days.length) return null;
  const ordered = [...days].sort();
  return `${clock.minute} ${clock.hour} * * ${ordered.length === EVERY_DAY.length ? "*" : ordered.join(",")}`;
}

export function readOneTimeSchedule(expression) {
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(expression.trim());
  return match ? { date: match[1], ...clockDisplay(Number(match[2]), Number(match[3])) } : null;
}

export function oneTimeExpression(date, time, period) {
  const clock = clockParts(time, period);
  const day = date.trim();
  if (!clock || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const utc = new Date(`${day}T00:00Z`);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== day) return null;
  return `${day}T${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
}
