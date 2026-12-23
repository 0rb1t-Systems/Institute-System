/**
 * Single source of truth for role-based navigation.
 * Used by desktop Sidebar and mobile Header sheet so menus stay in parity.
 */
import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard,
  Users,
  BookOpen,
  Settings,
  CreditCard,
  FileBarChart,
  ClipboardCheck,
  GraduationCap,
  Library,
  User,
  DollarSign,
  LineChart,
  Building2,
  ScrollText,
  UserCog,
  Package,
  BarChart3,
  LifeBuoy,
  FileText,
  PenTool,
  ClipboardList,
  LayoutTemplate,
} from 'lucide-react';

export type NavItem = {
  href: string;
  icon: LucideIcon;
  label: string;
};

export type NavSection = {
  label: string | null;
  items: NavItem[];
};

/** Grouped nav for sidebar section labels (Pencil Admin Dashboard). Routes unchanged. */
export function getNavSectionsForRole(role?: string | null, isAffiliate?: boolean): NavSection[] {
  const items = getNavItemsForRole(role, isAffiliate);
  if (!items.length) return [];

  if (role === 'admin') {
    return [
      { label: 'MAIN', items: items.slice(0, 6) },
      { label: 'ACADEMICS', items: items.slice(6, 12) },
      { label: 'ADMIN', items: items.slice(12) },
    ];
  }

  if (role === 'staff') {
    return [
      { label: 'MAIN', items: items.slice(0, 6) },
      { label: 'ACADEMICS', items: items.slice(6, 12) },
      { label: null, items: items.slice(12) },
    ];
  }

  if (role === 'super_admin') {
    return [
      { label: 'OVERVIEW', items: items.slice(0, 1) },
      { label: 'INSTITUTIONS', items: items.slice(1, 3) },
      { label: 'PLATFORM', items: items.slice(3, 8) },
      { label: 'DESIGN', items: items.slice(8, 9) },
      { label: 'SYSTEM', items: items.slice(9) },
    ];
  }

  return [{ label: null, items }];
}

export function getNavItemsForRole(role?: string | null, isAffiliate?: boolean): NavItem[] {
  if (!role) return [];
  /** Dual-role: admin-flagged staff/registrar accounts also earn affiliate commissions. */
  const affiliateEarningsItem: NavItem = { href: '/affiliate/earnings', icon: DollarSign, label: 'My Affiliate Earnings' };

  switch (role) {
    case 'super_admin':
      return [
        { href: '/super-admin', icon: LayoutDashboard, label: 'Overview' },
        { href: '/super-admin/tenants', icon: Building2, label: 'Tenants' },
        { href: '/super-admin/tenant-admins', icon: UserCog, label: 'Tenant Admins' },
        { href: '/super-admin/plans', icon: Package, label: 'Plans' },
        { href: '/super-admin/revenue', icon: DollarSign, label: 'Revenue' },
        { href: '/super-admin/analytics', icon: BarChart3, label: 'Analytics' },
        { href: '/super-admin/support', icon: LifeBuoy, label: 'Support' },
        { href: '/super-admin/audit-logs', icon: ScrollText, label: 'Audit Logs' },
        { href: '/super-admin/site-cms', icon: LayoutTemplate, label: 'Site CMS' },
        { href: '/super-admin/settings', icon: Settings, label: 'Settings' },
        { href: '/super-admin/profile', icon: User, label: 'Profile' },
      ];
    case 'admin':
      return [
        { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/students', icon: GraduationCap, label: 'Students' },
        { href: '/admin/instructors', icon: UserCog, label: 'Instructors' },
        { href: '/classes', icon: BookOpen, label: 'Classes' },
        { href: '/courses', icon: Library, label: 'Courses' },
        { href: '/finance', icon: CreditCard, label: 'Finance & Payments' },
        { href: '/admin/expenses-payroll', icon: DollarSign, label: 'Expenses & Payroll' },
        { href: '/attendance', icon: ClipboardCheck, label: 'Mark Attendance' },
        { href: '/attendance/reports', icon: LineChart, label: 'Attendance Reports' },
        { href: '/examinations', icon: FileText, label: 'Examinations' },
        { href: '/assignments', icon: ClipboardList, label: 'Assignments' },
        { href: '/gradebook', icon: PenTool, label: 'Gradebook' },
        { href: '/reports', icon: FileBarChart, label: 'Reports Center' },
        { href: '/admin/users', icon: Users, label: 'Users & Roles' },
        { href: '/admin/settings', icon: Building2, label: 'Institution Settings' },
        { href: '/admin/profile', icon: User, label: 'Account' },
      ];
    case 'staff':
      return [
        { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/students', icon: GraduationCap, label: 'Students' },
        { href: '/admin/instructors', icon: UserCog, label: 'Instructors' },
        { href: '/classes', icon: BookOpen, label: 'Classes' },
        { href: '/courses', icon: Library, label: 'Courses' },
        { href: '/finance', icon: CreditCard, label: 'Finance' },
        { href: '/admin/expenses-payroll', icon: DollarSign, label: 'Expenses & Payroll' },
        { href: '/attendance', icon: ClipboardCheck, label: 'Mark Attendance' },
        { href: '/attendance/reports', icon: LineChart, label: 'Attendance Reports' },
        { href: '/examinations', icon: FileText, label: 'Examinations' },
        { href: '/assignments', icon: ClipboardList, label: 'Assignments' },
        { href: '/gradebook', icon: PenTool, label: 'Gradebook' },
        { href: '/reports', icon: FileBarChart, label: 'Reports Center' },
        { href: '/staff/id-card', icon: CreditCard, label: 'My ID Card' },
        { href: '/staff/profile', icon: User, label: 'My Profile' },
        ...(isAffiliate ? [affiliateEarningsItem] : []),
      ];
    case 'finance':
      return [
        { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/finance', icon: CreditCard, label: 'Finance & Payments' },
        { href: '/admin/expenses-payroll', icon: DollarSign, label: 'Expenses & Payroll' },
        { href: '/reports', icon: FileBarChart, label: 'Reports Center' },
        { href: '/staff/id-card', icon: CreditCard, label: 'My ID Card' },
        { href: '/staff/profile', icon: User, label: 'My Profile' },
      ];
    case 'registrar':
      return [
        { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/students', icon: GraduationCap, label: 'Students' },
        { href: '/classes', icon: BookOpen, label: 'Classes' },
        { href: '/courses', icon: Library, label: 'Courses' },
        { href: '/attendance', icon: ClipboardCheck, label: 'Mark Attendance' },
        { href: '/attendance/reports', icon: LineChart, label: 'Attendance Reports' },
        { href: '/examinations', icon: FileText, label: 'Examinations' },
        { href: '/assignments', icon: ClipboardList, label: 'Assignments' },
        { href: '/gradebook', icon: PenTool, label: 'Gradebook' },
        { href: '/reports', icon: FileBarChart, label: 'Reports Center' },
        { href: '/staff/id-card', icon: CreditCard, label: 'My ID Card' },
        { href: '/staff/profile', icon: User, label: 'My Profile' },
        ...(isAffiliate ? [affiliateEarningsItem] : []),
      ];
    case 'affiliate':
      return [
        { href: '/affiliate', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/affiliate/earnings', icon: DollarSign, label: 'My Earnings' },
        { href: '/affiliate/profile', icon: User, label: 'My Profile' },
      ];
    case 'instructor':
      return [
        { href: '/instructor/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/instructor/classes', icon: BookOpen, label: 'My Classes' },
        { href: '/attendance', icon: ClipboardCheck, label: 'Mark Attendance' },
        { href: '/attendance/reports', icon: LineChart, label: 'Attendance Reports' },
        { href: '/assignments', icon: ClipboardList, label: 'Assignments' },
        { href: '/examinations', icon: FileText, label: 'Examinations' },
        { href: '/gradebook', icon: PenTool, label: 'Gradebook' },
        { href: '/instructor/earnings', icon: DollarSign, label: 'My Earnings' },
        { href: '/instructor/id-card', icon: CreditCard, label: 'My ID Card' },
        { href: '/instructor/profile', icon: User, label: 'My Profile' },
      ];
    case 'student':
      return [
        { href: '/student/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
        { href: '/student/classes', icon: BookOpen, label: 'My Classes' },
        { href: '/portal/finance', icon: DollarSign, label: 'Finance' },
        { href: '/portal/attendance', icon: ClipboardCheck, label: 'Attendance' },
        { href: '/portal/assignments', icon: ClipboardList, label: 'Assignments' },
        { href: '/portal/gradebook', icon: PenTool, label: 'Gradebook' },
        { href: '/portal/id-card', icon: CreditCard, label: 'Student ID' },
        { href: '/student/profile', icon: User, label: 'Settings' },
      ];
    default:
      return [];
  }
}

/** Active nav href: exact match first, otherwise longest prefix (avoids /attendance lighting /attendance/reports). */
export function resolveActiveNavHref(pathname: string, navItems: NavItem[]): string | null {
  if (pathname.startsWith('/admin/landing') && navItems.some((item) => item.href === '/admin/settings')) {
    return '/admin/settings'
  }
  const exact = navItems.find((item) => item.href === pathname);
  if (exact) return exact.href;
  const prefixes = navItems
    .filter((item) => item.href !== '/' && pathname.startsWith(item.href + '/'))
    .sort((a, b) => b.href.length - a.href.length);
  return prefixes[0]?.href ?? null;
}
