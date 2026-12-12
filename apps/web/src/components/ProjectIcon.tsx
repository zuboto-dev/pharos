import { useEffect, useRef } from 'react';
import {
  BookOpen,
  Briefcase,
  Building2,
  Code,
  Compass,
  FileCheck,
  Folder,
  Globe,
  Heart,
  Home,
  Key,
  Landmark,
  Layers,
  Lightbulb,
  Megaphone,
  Package,
  Plane,
  Rocket,
  Scale,
  ShieldCheck,
  Sparkles,
  Target,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import {
  PROJECT_ICON_NAMES,
  isProjectIconName,
  resolveProjectIcon,
  type AccentColor,
  type Project,
  type ProjectIconName,
} from '@pharos/schema';
import { projectDotColor } from '../lib/theme';

export const PROJECT_ICON_MAP: Record<ProjectIconName, LucideIcon> = {
  Scale,
  FileCheck,
  Briefcase,
  Rocket,
  Code,
  Building2,
  Landmark,
  Plane,
  Megaphone,
  ShieldCheck,
  Wallet,
  Users,
  Folder,
  Globe,
  BookOpen,
  Compass,
  Heart,
  Home,
  Key,
  Layers,
  Lightbulb,
  Package,
  Sparkles,
  Target,
};

export const PROJECT_PICKER_EMOJIS = [
  '🚀',
  '⚖️',
  '📋',
  '💼',
  '🧭',
  '🏗️',
  '🎯',
  '🛡️',
  '💡',
  '📊',
] as const;

export function ProjectIcon({
  project,
  size = 'sm',
}: {
  project: Pick<Project, 'icon' | 'category' | 'accent'>;
  size?: 'sm' | 'md' | 'lg';
}) {
  const resolved = resolveProjectIcon(project);
  const color = projectDotColor(project.accent);
  const boxClass =
    size === 'lg'
      ? 'h-8 w-8 rounded-box text-lead'
      : size === 'md'
        ? 'h-6 w-6 rounded-ctl text-body'
        : 'h-4 w-4 rounded-ctl text-body';
  const iconClass = size === 'lg' ? 'h-4 w-4' : size === 'md' ? 'h-3.5 w-3.5' : 'h-3.5 w-3.5';

  if (isProjectIconName(resolved)) {
    const Icon = PROJECT_ICON_MAP[resolved];
    if (size === 'sm') {
      return (
        <span
          data-project-icon={resolved}
          data-project-accent={project.accent}
          aria-hidden="true"
          className={`inline-grid shrink-0 place-items-center ${boxClass}`}
          style={{ color }}
        >
          <Icon className={iconClass} />
        </span>
      );
    }
    return (
      <span
        data-project-icon={resolved}
        data-project-accent={project.accent}
        aria-hidden="true"
        className={`inline-grid shrink-0 place-items-center ${boxClass}`}
        style={{ color: 'var(--ink)' }}
      >
        <Icon className={iconClass} />
      </span>
    );
  }

  return (
    <span
      data-project-icon={resolved}
      data-project-accent={project.accent}
      aria-hidden="true"
      className={`inline-grid shrink-0 place-items-center leading-none ${boxClass}`}
      style={{ color }}
    >
      {resolved}
    </span>
  );
}

export function ProjectAppearancePicker({
  project,
  onChange,
  onClose,
}: {
  project: Project;
  onChange: (patch: { icon?: string | null; accent?: AccentColor }) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const currentIcon = resolveProjectIcon(project);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Project icon"
      className="ph-panel ph-pop absolute top-full left-0 z-40 mt-2 w-[264px] space-y-3 p-3"
    >
      <div>
        <div className="ph-heading mb-1.5">
          Icon
        </div>
        <div className="grid grid-cols-6 gap-1">
          {PROJECT_ICON_NAMES.map((name) => {
            const Icon = PROJECT_ICON_MAP[name];
            const active = currentIcon === name;
            return (
              <button
                key={name}
                type="button"
                onClick={() => onChange({ icon: name })}
                title={name}
                aria-label={`Icon: ${name}`}
                aria-pressed={active}
                className="grid h-ctl w-ctl cursor-pointer place-items-center rounded-ctl border transition hover:bg-[var(--surface-2)]"
                style={{
                  color: 'var(--ink)',
                  borderColor: active ? 'var(--ink)' : 'transparent',
                }}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="ph-heading mb-1.5">
          Emoji
        </div>
        <div className="grid grid-cols-5 gap-1">
          {PROJECT_PICKER_EMOJIS.map((emoji) => {
            const active = currentIcon === emoji;
            return (
              <button
                key={emoji}
                type="button"
                onClick={() => onChange({ icon: emoji })}
                title={emoji}
                aria-label={`Emoji: ${emoji}`}
                aria-pressed={active}
                className="grid h-ctl cursor-pointer place-items-center rounded-ctl border text-lead transition hover:bg-[var(--surface-2)]"
                style={{ borderColor: active ? 'var(--ink)' : 'transparent' }}
              >
                {emoji}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
