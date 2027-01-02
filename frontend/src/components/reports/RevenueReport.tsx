import ClassSelect from '@/components/ClassSelect';
import React, { useState, useMemo } from 'react';
import { useData } from '@/contexts/DataContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCurrency, formatDate } from '@/lib/utils';
import { FileDown } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import jsPDF from 'jspdf';
import 'jspdf-autotable';

const INCOME_TYPES = [
  { value: 'all', label: 'All types' },
  { value: 'registration', label: 'Registration' },
  { value: 'student', label: 'Student fee' },
  { value: 'certificate', label: 'Certificate' },
  { value: 'consultancy', label: 'Consultancy' },
  { value: 'other', label: 'Other' },
];

const paymentIncomeType = (p) => {
  if (p.is_registration_fee) return 'registration';
  if (p.is_certificate_fee) return 'certificate';
  return 'student';
};

const RevenueReport = () => {
  const {
    payments: allPayments, students, reportClasses: classes,
    instructorEarnings: allInstructorEarnings = [], affiliateSettlements: allAffiliateSettlements = [],
    consultancyPayments: allConsultancyPayments = [], otherIncome: allOtherIncome = [],
    expenses: allExpenses = [], payrollRecords: allPayrollRecords = [],
  } = useData();
  const [classFilter, setClassFilter] = useState('all');

  // With a class selected, only money tied to that class counts. Consultancy,
  // other income, payroll and operating expenses are not class-scoped.
  const scoped = useMemo(() => {
    const isAll = classFilter === 'all';
    const ofClass = (rows) => (isAll ? rows || [] : (rows || []).filter((r) => r.class_id === classFilter));
    const unscoped = (rows) => (isAll ? rows || [] : []);
    return {
      payments: ofClass(allPayments),
      instructorEarnings: ofClass(allInstructorEarnings),
      affiliateSettlements: ofClass(allAffiliateSettlements),
      consultancyPayments: unscoped(allConsultancyPayments),
      otherIncome: unscoped(allOtherIncome),
      expenses: unscoped(allExpenses),
      payrollRecords: unscoped(allPayrollRecords),
    };
  }, [classFilter, allPayments, allInstructorEarnings, allAffiliateSettlements,
    allConsultancyPayments, allOtherIncome, allExpenses, allPayrollRecords]);
  const {
    payments, instructorEarnings, affiliateSettlements,
    consultancyPayments, otherIncome, expenses, payrollRecords,
  } = scoped;
  const [startDate, setStartDate] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return d.toISOString().split('T')[0];
  });
  const [endDate, setEndDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [incomeType, setIncomeType] = useState('all');

  const inRange = (dateStr) => {
    if (!dateStr) return false;
    const d = String(dateStr).split('T')[0];
    return d >= startDate && d <= endDate;
  };

  const filteredPayments = useMemo(() => {
    if (incomeType === 'consultancy' || incomeType === 'other') return [];
    return payments
      .filter((p) => inRange(p.payment_date))
      .filter((p) => incomeType === 'all' || paymentIncomeType(p) === incomeType)
      .sort((a, b) => Number(new Date(a.payment_date)) - Number(new Date(b.payment_date)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, startDate, endDate, incomeType]);

  const filteredConsultancy = useMemo(
    () => (incomeType === 'all' || incomeType === 'consultancy')
      ? (consultancyPayments || []).filter((p) => inRange(p.paid_at))
      : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [consultancyPayments, startDate, endDate, incomeType]
  );
  const filteredOtherIncome = useMemo(
    () => (incomeType === 'all' || incomeType === 'other')
      ? (otherIncome || []).filter((o) => inRange(o.transaction_date))
      : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [otherIncome, startDate, endDate, incomeType]
  );

  const breakdown = useMemo(() => {
    const all = payments.filter((p) => inRange(p.payment_date));
    const sumKind = (kind) => all.filter((p) => paymentIncomeType(p) === kind).reduce((s, p) => s + Number(p.amount || 0), 0);
    const consultancyTotal = (consultancyPayments || []).filter((p) => inRange(p.paid_at)).reduce((s, p) => s + Number(p.amount || 0), 0);
    const otherTotal = (otherIncome || []).filter((o) => inRange(o.transaction_date)).reduce((s, o) => s + Number(o.amount || 0), 0);
    return {
      registration: sumKind('registration'),
      student: sumKind('student'),
      certificate: sumKind('certificate'),
      consultancy: consultancyTotal,
      other: otherTotal,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, consultancyPayments, otherIncome, startDate, endDate]);

  const grossCollection = breakdown.registration + breakdown.student + breakdown.certificate + breakdown.consultancy + breakdown.other;

  const expenseTotal = useMemo(() => {
    const instr = (instructorEarnings || []).filter((e) => inRange(e.created_at)).reduce((s, e) => s + Number(e.amount || 0), 0);
    const aff = (affiliateSettlements || []).filter((c) => inRange(c.created_at)).reduce((s, c) => s + Number(c.amount || 0), 0);
    const payroll = (payrollRecords || []).filter((r) => inRange(r.period_month)).reduce((s, r) => s + Number(r.net_amount || 0), 0);
    const other = (expenses || []).filter((e) => inRange(e.assigned_month)).reduce((s, e) => s + Number(e.amount || 0), 0);
    return instr + aff + payroll + other;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instructorEarnings, affiliateSettlements, payrollRecords, expenses, startDate, endDate]);

  const netResult = grossCollection - expenseTotal;

  const chartData = useMemo(() => {
    const grouped: any = {};
    payments.filter((p) => inRange(p.payment_date)).forEach((p) => {
      const date = p.payment_date.split('T')[0];
      grouped[date] = (grouped[date] || 0) + Number(p.amount || 0);
    });
    (consultancyPayments || []).filter((p) => inRange(p.paid_at)).forEach((p) => {
      const date = String(p.paid_at).split('T')[0];
      grouped[date] = (grouped[date] || 0) + Number(p.amount || 0);
    });
    (otherIncome || []).filter((o) => inRange(o.transaction_date)).forEach((o) => {
      const date = String(o.transaction_date).split('T')[0];
      grouped[date] = (grouped[date] || 0) + Number(o.amount || 0);
    });
    return Object.entries(grouped)
      .map(([date, amount]) => ({ date, amount }))
      .sort((a, b) => Number(new Date(a.date)) - Number(new Date(b.date)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payments, consultancyPayments, otherIncome, startDate, endDate]);

  const generatePDF = () => {
    const doc = new jsPDF();
    doc.text(`Revenue Report`, 14, 20);
    const classLabel = classFilter === 'all' ? 'All Classes' : classes.find((c) => c.id === classFilter)?.name || '';
    doc.text(`Period: ${startDate} to ${endDate}  |  ${classLabel}`, 14, 28);
    doc.text(`Gross Collection: ${formatCurrency(grossCollection)}`, 14, 36);
    doc.text(`Expense Total: ${formatCurrency(expenseTotal)}`, 14, 44);
    doc.text(`Net Result: ${formatCurrency(netResult)}`, 14, 52);

    const tableRows = filteredPayments.map((p) => {
      const s = students.find((st) => st.id === p.student_id);
      const c = classes.find((cls) => cls.id === p.class_id);
      return [formatDate(p.payment_date), s?.name || s?.full_name || 'Unknown', c?.name || '-', p.method, paymentIncomeType(p), formatCurrency(p.amount)];
    });

    doc.autoTable({
      startY: 60,
      head: [['Date', 'Student', 'Class', 'Method', 'Type', 'Amount']],
      body: tableRows,
    });
    doc.save(`Revenue_Report_${startDate}_${endDate}.pdf`);
  };

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="flex flex-col md:flex-row gap-4 bg-[var(--ds-surface-muted,#F7FAF8)] p-4 rounded-lg border border-[var(--ds-border,#DDE5DF)] items-end">
        <div className="grid gap-2">
          <Label>Start Date</Label>
          <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label>End Date</Label>
          <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
        <div className="grid w-full gap-2 md:w-56">
          <Label>Class</Label>
          <ClassSelect
            value={classFilter}
            onValueChange={setClassFilter}
            classes={classes}
            extraOptions={[{ value: 'all', label: 'All Classes' }]}
          />
        </div>
        <div className="grid gap-2">
          <Label>Income type</Label>
          <Select value={incomeType} onValueChange={setIncomeType}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {INCOME_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex-1" />
        <Button onClick={generatePDF} variant="outline"><FileDown className="mr-2 h-4 w-4" /> Export PDF</Button>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Gross collection</CardDescription></CardHeader>
          <CardContent><p className="text-2xl font-bold text-[var(--ds-accent,#1F8A5B)]">{formatCurrency(grossCollection)}</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Expense total</CardDescription></CardHeader>
          <CardContent><p className="text-2xl font-bold text-[var(--ds-danger,#DC2626)]">{formatCurrency(expenseTotal)}</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Net result</CardDescription></CardHeader>
          <CardContent><p className={`text-2xl font-bold ${netResult >= 0 ? 'text-[var(--ds-accent,#1F8A5B)]' : 'text-[var(--ds-danger,#DC2626)]'}`}>{formatCurrency(netResult)}</p></CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Chart */}
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Collections Over Time</CardTitle></CardHeader>
          <CardContent className="h-[300px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10B981" stopOpacity={0.8} />
                    <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="date" />
                <YAxis />
                <Tooltip formatter={(value: any) => formatCurrency(value)} />
                <Area type="monotone" dataKey="amount" stroke="#10B981" fillOpacity={1} fill="url(#colorRevenue)" />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Income breakdown */}
        <Card>
          <CardHeader><CardTitle>Income breakdown</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {[
              ['Registration', breakdown.registration],
              ['Student fee', breakdown.student],
              ['Certificate', breakdown.certificate],
              ['Consultancy', breakdown.consultancy],
              ['Other', breakdown.other],
            ].map(([label, value]) => (
              <div key={label as string} className="flex items-center justify-between text-sm">
                <span className="text-[var(--ds-text-secondary,#5B6B61)]">{label}</span>
                <span className="font-medium text-[var(--ds-text-primary,#122018)]">{formatCurrency(value as number)}</span>
              </div>
            ))}
            <div className="flex items-center justify-between border-t border-[var(--ds-border,#DDE5DF)] pt-2 text-sm font-semibold">
              <span>Total</span>
              <span className="text-[var(--ds-accent,#1F8A5B)]">{formatCurrency(grossCollection)}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Table */}
      <Card>
        <CardHeader><CardTitle>Transactions</CardTitle></CardHeader>
        <CardContent>
          <div className="rounded-md border border-[var(--ds-border,#DDE5DF)] max-h-[500px] overflow-y-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-[var(--ds-border,#DDE5DF)] bg-[var(--ds-surface-muted,#F7FAF8)] hover:bg-[var(--ds-surface-muted,#F7FAF8)]">
                  <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Date</TableHead>
                  <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Student</TableHead>
                  <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Class</TableHead>
                  <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Method</TableHead>
                  <TableHead className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Type</TableHead>
                  <TableHead className="text-right text-[11px] font-semibold uppercase tracking-wide text-[var(--ds-text-tertiary,#8A978E)]">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredPayments.length > 0 ? (
                  filteredPayments.map((p) => {
                    const s = students.find((st) => st.id === p.student_id);
                    const c = classes.find((cls) => cls.id === p.class_id);
                    return (
                      <TableRow key={p.id} className="border-[var(--ds-border,#DDE5DF)] hover:bg-[var(--ds-surface-muted,#F7FAF8)]">
                        <TableCell className="text-[var(--ds-text-secondary,#5B6B61)]">{formatDate(p.payment_date)}</TableCell>
                        <TableCell className="font-medium text-[var(--ds-text-primary,#122018)]">{s?.name || s?.full_name || 'Unknown'}</TableCell>
                        <TableCell>{c?.name || '-'}</TableCell>
                        <TableCell>{p.method}</TableCell>
                        <TableCell className="capitalize">{paymentIncomeType(p)}</TableCell>
                        <TableCell className="text-right font-mono">{formatCurrency(p.amount)}</TableCell>
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-4 text-[var(--ds-text-tertiary,#8A978E)]">No transactions in this range.</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default RevenueReport;
