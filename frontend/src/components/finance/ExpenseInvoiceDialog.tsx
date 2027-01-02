import React, { useState } from 'react';
import { Download, Loader2, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/contexts/AuthContext';
import { formatCurrency, formatDate } from '@/lib/utils';
import { notify, MESSAGES } from '@/lib/notify';

/** Stable, human-readable invoice number derived from the expense row. */
export const expenseInvoiceNumber = (expense: any) =>
  `EXP-${String(expense.assigned_month || '').slice(0, 7).replace('-', '')}-${String(expense.id).slice(0, 6).toUpperCase()}`;

const titleCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

/** Logo as a data URL for jsPDF; null if it can't be loaded (PDF is still produced). */
const loadLogo = async (url?: string | null): Promise<string | null> => {
  if (!url) return null;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 400 / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 400) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 400) * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
};

const detailRows = (expense: any): [string, string][] => [
  ['Invoice number', expenseInvoiceNumber(expense)],
  ['Month', String(expense.assigned_month || '').slice(0, 7)],
  ['Category', titleCase(expense.category)],
  ['Paid to', expense.payee || '-'],
  ['Description', expense.description || '-'],
  ['Status', titleCase(expense.status)],
  ['Payment date', expense.payment_date ? formatDate(expense.payment_date) : '-'],
];

const buildPdf = async (expense: any, institution: any) => {
  const [{ default: JsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const doc = new JsPDF({ unit: 'mm', format: 'a4' });
  const width = doc.internal.pageSize.getWidth();

  const logo = await loadLogo(institution?.logo_url);
  if (logo) {
    const { width: w, height: h } = doc.getImageProperties(logo);
    const fit = Math.min(24 / w, 24 / h);
    doc.addImage(logo, 'PNG', 14, 12, w * fit, h * fit);
  }
  const left = logo ? 42 : 14;
  doc.setFontSize(13);
  const nameLines = doc.splitTextToSize(institution?.name || 'Institution', width - left - 60);
  doc.text(nameLines, left, 18);
  doc.setFontSize(9);
  const contact = [institution?.address, institution?.phone, institution?.email].filter(Boolean);
  doc.text(contact, left, 18 + nameLines.length * 6);
  doc.setFontSize(16);
  doc.text('INVOICE', width - 14, 18, { align: 'right' });

  autoTable(doc, {
    startY: 48,
    theme: 'grid',
    body: [...detailRows(expense), ['Amount', formatCurrency(expense.amount)]],
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 45 } },
    styles: { fontSize: 10, cellPadding: 3 },
  });

  const y = (doc as any).lastAutoTable.finalY + 30;
  doc.setFontSize(10);
  doc.line(14, y, 80, y);
  doc.text('Authorized by', 14, y + 6);
  doc.line(width - 80, y, width - 14, y);
  doc.text('Received by', width - 80, y + 6);
  if (institution?.invoice_footer_text) {
    doc.setFontSize(9);
    doc.text(doc.splitTextToSize(institution.invoice_footer_text, width - 28), 14, y + 20);
  }
  return doc;
};

const ExpenseInvoiceDialog = ({ expense, onClose }: { expense: any; onClose: () => void }) => {
  const { institution } = useAuth();
  const [busy, setBusy] = useState<'print' | 'download' | null>(null);

  const run = async (mode: 'print' | 'download') => {
    // Open the print tab synchronously, otherwise the browser blocks the popup.
    const tab = mode === 'print' ? window.open('', '_blank') : null;
    setBusy(mode);
    try {
      const doc = await buildPdf(expense, institution);
      if (tab) {
        doc.autoPrint();
        tab.location.href = String(doc.output('bloburl'));
      } else {
        doc.save(`${expenseInvoiceNumber(expense)}.pdf`);
      }
    } catch (e) {
      tab?.close();
      notify.error(e, { context: 'ExpenseInvoiceDialog', fallback: MESSAGES.UNEXPECTED });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={!!expense} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Expense invoice</DialogTitle>
        </DialogHeader>
        {expense && (
          <>
            <div className="max-h-[60vh] overflow-y-auto rounded-md border p-4 text-sm">
              <div className="mb-3 flex items-center gap-3 border-b pb-3">
                {institution?.logo_url && (
                  <img src={institution.logo_url} alt="" className="h-10 w-10 shrink-0 object-contain" />
                )}
                <p className="min-w-0 font-semibold">{institution?.name}</p>
              </div>
              <dl className="space-y-1.5">
                {detailRows(expense).map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-4">
                    <dt className="shrink-0 opacity-70">{label}</dt>
                    <dd className="break-words text-right">{value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 flex justify-between border-t pt-3 text-base font-semibold">
                <span>Amount</span>
                <span className="font-mono">{formatCurrency(expense.amount)}</span>
              </div>
            </div>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => run('print')} disabled={!!busy}>
                {busy === 'print' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}
                Print
              </Button>
              <Button onClick={() => run('download')} disabled={!!busy}>
                {busy === 'download' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                Download PDF
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default ExpenseInvoiceDialog;
