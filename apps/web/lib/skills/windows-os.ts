/**
 * "Windows" the operating system versus ordinary "windows" (time, sliding, timestamp windows).
 * Shared by the recommendation matcher (`skillMentions`) and the ATS taxonomy matcher (`mentions`),
 * which both feed the fact guard: they must agree, or one of them reports a false OS skill.
 */
const NON_OS_WINDOW_PREFIX = /\b(?:sliding|time|moving|rolling|fixed|retry|debounce|detection|sampling|cancellation|maintenance|observation|deployment|alert|dispatch|browser|modal|popup|dialog|active|open|multiple)\s+$/i;
const WINDOWS_OS_CONTEXT = /\b(?:microsoft\s+windows|windows\s+(?:os|server|10|11|nt|xp|wsl|powershell|kernel|driver|api|sdk)|(?:linux|macos|unix)\s*(?:,|\/|and|or)\s*windows|windows\s*(?:,|\/|and|or)\s*(?:linux|macos|unix))\b/iu;

/** Whether the "windows" token at `index` (length `length`) in `text` names the operating system. */
export function isWindowsOsAt(text: string, index: number, length: number): boolean {
  const around = text.slice(Math.max(0, index - 24), index + length + 24);
  if (WINDOWS_OS_CONTEXT.test(around)) return true;
  if (text.slice(index, index + length) !== "Windows") return false;
  return !NON_OS_WINDOW_PREFIX.test(text.slice(Math.max(0, index - 24), index));
}

/** Whether any "windows" token in `text` names the operating system. */
export function mentionsWindowsOs(text: string): boolean {
  for (const m of text.matchAll(/(?<![\p{L}\p{N}_+#])windows(?![\p{L}\p{N}_+#])/giu)) {
    if (isWindowsOsAt(text, m.index ?? 0, m[0].length)) return true;
  }
  return false;
}
