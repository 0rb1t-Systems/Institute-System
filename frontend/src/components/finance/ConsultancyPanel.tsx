import React, { useState, useMemo } from 'react';
import { useData } from '@/contexts/DataContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/use-toast';
import { formatCurrency, formatDate } from '@/lib/utils';
import { notify, MESSAGES } from '@/lib/notify';
import { Plus } from 'lucide-react';

const emptyEngagement = {
  client_name: '',
  program_name: '',
  instructor_id: '',
  billing_type: 'monthly',
  monthly_rate: '',
  unit_rate: '',
  quantity: '',
  fixed_amount: '',
  start_month: '',
  end_month: '',
  notes: '',
};

/** Income management — Consultancy tab: training engagements + payments. */
const ConsultancyPanel = () => {
  const {
    consultancyEngagements,
    consultancyPayments,
    users,
    addConsultancyEngagement,
    addConsultancyPayment,
  } = useData();
  const { toast } = useToast();

  const instructors = useMemo(() => (users || []).filter((u) => u.role === 'instructor'), [users]);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [form, setForm] = useState(emptyEngagement);
  const [saving, setSaving] = useState(false);

  const [payTarget, setPayTarget] = useState(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [paying, setPaying] = useState(false);

  const collectedFor = (engagementId) =>
    (consultancyPayments || [])
      .filter((p) => p.engagement_id === engagementId)
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  const handleCreate = async () => {
    if (!form.client_name || !form.program_name) {
      toast({ variant: 'destructive', title: 'Missing fields', description: 'Client and program are required.' });
      return;
    }
    setSaving(true);
    try {
      await addConsultancyEngagement(form);
      toast({ title: 'Engagement created' });
      setIsFormOpen(false);
      setForm(emptyEngagement);
    } catch (e) {
      notify.error(e, { context: 'ConsultancyPanel - create', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSaving(false);
    }
  };

  const handleRecordPayment = async () => {
    if (!payTarget) return;
    setPaying(true);
    try {
      await addConsultancyPayment({ engagement_id: payTarget.id, amount: payAmount, method: payMethod });
      toast({ title: 'Payment recorded' });
      setPayTarget(null);
      setPayAmount('');
    } catch (e) {
      notify.error(e, { context: 'ConsultancyPanel - pay', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setPaying(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <div>
            <CardTitle>Training engagements</CardTitle>
            <CardDescription>
              Client/program contracts, billed monthly, as a fixed fee, or by unit rate.
            </CardDescription>
          </div>
          <Button onClick={() => setIsFormOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> New engagement
          </Button>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Client / Program</TableHead>
                  <TableHead>Instructor</TableHead>
                  <TableHead>Billing</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Contract</TableHead>
                  <TableHead>Collected</TableHead>
                  <TableHead>Balance</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(consultancyEngagements || []).map((eng) => {
                  const collected = collectedFor(eng.id);
                  const balance = Number(eng.total_contract || 0) - collected;
                  const instructor = instructors.find((i) => i.id === eng.instructor_id);
                  return (
                    <TableRow key={eng.id}>
                      <TableCell>
                        <div className="font-medium">{eng.client_name}</div>
                        <div className="text-xs text-[var(--ds-text-tertiary,#8A978E)]">{eng.program_name}</div>
                      </TableCell>
                      <TableCell>{instructor?.full_name || '-'}</TableCell>
                      <TableCell className="capitalize">{eng.billing_type}</TableCell>
                      <TableCell>
                        {eng.start_month ? formatDate(eng.start_month) : '-'} – {eng.end_month ? formatDate(eng.end_month) : '-'}
                      </TableCell>
                      <TableCell>{formatCurrency(eng.total_contract || 0)}</TableCell>
                      <TableCell className="text-[var(--ds-accent,#1F8A5B)]">{formatCurrency(collected)}</TableCell>
                      <TableCell>{formatCurrency(Math.max(0, balance))}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize">{eng.status}</Badge>
                      </TableCell>
                      <TableCell>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={balance <= 0}
                          onClick={() => { setPayTarget(eng); setPayAmount(''); }}
                        >
                          Record payment
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {(consultancyEngagements || []).length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                      No consultancy engagements yet.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Dialog open={isFormOpen} onOpenChange={setIsFormOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>New consultancy engagement</DialogTitle></DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Client</Label>
              <Input value={form.client_name} onChange={(e) => setForm({ ...form, client_name: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Program / training</Label>
              <Input value={form.program_name} onChange={(e) => setForm({ ...form, program_name: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>Instructor</Label>
              <Select value={form.instructor_id || 'none'} onValueChange={(v) => setForm({ ...form, instructor_id: v === 'none' ? '' : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {instructors.map((i) => (
                    <SelectItem key={i.id} value={i.id}>{i.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Billing type</Label>
              <Select value={form.billing_type} onValueChange={(v) => setForm({ ...form, billing_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="fixed">Fixed</SelectItem>
                  <SelectItem value="rate">Rate-based</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Start month</Label>
              <Input type="date" value={form.start_month} onChange={(e) => setForm({ ...form, start_month: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>End month</Label>
              <Input type="date" value={form.end_month} onChange={(e) => setForm({ ...form, end_month: e.target.value })} />
            </div>

            {form.billing_type === 'monthly' && (
              <div className="space-y-2">
                <Label>Monthly rate</Label>
                <Input type="number" min="0" step="0.01" value={form.monthly_rate} onChange={(e) => setForm({ ...form, monthly_rate: e.target.value })} />
              </div>
            )}
            {form.billing_type === 'fixed' && (
              <div className="space-y-2">
                <Label>Fixed amount</Label>
                <Input type="number" min="0" step="0.01" value={form.fixed_amount} onChange={(e) => setForm({ ...form, fixed_amount: e.target.value })} />
              </div>
            )}
            {form.billing_type === 'rate' && (
              <>
                <div className="space-y-2">
                  <Label>Unit rate</Label>
                  <Input type="number" min="0" step="0.01" value={form.unit_rate} onChange={(e) => setForm({ ...form, unit_rate: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Quantity</Label>
                  <Input type="number" min="0" step="0.01" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button onClick={handleCreate} disabled={saving}>{saving ? 'Saving...' : 'Create engagement'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!payTarget} onOpenChange={(open) => !open && setPayTarget(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record consultancy payment</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label>Amount</Label>
              <Input type="number" min="0" step="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Method</Label>
              <Select value={payMethod} onValueChange={setPayMethod}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="bank">Bank</SelectItem>
                  <SelectItem value="waafipay">WaafiPay</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={handleRecordPayment} disabled={paying}>{paying ? 'Recording...' : 'Record payment'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ConsultancyPanel;
