export interface ResolvedStageVersion {
  label: string;
  source: 'explicit' | 'inferred';
}

const V_PREFIX_VERSION_RE =
  /(?:^|[\s·:/(\[-])(v\d+(?:\.\d+){0,2}(?:-(?:alpha|beta|rc|pre|next|canary)(?:\.?\d+)?)?)(?=$|[\s·:/)\],;])/i;

const KEYWORD_VERSION_RE =
  /(?:^|[\s·:/(\[-])(?:version|ver\.?|release)\s+(\d+(?:\.\d+){1,2}(?:-(?:alpha|beta|rc|pre|next|canary)(?:\.?\d+)?)?)(?=$|[\s·:/)\],;])/i;

const SEMVER_TRIPLE_RE =
  /(?:^|[\s·:/(\[-])(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|next|canary)(?:\.?\d+)?)?)(?=$|[\s·:/)\],;])/i;

function normalizeDetectedVersion(raw: string): string {
  const trimmed = raw.trim();
  if (/^v\d/i.test(trimmed)) {
    return `v${trimmed.slice(1)}`;
  }
  return `v${trimmed}`;
}

function isCalendarDateTriple(raw: string): boolean {
  const parts = raw.split('-')[0]!.split('.');
  if (parts.length !== 3) return false;
  const [a, b, c] = parts.map((p) => Number.parseInt(p, 10));
  if (a === undefined || b === undefined || c === undefined) return false;
  // YYYY.MM.DD (e.g. 2026.12.15)
  if (parts[0]!.length === 4 && a >= 1900 && a <= 2999 && b >= 1 && b <= 12 && c >= 1 && c <= 31) {
    return true;
  }
  // DD.MM.YYYY or MM.DD.YYYY (e.g. 15.12.2026 or 12.15.2026)
  if (
    parts[2]!.length === 4 &&
    c >= 1900 &&
    c <= 2999 &&
    ((a >= 1 && a <= 12 && b >= 1 && b <= 31) || (a >= 1 && a <= 31 && b >= 1 && b <= 12))
  ) {
    return true;
  }
  return false;
}

/**
 * Resolves a stage's release/version label:
 * 1. Explicit `stage.version` field when set (trimmed, non-empty).
 * 2. Conservative auto-detection fallback from `stage.title` (e.g. "M6 · v0.4 Roadmap" -> "v0.4",
 *    "Gaps from the v1 review" -> "v1", "Release 1.2" -> "v1.2").
 * Returns `null` when neither an explicit version nor a clear version token exists.
 */
export function resolveStageVersion(stage: {
  version?: string | null;
  title: string;
}): ResolvedStageVersion | null {
  if (typeof stage.version === 'string') {
    const explicit = stage.version.trim();
    if (explicit.length > 0) {
      return { label: explicit, source: 'explicit' };
    }
  }

  const title = typeof stage.title === 'string' ? stage.title : '';
  if (!title) return null;

  const vMatch = V_PREFIX_VERSION_RE.exec(title);
  if (vMatch?.[1]) {
    return { label: normalizeDetectedVersion(vMatch[1]), source: 'inferred' };
  }

  const kwMatch = KEYWORD_VERSION_RE.exec(title);
  if (kwMatch?.[1]) {
    return { label: normalizeDetectedVersion(kwMatch[1]), source: 'inferred' };
  }

  const tripleMatch = SEMVER_TRIPLE_RE.exec(title);
  if (tripleMatch?.[1] && !isCalendarDateTriple(tripleMatch[1])) {
    return { label: normalizeDetectedVersion(tripleMatch[1]), source: 'inferred' };
  }

  return null;
}
