import { Cloud, ExternalLink, Eye, Globe } from 'lucide-react';
import { inferFileLocationType, type AttachedFile, type WorkspaceData } from '@pharos/schema';
import { EmptyLine } from '../components/EmptyLine';
import { MorePage, MoreSection } from '../components/MorePage';
import { formatShortDate } from '../lib/theme';
import { useWorkspace } from '../state/workspace';

/** A saved web link: a source whose location is a web or cloud address. */
export function savedWebLinks(data: WorkspaceData): AttachedFile[] {
  return data.files.filter((f) => {
    if (!f.location || !/^https?:\/\//i.test(f.location)) return false;
    const type = f.locationType ?? inferFileLocationType(f.location, f.hasContent);
    return type === 'web' || type === 'cloud';
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Every saved web link in the workspace, by project. A row opens the link's one home (the source
 * preview) or the page itself in a new tab.
 */
export function BookmarksPage() {
  const { data, openFilePreview } = useWorkspace();
  const links = savedWebLinks(data);
  const byProject = data.projects
    .map((p) => ({ project: p, files: links.filter((f) => f.projectId === p.id) }))
    .filter((g) => g.files.length > 0);

  return (
    <MorePage title="Bookmarks" count={links.length} countTitle={`${links.length} saved web links`}>
      {byProject.length === 0 && <EmptyLine text="No saved web links yet" />}
      {byProject.map(({ project, files }) => (
        <MoreSection
          key={project.id}
          title={project.name}
          side={
            <span className="tabular text-small font-normal" style={{ color: 'var(--mute)' }}>
              {files.length}
            </span>
          }
        >
          {files.map((f) => {
            const cloud = (f.locationType ?? inferFileLocationType(f.location, f.hasContent)) === 'cloud';
            return (
              <div
                key={f.id}
                data-bookmark={f.id}
                className="flex min-h-11 items-center gap-3 py-1.5 text-body"
              >
                <span
                  className="grid w-5 shrink-0 place-items-center"
                  style={{ color: 'var(--mute)' }}
                  title={cloud ? 'Cloud file' : 'Web page'}
                >
                  {cloud ? <Cloud className="h-4 w-4" aria-hidden="true" /> : <Globe className="h-4 w-4" aria-hidden="true" />}
                </span>
                <button
                  type="button"
                  onClick={() => openFilePreview(f.id)}
                  title={f.summary}
                  className="min-w-0 flex-1 cursor-pointer truncate text-left font-semibold hover:underline"
                  style={{ color: 'var(--ink)' }}
                >
                  {f.name}
                </button>
                <span className="hidden w-56 shrink-0 truncate text-small md:inline" style={{ color: 'var(--mute)' }} title={f.location}>
                  {hostOf(f.location!)}
                </span>
                <span
                  className="tabular w-16 shrink-0 text-right text-small"
                  style={{ color: 'var(--mute)' }}
                  title={`Saved ${formatShortDate(f.updatedAt)}`}
                >
                  {formatShortDate(f.updatedAt)}
                </span>
                <span className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => openFilePreview(f.id)}
                    title="Preview"
                    aria-label={`Preview ${f.name}`}
                    className="ph-icon-btn"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                  <a
                    href={f.location}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open the link in a new tab"
                    aria-label={`Open ${f.name} in a new tab`}
                    className="ph-icon-btn"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </span>
              </div>
            );
          })}
        </MoreSection>
      ))}
    </MorePage>
  );
}
