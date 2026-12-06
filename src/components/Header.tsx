import type { User } from 'firebase/auth';
import type { NavSection } from '../types/blood';

interface HeaderProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  user: User | null;
  onSignIn: () => void;
  onOpenAccountModal: () => void;
  activeAlertsCount: number;
}

export function Header({
  activeSection,
  onSelectSection,
  user,
  onSignIn,
  onOpenAccountModal,
  activeAlertsCount,
}: HeaderProps) {
  const navItems: { id: NavSection; label: string }[] = [
    { id: 'availability', label: 'Availability' },
    { id: 'donors-recipients', label: 'Donors & Recipients' },
    { id: 'camps', label: 'Blood Camps' },
    {
      id: 'alerts',
      label: activeAlertsCount > 0 ? `Urgent Alerts (${activeAlertsCount})` : 'Urgent Alerts',
    },
    { id: 'hospital', label: 'Hospitals' },
    { id: 'certificates', label: 'Certificates' },
  ];

  return (
    <header className="no-print sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => onSelectSection('availability')}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-rose-700 rounded"
        >
          Vitalis Blood
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav
          aria-label="Primary navigation"
          className="hidden lg:flex items-center gap-5 text-sm font-medium"
        >
          {navItems.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectSection(item.id)}
                className={`py-2 whitespace-nowrap shrink-0 transition-colors border-b-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-rose-700 ${
                  isActive
                    ? 'text-rose-700 border-rose-700'
                    : 'text-slate-600 border-transparent hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center shrink-0">
          {user ? (
            <button
              type="button"
              onClick={onOpenAccountModal}
              className="px-4 py-2 min-h-[40px] text-sm font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 max-w-[180px] truncate cursor-pointer focus-visible:outline-2 focus-visible:outline-rose-700"
            >
              {user.displayName || user.email || 'Account'}
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2 min-h-[40px] text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-rose-700"
            >
              Sign In
            </button>
          )}
        </div>
      </div>

      {/* Mobile navigation strip */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden border-t border-slate-100 px-4 py-1.5 flex items-center gap-4 overflow-x-auto text-xs font-medium"
      >
        {navItems.map((item) => {
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              className={`py-2 px-1 whitespace-nowrap shrink-0 border-b-2 ${
                isActive
                  ? 'text-rose-700 border-rose-700'
                  : 'text-slate-600 border-transparent'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
