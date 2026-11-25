export function validTimeZone(timeZone: string): boolean {
  try { new Intl.DateTimeFormat("en-CA", { timeZone }); return true; } catch { return false; }
}

const clocks = new Map<string, Intl.DateTimeFormat>();
export function localClock(now: Date, timeZone: string) {
  let clock = clocks.get(timeZone);
  if (!clock) {
    if (clocks.size >= 100) clocks.clear();
    clock = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
    clocks.set(timeZone, clock);
  }
  const values = Object.fromEntries(clock.formatToParts(now).map(({ type, value }) => [type, value]));
  const date = `${values.year}-${values.month}-${values.day}`;
  const monday = new Date(`${date}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return { date, minutes: Number(values.hour) * 60 + Number(values.minute), week: monday.toISOString().slice(0, 10) };
}

export function afterQuietHours(now: Date, preferences: { timeZone: string; quietStart: number | null; quietEnd: number | null }): Date {
  const { quietStart, quietEnd, timeZone } = preferences;
  if (quietStart === null || quietEnd === null || quietStart === quietEnd) return now;
  const parts = (date: Date) => localClock(date, timeZone).minutes;
  const quiet = (minutes: number) => quietStart < quietEnd ? minutes >= quietStart && minutes < quietEnd : minutes >= quietStart || minutes < quietEnd;
  if (!quiet(parts(now))) return now;
  for (let i = 1; i <= 1800; i++) {
    const candidate = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + i * 60_000);
    if (!quiet(parts(candidate))) return candidate;
  }
  return new Date(now.getTime() + 86400_000);
}
