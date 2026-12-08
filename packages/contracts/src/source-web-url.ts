const SOURCE_WEB_HOST_SUFFIXES = [".monday.com", ".sharepoint.com", ".sharepoint.us"] as const;

export const SOURCE_WEB_URL_MAX_LENGTH = 2_048;

function isForbiddenUrlCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return (
    character === "\\" ||
    /\s/u.test(character) ||
    codePoint <= 0x1f ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

/**
 * Returns a normalized browser link to a source system page, or null when the value is not an
 * allowlisted https URL on a Monday or SharePoint host. Applied when a link is stored and again
 * when it is served, so a stored value never bypasses the allowlist.
 */
export function sourceWebUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > SOURCE_WEB_URL_MAX_LENGTH) {
    return null;
  }
  if (value.trim() !== value || [...value].some(isForbiddenUrlCharacter)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.port !== "" || parsed.hash !== "") return null;
  if (value.includes("#")) return null;
  const host = parsed.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/u.test(host) || host.includes("..")) return null;
  if (
    !SOURCE_WEB_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)
  ) {
    return null;
  }
  const href = parsed.href;
  return href.length > SOURCE_WEB_URL_MAX_LENGTH ? null : href;
}
