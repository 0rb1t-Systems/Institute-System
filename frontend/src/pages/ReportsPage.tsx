import React, { useEffect, useState } from 'react';
import { Helmet } from 'react-helmet';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useData } from '@/contexts/DataContext';
import AnimatedPage from '@/components/AnimatedPage';
import PageHeader from '@/components/PageHeader';
import PlanUpgradeNotice from '@/components/PlanUpgradeNotice';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { RefreshCw, AlertTriangle, Loader2, Award } from 'lucide-react';

import FinanceReport from '@/components/reports/FinanceReport';
import AttendanceReport from '@/components/reports/AttendanceReport';
import ExamReport from '@/components/reports/ExamReport';
import RevenueReport from '@/components/reports/RevenueReport';
import AffiliateReport from '@/components/reports/AffiliateReport';
import SettlementReport from '@/components/reports/SettlementReport';
import TranscriptReport from '@/components/reports/TranscriptReport';
import CertificateReport from '@/components/reports/CertificateReport';
import { usePlanEntitlements } from '@/hooks/usePlanEntitlements';
import { getUserMessage, MESSAGES } from '@/lib/notify';

const VALID_TABS = new Set([
  'finance',
  'revenue',
  'settlement',
  'attendance',
  'exams',
  'transcripts',
  'certificates',
  'affiliates',
]);

const ReportsPage = () => {
  const { user } = useAuth();
  const { loading, error, refreshData } = useData();
  const { canUseTranscriptsCertificates, loading: entitlementsLoading } = usePlanEntitlements();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState('finance');
  const [isRetrying, setIsRetrying] = useState(false);
  const [upgradeHint, setUpgradeHint] = useState(false);

  const isAdmin = user?.role === 'admin';
  const isStaff = user?.role === 'staff';
  const isInstructor = user?.role === 'instructor';
  const isFinance = user?.role === 'finance';
  const isRegistrar = user?.role === 'registrar';

  const showFinance = isAdmin || isStaff || isFinance;
  // PRD: Reports Center = Admin + Staff + Finance view; instructor settlements = Admin/Finance only (Staff —)
  const showRevenue = isAdmin || isStaff || isFinance;
  const showSettlement = isAdmin || isFinance;
  const showAffiliates = isAdmin || isStaff || isFinance;
  const showAttendance = isAdmin || isStaff || isInstructor || isRegistrar;
  const showExams = isAdmin || isStaff || isInstructor || isRegistrar;
  const showTranscripts = (isAdmin || isStaff || isRegistrar) && canUseTranscriptsCertificates;
  const showCertificates = (isAdmin || isStaff || isRegistrar) && canUseTranscriptsCertificates;

  const defaultTab = isInstructor || isRegistrar ? 'attendance' : 'finance';

  const canAccessTab = (tab) => {
    if (tab === 'settlement') return showSettlement;
    if (tab === 'finance') return showFinance;
    if (tab === 'revenue') return showRevenue;
    if (tab === 'affiliates') return showAffiliates;
    if (tab === 'attendance') return showAttendance;
    if (tab === 'exams') return showExams;
    if (tab === 'transcripts') return showTranscripts;
    if (tab === 'certificates') return showCertificates;
    return false;
  };

  // Deep-link support: /reports?tab=certificates | affiliates (no separate menu items)
  useEffect(() => {
    if (entitlementsLoading) return;
    const tab = searchParams.get('tab');
    if (
      (tab === 'transcripts' || tab === 'certificates') &&
      (isAdmin || isStaff) &&
      !canUseTranscriptsCertificates
    ) {
      setUpgradeHint(true);
      setActiveTab(defaultTab);
      setSearchParams({}, { replace: true });
      return;
    }
    setUpgradeHint(false);
    if (tab && VALID_TABS.has(tab) && canAccessTab(tab)) {
      setActiveTab(tab);
      return;
    }
    setActiveTab(defaultTab);
  }, [
    searchParams,
    defaultTab,
    isAdmin,
    isStaff,
    isInstructor,
    canUseTranscriptsCertificates,
    entitlementsLoading,
  ]);

  const handleTabChange = (value) => {
    if (!canAccessTab(value)) return;
    setActiveTab(value);
    setSearchParams(value === defaultTab ? {} : { tab: value }, { replace: true });
  };

  const handleRetry = async () => {
      setIsRetrying(true);
      await refreshData();
      setIsRetrying(false);
  };

  if (error) {
      return (
          <AnimatedPage>
              <div className="p-8 max-w-2xl mx-auto mt-12">
                  <Alert variant="destructive" className="border-[var(--ds-danger,#DC2626)]/30 bg-[var(--ds-surface,#fff)]">
                      <AlertTriangle className="h-5 w-5" />
                      <AlertTitle className="text-lg ml-2 text-[var(--ds-text-primary,#122018)]">Data Load Failed</AlertTitle>
                      <AlertDescription className="mt-2 ml-2 text-[var(--ds-text-secondary,#5B6B61)]">
                          <p>{getUserMessage(error, { context: 'ReportsPage', fallback: MESSAGES.LOAD_FAILED })}</p>
                          <Button onClick={handleRetry} disabled={isRetrying} variant="outline" className="mt-4">
                              {isRetrying && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                              Retry Loading Data
                          </Button>
                      </AlertDescription>
                  </Alert>
              </div>
          </AnimatedPage>
      );
  }

  return (
    <AnimatedPage>
      <Helmet>
        <title>Reports & Analytics - Portal</title>
      </Helmet>

      <PageHeader
        eyebrow="Analytics"
        title="Reports Center"
        subtitle={
          canUseTranscriptsCertificates
            ? 'One place for finance, revenue, attendance, exams, transcripts, certificates, and affiliates.'
            : 'One place for finance, revenue, attendance, exams, and affiliates.'
        }
        action={
            <Button variant="ghost" size="sm" onClick={handleRetry} disabled={loading || isRetrying}>
                <RefreshCw className={`h-4 w-4 mr-2 ${loading || isRetrying ? 'animate-spin' : ''}`} /> Refresh
            </Button>
        }
      />

      {loading && !error && (
          <div className="flex items-center justify-center py-20">
              <Loader2 className="h-8 w-8 animate-spin text-[var(--ds-accent,#1F8A5B)]" />
              <span className="ml-3 text-[var(--ds-text-secondary,#5B6B61)]">Loading Report Data...</span>
          </div>
      )}

      {!loading && !error && (
        <>
          {upgradeHint && (
            <div className="mb-6">
              <PlanUpgradeNotice />
            </div>
          )}
          <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
            <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 rounded-[var(--ds-radius-xl,16px)] border border-[var(--ds-border,#DDE5DF)] bg-[var(--ds-surface-muted,#F7FAF8)] p-1.5">
            {showFinance && <TabsTrigger value="finance" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Fees / Finance</TabsTrigger>}
            {showRevenue && <TabsTrigger value="revenue" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Revenue</TabsTrigger>}
            {showSettlement && <TabsTrigger value="settlement" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Settlement</TabsTrigger>}
            {showAttendance && <TabsTrigger value="attendance" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Attendance</TabsTrigger>}
            {showExams && <TabsTrigger value="exams" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Exams</TabsTrigger>}
            {showTranscripts && <TabsTrigger value="transcripts" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Academic / Transcripts</TabsTrigger>}
            {showCertificates && (
              <TabsTrigger value="certificates" className="gap-2 data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">
                <Award className="h-4 w-4" />
                Certificates
              </TabsTrigger>
            )}
            {showAffiliates && <TabsTrigger value="affiliates" className="data-[state=active]:bg-[var(--ds-surface,#fff)] data-[state=active]:shadow-sm">Affiliate System</TabsTrigger>}
            </TabsList>
            
            <div className="mt-6">
            {showFinance && activeTab === 'finance' && <FinanceReport />}
            {showRevenue && activeTab === 'revenue' && <RevenueReport />}
            {showSettlement && activeTab === 'settlement' && <SettlementReport />}
            {showAttendance && activeTab === 'attendance' && <AttendanceReport />}
            {showExams && activeTab === 'exams' && <ExamReport />}
            {showTranscripts && activeTab === 'transcripts' && <TranscriptReport />}
            {showCertificates && activeTab === 'certificates' && <CertificateReport />}
            {showAffiliates && activeTab === 'affiliates' && <AffiliateReport />}
            </div>
          </Tabs>
        </>
      )}
    </AnimatedPage>
  );
};

export default ReportsPage;
