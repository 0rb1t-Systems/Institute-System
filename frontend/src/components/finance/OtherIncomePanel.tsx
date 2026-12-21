import React, { useState } from 'react';
import { useData } from '@/contexts/DataContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Trash2 } from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import { formatCurrency, formatDate } from '@/lib/utils';
import { notify, MESSAGES } from '@/lib/notify';

const emptyForm = {
  source: '',
  category: '',
  amount: '',
  transaction_date: new Date().toISOString().slice(0, 10),
  method: 'cash',
  reference: '',
  description: '',
};

/** Income management — Other income tab: misc receipts not tied to fees/consultancy. */
const OtherIncomePanel = () => {
  const { otherIncome, addOtherIncome, deleteOtherIncomeData } = useData();
  const { toast } = useToast();
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);

  const total = (otherIncome || []).reduce((sum, r) => sum + Number(r.amount || 0), 0);

  const handleSubmit = async () => {
    if (!form.source || !form.amount) {
      toast({ variant: 'destructive', title: 'Missing fields', description: 'Source and amount are required.' });
      return;
    }
    setSaving(true);
    try {
      await addOtherIncome(form);
      toast({ title: 'Receipt posted' });
      setForm(emptyForm);
    } catch (e) {
      notify.error(e, { context: 'OtherIncomePanel - create', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteOtherIncomeData(id);
      toast({ title: 'Deleted' });
    } catch (e) {
      notify.error(e, { context: 'OtherIncomePanel - delete', fallback: MESSAGES.UNEXPECTED });
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>New receipt</CardTitle>
          <CardDescription>Record income not tied to student fees or consultancy.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <Label>Source</Label>
            <Input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} placeholder="e.g. Donation, equipment sale" />
          </div>
          <div className="space-y-2">
            <Label>Category</Label>
            <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="Optional" />
          </div>
          <div className="space-y-2">
            <Label>Amount</Label>
            <Input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Date</Label>
            <Input type="date" value={form.transaction_date} onChange={(e) => setForm({ ...form, transaction_date: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label>Method</Label>
            <Select value={form.method} onValueChange={(v) => setForm({ ...form, method: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="cash">Cash</SelectItem>
                <SelectItem value="bank">Bank</SelectItem>
                <SelectItem value="waafipay">WaafiPay</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Reference</Label>
            <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="Optional" />
          </div>
          <div className="space-y-2 sm:col-span-3">
            <Label>Description</Label>
            <Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Optional" />
          </div>
          <div className="sm:col-span-3">
            <Button onClick={handleSubmit} disabled={saving}>{saving ? 'Posting...' : 'Post receipt'}</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Other income</CardTitle>
          <CardDescription>Total posted: {formatCurrency(total)}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-[var(--ds-radius-md,8px)] border border-[var(--ds-border,#DDE5DF)]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {(otherIncome || []).map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>{formatDate(row.transaction_date)}</TableCell>
                    <TableCell>{row.source}</TableCell>
                    <TableCell>{row.category || '-'}</TableCell>
                    <TableCell className="capitalize">{row.method}</TableCell>
                    <TableCell className="text-[var(--ds-accent,#1F8A5B)]">{formatCurrency(row.amount)}</TableCell>
                    <TableCell>
                      <Button size="icon" variant="ghost" onClick={() => handleDelete(row.id)}>
                        <Trash2 className="h-4 w-4 text-[var(--ds-danger,#DC2626)]" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {(otherIncome || []).length === 0 && (
                  <TableRow>
                    <TableCell colSpan={6} className="py-6 text-center text-sm text-[var(--ds-text-tertiary,#8A978E)]">
                      No other income recorded yet.
                    </TableCell>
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

export default OtherIncomePanel;
