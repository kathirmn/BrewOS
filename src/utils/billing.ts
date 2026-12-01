import { Bill, BillItem, CafeSettings, DiscountType } from '../types/brewos';

export function formatINR(amount: number): string {
  const rounded = Math.round((amount + Number.EPSILON) * 100) / 100;
  return `₹${rounded.toLocaleString('en-IN', {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function computeBillTotals(
  items: BillItem[],
  discountType: DiscountType,
  discountValue: number
): {
  subtotal: number;
  discount_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  total: number;
} {
  const activeItems = items.filter((item) => !item.voided);
  const subtotal = roundMoney(
    activeItems.reduce((sum, item) => sum + item.unit_price * item.quantity, 0)
  );

  let discount_amount = 0;
  if (discountType === 'PERCENT' && discountValue > 0) {
    const pct = Math.min(100, Math.max(0, discountValue));
    discount_amount = roundMoney((subtotal * pct) / 100);
  } else if (discountType === 'FLAT' && discountValue > 0) {
    discount_amount = roundMoney(Math.min(subtotal, Math.max(0, discountValue)));
  }

  const taxable = Math.max(0, roundMoney(subtotal - discount_amount));
  const cgst_amount = roundMoney(taxable * 0.025);
  const sgst_amount = roundMoney(taxable * 0.025);
  const total = roundMoney(taxable + cgst_amount + sgst_amount);

  return {
    subtotal,
    discount_amount,
    cgst_amount,
    sgst_amount,
    total,
  };
}

export function buildThermalReceiptText(bill: Bill, settings: CafeSettings): string {
  const width = settings.receiptWidth === '80mm' ? 42 : 32;
  const divider = '-'.repeat(width);
  const eqDivider = '='.repeat(width);

  const center = (text: string) => {
    const trimmed = text.slice(0, width);
    const pad = Math.max(0, Math.floor((width - trimmed.length) / 2));
    return ' '.repeat(pad) + trimmed;
  };

  const row = (left: string, right: string) => {
    const maxLeft = Math.max(4, width - right.length - 1);
    const l = left.length > maxLeft ? left.slice(0, maxLeft - 1) + '.' : left;
    const spaces = Math.max(1, width - l.length - right.length);
    return l + ' '.repeat(spaces) + right;
  };

  const dateStr = new Date(bill.paid_at || bill.created_at).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const lines: string[] = [
    center(settings.cafeName.toUpperCase()),
    center(settings.address),
    settings.gstin ? center(`GSTIN: ${settings.gstin}`) : '',
    eqDivider,
    row(`Bill: ${bill.bill_id}`, `Table: ${bill.table_id}`),
    row(`Guest: ${bill.customer_name}`, bill.payment_method || bill.status),
    `Date: ${dateStr}`,
    divider,
  ].filter(Boolean);

  const activeItems = bill.items.filter((i) => !i.voided);
  for (const item of activeItems) {
    const lineTotal = roundMoney(item.unit_price * item.quantity);
    lines.push(row(`${item.quantity}x ${item.name}`, `Rs.${lineTotal.toFixed(2)}`));
    if (item.modifiers.length > 0) {
      lines.push(`   (${item.modifiers.map((m) => m.optionLabel).join(', ')})`);
    }
  }

  lines.push(divider);
  lines.push(row('Subtotal', `Rs.${bill.subtotal.toFixed(2)}`));
  if (bill.discount_amount > 0) {
    lines.push(row('Discount', `-Rs.${bill.discount_amount.toFixed(2)}`));
  }
  lines.push(row('CGST (2.5%)', `Rs.${bill.cgst_amount.toFixed(2)}`));
  lines.push(row('SGST (2.5%)', `Rs.${bill.sgst_amount.toFixed(2)}`));
  lines.push(eqDivider);
  lines.push(row('GRAND TOTAL', `Rs.${bill.total.toFixed(2)}`));
  lines.push(eqDivider);
  lines.push(center('Thank you for dining with us!'));
  lines.push(center('Powered by BrewOS'));
  lines.push('\n\n');

  return lines.join('\n');
}

export function buildRawBTIntentUrl(bill: Bill, settings: CafeSettings): string {
  const receiptText = buildThermalReceiptText(bill, settings);
  const bytes = new TextEncoder().encode(receiptText);
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  const base64 = btoa(binary);
  return `rawbt:base64,${base64}`;
}

export function buildWhatsAppBillUrl(bill: Bill, settings: CafeSettings): string {
  const activeItems = bill.items.filter((i) => !i.voided);
  const itemLines = activeItems
    .map((item) => {
      const mods =
        item.modifiers.length > 0
          ? ` _(${item.modifiers.map((m) => m.optionLabel).join(', ')})_`
          : '';
      return `• ${item.quantity}x ${item.name}${mods} — ₹${roundMoney(
        item.unit_price * item.quantity
      )}`;
    })
    .join('\n');

  const msg = [
    `*${settings.cafeName}*`,
    `Receipt #${bill.bill_id} · Table ${bill.table_id}`,
    `Guest: ${bill.customer_name}`,
    `----------------`,
    itemLines,
    `----------------`,
    `Subtotal: ${formatINR(bill.subtotal)}`,
    bill.discount_amount > 0 ? `Discount: -${formatINR(bill.discount_amount)}` : '',
    `CGST (2.5%): ${formatINR(bill.cgst_amount)}`,
    `SGST (2.5%): ${formatINR(bill.sgst_amount)}`,
    `*Total Paid: ${formatINR(bill.total)}*${
      bill.payment_method ? ` (${bill.payment_method})` : ''
    }`,
    ``,
    `Thank you for visiting ${settings.cafeName}!`,
  ]
    .filter(Boolean)
    .join('\n');

  const cleanDigits = bill.customer_phone.replace(/\D/g, '');
  const phoneWithCountry =
    cleanDigits.length === 10
      ? `91${cleanDigits}`
      : cleanDigits.length > 10
      ? cleanDigits
      : '';

  return `https://wa.me/${phoneWithCountry}?text=${encodeURIComponent(msg)}`;
}

export function formatAgingTimer(createdAt: number, now: number): {
  label: string;
  minutes: number;
  severity: 'fresh' | 'warning' | 'overdue';
} {
  const diffSec = Math.max(0, Math.floor((now - createdAt) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  const label = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const severity: 'fresh' | 'warning' | 'overdue' =
    mins >= 15 ? 'overdue' : mins >= 10 ? 'warning' : 'fresh';
  return { label, minutes: mins, severity };
}
