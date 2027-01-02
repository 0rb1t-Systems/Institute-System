import React, { useMemo, useState } from 'react';
import { Helmet } from 'react-helmet';
import AnimatedPage from '@/components/AnimatedPage';
import PageHeader from '@/components/PageHeader';
import { useData } from '@/contexts/DataContext';
import { useAuth } from '@/contexts/AuthContext';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Trash2, Plus, Repeat, Pencil, FileText } from 'lucide-react';
import ExpenseInvoiceDialog from '@/components/finance/ExpenseInvoiceDialog';
import { useToast } from '@/components/ui/use-toast';
import { formatCurrency, formatDate } from '@/lib/utils';
import { notify, MESSAGES } from '@/lib/notify';

const monthKey = (d) => (d ? String(d).slice(0, 7) : '');
const firstOfMonth = (ym) => `${ym}-01`;
const currentMonthValue = () => new Date().toISOString().slice(0, 7);

const STAFF_CATEGORIES = [
  { value: 'media', label: 'Media' },
  { value: 'other', label: 'Other' },
];
const ALL_CATEGORIES = [
  { value: 'rent', label: 'Rent' },
  { value: 'electricity', label: 'Electricity' },
  ...STAFF_CATEGORIES,
];

const emptyExpenseForm = {
  category: 'other',
  assigned_month: currentMonthValue(),
  payee: '',
  amount: '',
  description: '',
  payment_date: '',
  status: 'due',
  is_recurring: false,
};

const ExpensesPayrollPage = () => {
  const { user } = useAuth();
  const isAdminOrFinance = user?.role === 'admin' || user?.role === 'finance';
  const categories = isAdminOrFinance ? ALL_CATEGORIES : STAFF_CATEGORIES;

  const {
    expenses,
    employees,
    payrollRecords,
    addExpense,
    updateExpenseData,
    deleteExpenseData,
    addEmployee,
    updateEmployeeData,
    deleteEmployeeData,
    generatePayroll,
    updatePayrollRecordData,
    deletePayrollRecordData,
  } = useData();
  const { toast } = useToast();

  // --- Expense register ---
  const [invoiceExpense, setInvoiceExpense] = useState(null);
  const [expenseForm, setExpenseForm] = useState(emptyExpenseForm);
  const [savingExpense, setSavingExpense] = useState(false);
  const [editExpenseTarget, setEditExpenseTarget] = useState(null);
  const [editExpenseForm, setEditExpenseForm] = useState(emptyExpenseForm);
  const [savingEditExpense, setSavingEditExpense] = useState(false);

  const bookedThisMonth = useMemo(() => {
    const m = currentMonthValue();
    return (expenses || [])
      .filter((e) => monthKey(e.assigned_month) === m)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  }, [expenses]);

  const paidThisMonth = useMemo(() => {
    const m = currentMonthValue();
    return (expenses || [])
      .filter((e) => monthKey(e.assigned_month) === m && e.status === 'paid')
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
  }, [expenses]);

  const handlePostExpense = async () => {
    if (!expenseForm.amount || Number(expenseForm.amount) <= 0) {
      toast({ variant: 'destructive', title: 'Invalid amount' });
      return;
    }
    setSavingExpense(true);
    try {
      await addExpense({
        ...expenseForm,
        assigned_month: firstOfMonth(expenseForm.assigned_month),
        payment_date: expenseForm.payment_date || null,
      });
      toast({ title: 'Expense posted' });
      setExpenseForm({ ...emptyExpenseForm, category: categories[0].value });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - postExpense', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSavingExpense(false);
    }
  };

  const toggleExpenseStatus = async (row) => {
    try {
      await updateExpenseData(row.id, {
        status: row.status === 'paid' ? 'due' : 'paid',
        payment_date: row.status === 'paid' ? null : new Date().toISOString().slice(0, 10),
      });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - toggleStatus', fallback: MESSAGES.UNEXPECTED });
    }
  };

  const handleDeleteExpense = async (id) => {
    try {
      await deleteExpenseData(id);
      toast({ title: 'Deleted' });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - deleteExpense', fallback: MESSAGES.UNEXPECTED });
    }
  };

  const openEditExpense = (row) => {
    setEditExpenseTarget(row);
    setEditExpenseForm({
      category: row.category,
      assigned_month: monthKey(row.assigned_month) || currentMonthValue(),
      payee: row.payee || '',
      amount: String(row.amount ?? ''),
      description: row.description || '',
      payment_date: row.payment_date || '',
      status: row.status || 'due',
      is_recurring: !!row.is_recurring,
    });
  };

  const handleSaveEditExpense = async () => {
    if (!editExpenseTarget) return;
    if (!editExpenseForm.amount || Number(editExpenseForm.amount) <= 0) {
      toast({ variant: 'destructive', title: 'Invalid amount' });
      return;
    }
    setSavingEditExpense(true);
    try {
      await updateExpenseData(editExpenseTarget.id, {
        ...editExpenseForm,
        assigned_month: firstOfMonth(editExpenseForm.assigned_month),
        payment_date: editExpenseForm.payment_date || null,
      });
      toast({ title: 'Expense updated' });
      setEditExpenseTarget(null);
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - editExpense', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSavingEditExpense(false);
    }
  };

  // --- Employees ---
  const [employeeForm, setEmployeeForm] = useState({ full_name: '', position: '', monthly_salary: '' });
  const [employeeDialogOpen, setEmployeeDialogOpen] = useState(false);
  const [savingEmployee, setSavingEmployee] = useState(false);
  const [editEmployeeTarget, setEditEmployeeTarget] = useState(null);
  const [editEmployeeForm, setEditEmployeeForm] = useState({ full_name: '', position: '', monthly_salary: '' });
  const [savingEditEmployee, setSavingEditEmployee] = useState(false);

  const handleCreateEmployee = async () => {
    if (!employeeForm.full_name) {
      toast({ variant: 'destructive', title: 'Name required' });
      return;
    }
    setSavingEmployee(true);
    try {
      await addEmployee(employeeForm);
      toast({ title: 'Employee added' });
      setEmployeeDialogOpen(false);
      setEmployeeForm({ full_name: '', position: '', monthly_salary: '' });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - addEmployee', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSavingEmployee(false);
    }
  };

  const toggleEmployeeStatus = async (emp) => {
    try {
      await updateEmployeeData(emp.id, { status: emp.status === 'active' ? 'inactive' : 'active' });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - toggleEmployee', fallback: MESSAGES.UNEXPECTED });
    }
  };

  const handleDeleteEmployee = async (id) => {
    try {
      await deleteEmployeeData(id);
      toast({ title: 'Deleted' });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - deleteEmployee', fallback: MESSAGES.UNEXPECTED });
    }
  };

  const openEditEmployee = (emp) => {
    setEditEmployeeTarget(emp);
    setEditEmployeeForm({
      full_name: emp.full_name || '',
      position: emp.position || '',
      monthly_salary: String(emp.monthly_salary ?? ''),
    });
  };

  const handleSaveEditEmployee = async () => {
    if (!editEmployeeTarget) return;
    if (!editEmployeeForm.full_name) {
      toast({ variant: 'destructive', title: 'Name required' });
      return;
    }
    setSavingEditEmployee(true);
    try {
      await updateEmployeeData(editEmployeeTarget.id, editEmployeeForm);
      toast({ title: 'Employee updated' });
      setEditEmployeeTarget(null);
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - editEmployee', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSavingEditEmployee(false);
    }
  };

  // --- Payroll ---
  const [payrollMonth, setPayrollMonth] = useState(currentMonthValue());
  const [generating, setGenerating] = useState(false);
  const [editPayrollTarget, setEditPayrollTarget] = useState(null);
  const [editPayrollForm, setEditPayrollForm] = useState({ adjustments: '', deductions: '', note: '' });
  const [savingEditPayroll, setSavingEditPayroll] = useState(false);

  const payrollRowsForMonth = useMemo(
    () => (payrollRecords || []).filter((r) => monthKey(r.period_month) === payrollMonth),
    [payrollRecords, payrollMonth]
  );
  const payrollTotalForMonth = payrollRowsForMonth.reduce((sum, r) => sum + Number(r.net_amount || 0), 0);

  const employeeNameFor = (id) => employees.find((e) => e.id === id)?.full_name || 'Unknown';

  const handleGeneratePayroll = async () => {
    setGenerating(true);
    try {
      const created = await generatePayroll(firstOfMonth(payrollMonth));
      toast({
        title: 'Payroll generated',
        description: Array.isArray(created) && created.length
          ? `${created.length} new record(s) created.`
          : 'No new records — payroll already exists for this month.',
      });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - generatePayroll', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setGenerating(false);
    }
  };

  const markPayrollPaid = async (row) => {
    try {
      await updatePayrollRecordData(row.id, {
        status: row.status === 'paid' ? 'pending' : 'paid',
        payment_date: row.status === 'paid' ? null : new Date().toISOString().slice(0, 10),
      });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - markPaid', fallback: MESSAGES.UNEXPECTED });
    }
  };

  const openEditPayroll = (row) => {
    setEditPayrollTarget(row);
    setEditPayrollForm({
      adjustments: String(row.adjustments ?? '0'),
      deductions: String(row.deductions ?? '0'),
      note: row.note || '',
    });
  };

  const handleSaveEditPayroll = async () => {
    if (!editPayrollTarget) return;
    setSavingEditPayroll(true);
    try {
      await updatePayrollRecordData(editPayrollTarget.id, editPayrollForm);
      toast({ title: 'Payroll record updated' });
      setEditPayrollTarget(null);
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - editPayroll', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSavingEditPayroll(false);
    }
  };

  const handleDeletePayroll = async (id) => {
    try {
      await deletePayrollRecordData(id);
      toast({ title: 'Deleted' });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - deletePayroll', fallback: MESSAGES.UNEXPECTED });
    }
  };

  const recurringExpenses = useMemo(() => (expenses || []).filter((e) => e.is_recurring), [expenses]);

  const postRecurringAgain = async (row) => {
    try {
      await addExpense({
        category: row.category,
        assigned_month: firstOfMonth(currentMonthValue()),
        payee: row.payee,
        amount: row.amount,
        description: row.description,
        status: 'due',
        is_recurring: true,
      });
      toast({ title: 'Posted for this month' });
    } catch (e) {
      notify.error(e, { context: 'ExpensesPayrollPage - postRecurring', fallback: MESSAGES.UNEXPECTED });
    }
  };

  return (
    <AnimatedPage>
      <Helmet><title>Expenses & Payroll - Admin Dashboard</title></Helmet>
      <PageHeader
        title="Expenses & Payroll"
        subtitle="Monthly expense register, employee salaries, and payroll generation."
      />

      <Tabs defaultValue="register" className="mt-6">
        <TabsList>
          <TabsTrigger value="register">Expense Register</TabsTrigger>
          {isAdminOrFinance && <TabsTrigger value="payroll">Payroll</TabsTrigger>}
          {isAdminOrFinance && <TabsTrigger value="employees">Employees</TabsTrigger>}
          <TabsTrigger value="recurring">Recurring</TabsTrigger>
        </TabsList>

        <TabsContent value="register" className="mt-4 space-y-6">
          {isAdminOrFinance && (
            <div className="grid gap-4 sm:grid-cols-3">
              <Card>
                <CardHeader className="pb-2"><CardDescription>Booked expenses (this month)</CardDescription></CardHeader>
                <CardContent><p className="text-2xl font-bold text-[var(--ds-danger,#DC2626)]">{formatCurrency(bookedThisMonth)}</p></CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardDescription>Paid expenses (this month)</CardDescription></CardHeader>
                <CardContent><p className="text-2xl font-bold text-[var(--ds-accent,#1F8A5B)]">{formatCurrency(paidThisMonth)}</p></CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardDescription>Due (this month)</CardDescription></CardHeader>
                <CardContent><p className="text-2xl font-bold text-[var(--ds-warning,#F59E0B)]">{formatCurrency(bookedThisMonth - paidThisMonth)}</p></CardContent>
              </Card>
            </div>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Register monthly expense</CardTitle>
              <CardDescription>
                {isAdminOrFinance
                  ? 'Rent, electricity, media and other operating expenses.'
                  : 'Media and other authorized expenses only.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label>Category</Label>
                <Select value={expenseForm.category} onValueChange={(v) => setExpenseForm({ ...expenseForm, category: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {categories.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Assigned month</Label>
                <Input type="month" value={expenseForm.assigned_month} onChange={(e) => setExpenseForm({ ...expenseForm, assigned_month: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Amount</Label>
                <Input type="number" min="0" step="0.01" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Payee</Label>
                <Input value={expenseForm.payee} onChange={(e) => setExpenseForm({ ...expenseForm, payee: e.target.value })} placeholder="Optional" />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label>Description / receipt</Label>
                <Input value={expenseForm.description} onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })} placeholder="Optional" />
              </div>
              <label className="flex items-center gap-2 text-sm sm:col-span-3">
                <input
                  type="checkbox"
                  checked={expenseForm.is_recurring}
                  onChange={(e) => setExpenseForm({ ...expenseForm, is_recurring: e.target.checked })}
                />
                Recurring monthly expense
              </label>
              <div className="sm:col-span-3">
                <Button onClick={handlePostExpense} disabled={savingExpense}>{savingExpense ? 'Posting...' : 'Post expense'}</Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Expense register</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Month</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>Payee</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(expenses || []).map((row) => (
                      <TableRow key={row.id}>
                        <TableCell>{monthKey(row.assigned_month)}</TableCell>
                        <TableCell className="capitalize">{row.category}</TableCell>
                        <TableCell>{row.payee || '-'}</TableCell>
                        <TableCell>{formatCurrency(row.amount)}</TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={row.status === 'paid'
                              ? 'border-[var(--ds-accent,#1F8A5B)]/30 text-[var(--ds-accent,#1F8A5B)]'
                              : 'border-[var(--ds-warning,#F59E0B)]/30 text-[var(--ds-warning,#F59E0B)]'}
                          >
                            {row.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="flex gap-1">
                          <Button size="sm" variant="outline" onClick={() => setInvoiceExpense(row)}>
                            <FileText className="mr-1 h-4 w-4" /> Invoice
                          </Button>
                          {isAdminOrFinance && (
                            <>
                              <Button size="sm" variant="outline" onClick={() => toggleExpenseStatus(row)}>
                                Mark {row.status === 'paid' ? 'due' : 'paid'}
                              </Button>
                              <Button size="icon" variant="ghost" onClick={() => openEditExpense(row)}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button size="icon" variant="ghost" onClick={() => handleDeleteExpense(row.id)}>
                                <Trash2 className="h-4 w-4 text-[var(--ds-danger,#DC2626)]" />
                              </Button>
                            </>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                    {(expenses || []).length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                          No expenses recorded yet.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {isAdminOrFinance && (
          <TabsContent value="payroll" className="mt-4 space-y-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
                <div>
                  <CardTitle>Monthly payroll</CardTitle>
                  <CardDescription>Total for {payrollMonth}: {formatCurrency(payrollTotalForMonth)}</CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  <Input type="month" value={payrollMonth} onChange={(e) => setPayrollMonth(e.target.value)} className="w-40" />
                  <Button onClick={handleGeneratePayroll} disabled={generating}>
                    {generating ? 'Generating...' : 'Generate payroll'}
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Employee</TableHead>
                        <TableHead>Base salary</TableHead>
                        <TableHead>Adjustments</TableHead>
                        <TableHead>Deductions</TableHead>
                        <TableHead>Net</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {payrollRowsForMonth.map((row) => (
                        <TableRow key={row.id}>
                          <TableCell>{employeeNameFor(row.employee_id)}</TableCell>
                          <TableCell>{formatCurrency(row.base_salary)}</TableCell>
                          <TableCell>{formatCurrency(row.adjustments)}</TableCell>
                          <TableCell>{formatCurrency(row.deductions)}</TableCell>
                          <TableCell className="font-medium">{formatCurrency(row.net_amount)}</TableCell>
                          <TableCell>
                            <Badge
                              variant="outline"
                              className={row.status === 'paid'
                                ? 'border-[var(--ds-accent,#1F8A5B)]/30 text-[var(--ds-accent,#1F8A5B)]'
                                : 'border-[var(--ds-warning,#F59E0B)]/30 text-[var(--ds-warning,#F59E0B)]'}
                            >
                              {row.status}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <Button size="sm" variant="outline" onClick={() => markPayrollPaid(row)}>
                                Mark {row.status === 'paid' ? 'pending' : 'paid'}
                              </Button>
                              <Button size="icon" variant="ghost" onClick={() => openEditPayroll(row)}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button size="icon" variant="ghost" onClick={() => handleDeletePayroll(row.id)}>
                                <Trash2 className="h-4 w-4 text-[var(--ds-danger,#DC2626)]" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                      {payrollRowsForMonth.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={7} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                            No payroll generated for this month yet.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            <Dialog open={!!editPayrollTarget} onOpenChange={(open) => !open && setEditPayrollTarget(null)}>
              <DialogContent>
                <DialogHeader><DialogTitle>Edit payroll record</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label>Adjustments (+)</Label>
                    <Input type="number" step="0.01" value={editPayrollForm.adjustments} onChange={(e) => setEditPayrollForm({ ...editPayrollForm, adjustments: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Deductions (-)</Label>
                    <Input type="number" step="0.01" value={editPayrollForm.deductions} onChange={(e) => setEditPayrollForm({ ...editPayrollForm, deductions: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Note</Label>
                    <Input value={editPayrollForm.note} onChange={(e) => setEditPayrollForm({ ...editPayrollForm, note: e.target.value })} placeholder="Optional" />
                  </div>
                </div>
                <DialogFooter>
                  <Button onClick={handleSaveEditPayroll} disabled={savingEditPayroll}>{savingEditPayroll ? 'Saving...' : 'Save changes'}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </TabsContent>
        )}

        {isAdminOrFinance && (
          <TabsContent value="employees" className="mt-4 space-y-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
                <div>
                  <CardTitle>Employees</CardTitle>
                  <CardDescription>Payroll roster — monthly salary per employee.</CardDescription>
                </div>
                <Button onClick={() => setEmployeeDialogOpen(true)}><Plus className="mr-2 h-4 w-4" /> Add employee</Button>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Position</TableHead>
                        <TableHead>Monthly salary</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(employees || []).map((emp) => (
                        <TableRow key={emp.id}>
                          <TableCell>{emp.full_name}</TableCell>
                          <TableCell>{emp.position || '-'}</TableCell>
                          <TableCell>{formatCurrency(emp.monthly_salary)}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="capitalize">{emp.status}</Badge>
                          </TableCell>
                          <TableCell className="flex gap-1">
                            <Button size="sm" variant="outline" onClick={() => toggleEmployeeStatus(emp)}>
                              {emp.status === 'active' ? 'Deactivate' : 'Activate'}
                            </Button>
                            <Button size="icon" variant="ghost" onClick={() => openEditEmployee(emp)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button size="icon" variant="ghost" onClick={() => handleDeleteEmployee(emp.id)}>
                              <Trash2 className="h-4 w-4 text-[var(--ds-danger,#DC2626)]" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {(employees || []).length === 0 && (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                            No employees yet.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            <Dialog open={employeeDialogOpen} onOpenChange={setEmployeeDialogOpen}>
              <DialogContent>
                <DialogHeader><DialogTitle>Add employee</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label>Full name</Label>
                    <Input value={employeeForm.full_name} onChange={(e) => setEmployeeForm({ ...employeeForm, full_name: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Position</Label>
                    <Input value={employeeForm.position} onChange={(e) => setEmployeeForm({ ...employeeForm, position: e.target.value })} placeholder="Optional" />
                  </div>
                  <div className="space-y-2">
                    <Label>Monthly salary</Label>
                    <Input type="number" min="0" step="0.01" value={employeeForm.monthly_salary} onChange={(e) => setEmployeeForm({ ...employeeForm, monthly_salary: e.target.value })} />
                  </div>
                </div>
                <DialogFooter>
                  <Button onClick={handleCreateEmployee} disabled={savingEmployee}>{savingEmployee ? 'Saving...' : 'Add employee'}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={!!editEmployeeTarget} onOpenChange={(open) => !open && setEditEmployeeTarget(null)}>
              <DialogContent>
                <DialogHeader><DialogTitle>Edit employee</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-2">
                    <Label>Full name</Label>
                    <Input value={editEmployeeForm.full_name} onChange={(e) => setEditEmployeeForm({ ...editEmployeeForm, full_name: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Position</Label>
                    <Input value={editEmployeeForm.position} onChange={(e) => setEditEmployeeForm({ ...editEmployeeForm, position: e.target.value })} placeholder="Optional" />
                  </div>
                  <div className="space-y-2">
                    <Label>Monthly salary</Label>
                    <Input type="number" min="0" step="0.01" value={editEmployeeForm.monthly_salary} onChange={(e) => setEditEmployeeForm({ ...editEmployeeForm, monthly_salary: e.target.value })} />
                  </div>
                </div>
                <DialogFooter>
                  <Button onClick={handleSaveEditEmployee} disabled={savingEditEmployee}>{savingEditEmployee ? 'Saving...' : 'Save changes'}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

          </TabsContent>
        )}

        <TabsContent value="recurring" className="mt-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Repeat className="h-5 w-5" /> Recurring expenses</CardTitle>
              <CardDescription>Entries marked recurring — post again for the current month in one click.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Category</TableHead>
                      <TableHead>Payee</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Last month</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recurringExpenses.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="capitalize">{row.category}</TableCell>
                        <TableCell>{row.payee || '-'}</TableCell>
                        <TableCell>{formatCurrency(row.amount)}</TableCell>
                        <TableCell>{monthKey(row.assigned_month)}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button size="sm" variant="outline" onClick={() => postRecurringAgain(row)}>
                              Post this month
                            </Button>
                            {isAdminOrFinance && (
                              <>
                                <Button size="icon" variant="ghost" onClick={() => openEditExpense(row)}>
                                  <Pencil className="h-4 w-4" />
                                </Button>
                                <Button size="icon" variant="ghost" onClick={() => handleDeleteExpense(row.id)}>
                                  <Trash2 className="h-4 w-4 text-[var(--ds-danger,#DC2626)]" />
                                </Button>
                              </>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                    {recurringExpenses.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                          No recurring expenses marked yet.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={!!editExpenseTarget} onOpenChange={(open) => !open && setEditExpenseTarget(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Edit expense</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Category</Label>
              <Select value={editExpenseForm.category} onValueChange={(v) => setEditExpenseForm({ ...editExpenseForm, category: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {categories.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Assigned month</Label>
              <Input type="month" value={editExpenseForm.assigned_month} onChange={(e) => setEditExpenseForm({ ...editExpenseForm, assigned_month: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Amount</Label>
              <Input type="number" min="0" step="0.01" value={editExpenseForm.amount} onChange={(e) => setEditExpenseForm({ ...editExpenseForm, amount: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Payee</Label>
              <Input value={editExpenseForm.payee} onChange={(e) => setEditExpenseForm({ ...editExpenseForm, payee: e.target.value })} placeholder="Optional" />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label>Description / receipt</Label>
              <Input value={editExpenseForm.description} onChange={(e) => setEditExpenseForm({ ...editExpenseForm, description: e.target.value })} placeholder="Optional" />
            </div>
            <div className="space-y-2">
              <Label>Status</Label>
              <Select value={editExpenseForm.status} onValueChange={(v) => setEditExpenseForm({ ...editExpenseForm, status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="due">Due</SelectItem>
                  <SelectItem value="paid">Paid</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={editExpenseForm.is_recurring}
                onChange={(e) => setEditExpenseForm({ ...editExpenseForm, is_recurring: e.target.checked })}
              />
              Recurring monthly expense
            </label>
          </div>
          <DialogFooter>
            <Button onClick={handleSaveEditExpense} disabled={savingEditExpense}>{savingEditExpense ? 'Saving...' : 'Save changes'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ExpenseInvoiceDialog expense={invoiceExpense} onClose={() => setInvoiceExpense(null)} />
    </AnimatedPage>
  );
};

export default ExpensesPayrollPage;
