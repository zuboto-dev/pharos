import type { FileLocationType } from '@pharos/schema';

const SKIP = '…';
const WINDOWS_DRIVE_RE = /^([A-Za-z]:)[\\/]/;
/** The home folder on a Mac, on Linux and on Windows; "~" when it is already written short. */
const HOME_RES = [/^\/Users\/[^/]+(?=\/|$)/, /^\/home\/[^/]+(?=\/|$)/, /^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/i];

function dropExtension(name: string): string {
  const cut = name.replace(/\.[A-Za-z][A-Za-z0-9]{0,4}$/, '');
  return cut || name;
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** "~/Audits/log.csv" when nothing under home is skipped, else "…/<last folder>/<file>". */
function shortPath(path: string): string {
  const sep = WINDOWS_DRIVE_RE.test(path) || (path.includes('\\') && !path.includes('/')) ? '\\' : '/';
  let rest = path;
  let root = '';
  if (rest === '~' || rest.startsWith(`~${sep}`)) {
    root = '~';
    rest = rest.slice(1);
  } else {
    for (const re of HOME_RES) {
      const m = re.exec(rest);
      if (m) {
        root = '~';
        rest = rest.slice(m[0].length);
        break;
      }
    }
  }
  if (!root) {
    const drive = WINDOWS_DRIVE_RE.exec(rest);
    if (drive) {
      root = drive[1]!;
      rest = rest.slice(drive[1]!.length);
    }
  }
  const absolute = !root && rest.startsWith(sep);
  const parts = rest.split(sep).filter(Boolean);
  if (parts.length > 2) return [SKIP, ...parts.slice(-2)].join(sep);
  if (root) return parts.length ? `${root}${sep}${parts.join(sep)}` : root;
  return `${absolute ? sep : ''}${parts.join(sep)}`;
}

/** "site › last part" for an address: the site without "www.", then the last part of its path. */
function shortAddress(address: string, type: FileLocationType, name?: string): string {
  let host = '';
  let parts: string[] = [];
  // host:/path (the scp form), which URL would read as a scheme with no site
  const scp = /^([A-Za-z0-9][A-Za-z0-9._-]+):(\/(?!\/).*)$/.exec(address);
  if (scp) {
    host = scp[1]!;
    parts = scp[2]!.split('/').filter(Boolean);
  } else {
    try {
      const url = new URL(address);
      host = url.hostname || url.host;
      parts = url.pathname.split('/').filter(Boolean).map(decode);
    } catch {
      return shortPath(address);
    }
  }
  host = host.replace(/^www\./i, '');
  const fileName = name?.trim();
  let last: string | undefined;
  if (type === 'cloud') {
    // Cloud addresses end in ids ("…/d/1AbC…/view"): the source's own name says more.
    last = fileName ? dropExtension(fileName) : undefined;
  } else if (type === 'remote') {
    last = parts.at(-1) ?? fileName;
  } else {
    const tail = parts.at(-1);
    last = tail ? dropExtension(tail) : undefined;
  }
  if (!host) return last ?? address;
  return last ? `${host} › ${last}` : host;
}

/**
 * A source's location in short form for the screen; the full value stays in the
 * tooltip and in what the copy button copies.
 * - Local: "~/Audits/log.csv", or "…/2026/contract-final.pdf" when folders are skipped.
 * - Web and cloud: "drive.google.com › contract-final".
 * - Remote: "nas.local › batch03.pdf".
 */
export function shortLocation(
  location: string,
  type: FileLocationType,
  name?: string,
): string {
  const loc = location.trim();
  if (!loc) return loc;
  if (type === 'web' || type === 'cloud' || type === 'remote' || /^[a-z][a-z0-9+.-]*:\/\//i.test(loc)) {
    return shortAddress(loc, type, name);
  }
  return shortPath(loc);
}
