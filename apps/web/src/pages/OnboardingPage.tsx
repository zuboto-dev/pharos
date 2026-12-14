import { FirstRunPanel } from '../components/FirstRunPanel';
import { PAGE_COLUMN, TopBar } from '../components/TopBar';

/**
 * Dedicated `/onboarding` route so any user can revisit the full Start with Pharos experience
 * anytime — even after they already have active projects.
 */
export function OnboardingPage() {
  return (
    <>
      <TopBar crumbs={[{ label: 'Portfolio', to: '/' }, { label: 'Onboarding' }]} />
      <div className={`${PAGE_COLUMN} py-10`}>
        <FirstRunPanel revisit />
      </div>
    </>
  );
}
