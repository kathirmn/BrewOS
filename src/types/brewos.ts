export type PortalType = 'customer' | 'order' | 'admin';

export type DietaryTag = 'VEG' | 'NON_VEG' | 'EGG';
export type Station = 'BARISTA' | 'KITCHEN';
export type MenuGroup = 'LATEST' | 'ARCHIVE';

export type BillSource = 'QR' | 'ORDER_PORTAL' | 'ADMIN_POS';
export type BillStatus = 'OPEN' | 'PAID';
export type OrderType = 'DINE_IN' | 'TAKEAWAY';
export type ParcelChargeMode = 'NONE' | 'FLAT' | 'PER_ITEM';
export type CanonicalPaymentMethod = 'UPI' | 'Cash' | 'Card' | 'Split';
export type PaymentMethod = CanonicalPaymentMethod | 'CASH' | 'CARD' | 'SPLIT';
export type DiscountType = 'NONE' | 'PERCENT' | 'FLAT';
export type CustomerPaymentMode = 'PAY_AT_COUNTER' | 'PREPAID_UPI_DEMO';

export interface PaymentSplits {
  cash: number;
  upi: number;
  card: number;
}

export type KOTStatus = 'PENDING' | 'PREPARING' | 'FINISHED';
export type ServiceRequestType = 'WATER' | 'WAITER' | 'BILL';
export type AdminRole = 'CASHIER' | 'OWNER';

export interface ModifierOption {
  id: string;
  label: string;
  priceDelta: number;
  dietaryOverride?: DietaryTag;
}

export interface ModifierGroup {
  id: string;
  name: string;
  required: boolean;
  multiSelect: boolean;
  options: ModifierOption[];
}

export interface MenuItem {
  id: string;
  name: string;
  category: string;
  menuGroup: MenuGroup;
  price: number;
  dietary: DietaryTag;
  station: Station;
  description: string;
  imageUrl: string;
  inStock: boolean;
  modifierGroups: ModifierGroup[];
  upsellIds?: string[];
  isUpsell?: boolean;
  popular?: boolean;
}

export interface CategorySchedule {
  enabled: boolean;
  startTime: string; // 24h "HH:MM", e.g. "08:00"
  endTime: string; // 24h "HH:MM", e.g. "11:30" (supports overnight e.g. "22:00"-"02:00")
  days?: number[]; // 0 (Sun) .. 6 (Sat), defaults to all days when omitted/empty
}

export interface CategoryHappyHour {
  enabled: boolean;
  startTime: string; // 24h "HH:MM", e.g. "15:00"
  endTime: string; // 24h "HH:MM", e.g. "18:00"
  discountPercent: number; // e.g. 20
  label?: string; // e.g. "Happy Hour"
  days?: number[]; // 0 (Sun) .. 6 (Sat)
}

export interface CategoryConfig {
  id: string;
  name: string;
  bannerUrl?: string;
  sortOrder: number;
  schedule?: CategorySchedule;
  happyHour?: CategoryHappyHour;
}

export interface TableInfo {
  id: string; // e.g., "T1"
  label: string; // e.g., "Table 1"
  seats: number;
  active: boolean;
}

export interface CafeSettings {
  cafeName: string;
  tagline: string;
  address: string;
  phone: string;
  gstin: string;
  upiId?: string;
  upiPayeeName?: string;
  ownerWhatsappNumber?: string;
  parcelChargeMode?: ParcelChargeMode;
  parcelChargeAmount?: number;
  googleReviewUrl?: string;
  vipWhatsappTemplate?: string;
  missingRegularWhatsappTemplate?: string;
  dailyPinEnabled: boolean;
  dailyPin: string;
  ownerPin: string;
  paymentMode: CustomerPaymentMode;
  receiptWidth: '58mm' | '80mm';
}

export interface CafeDoc {
  cafe_id: string;
  settings: CafeSettings;
  tables: TableInfo[];
  menuItems: MenuItem[];
  categories?: CategoryConfig[];
  takeawayTokenDate?: string;
  lastTakeawayToken?: number;
  updated_at: number;
}

export interface SelectedModifier {
  groupName: string;
  optionLabel: string;
  priceDelta: number;
}

export interface BillItem {
  uid: string;
  menu_item_id: string;
  name: string;
  category: string;
  dietary: DietaryTag;
  station: Station;
  base_price: number;
  unit_price: number;
  original_unit_price?: number;
  promo_label?: string;
  quantity: number;
  modifiers: SelectedModifier[];
  note: string;
  kot_id: string;
  added_at: number;
  voided?: boolean;
  void_reason?: string;
}

export interface Bill {
  bill_id: string;
  cafe_id: string;
  table_id: string;
  order_type?: OrderType;
  token_number?: string | null;
  parcel_charge?: number;
  parcel_charge_waived?: boolean;
  customer_name: string;
  customer_phone: string;
  session_token: string;
  source: BillSource;
  status: BillStatus;
  items: BillItem[];
  subtotal: number;
  discount_type: DiscountType;
  discount_value: number;
  discount_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  total: number;
  payment_method: PaymentMethod | null;
  payment_splits?: PaymentSplits | null;
  created_at: number;
  paid_at: number | null;
  paid_month?: string; // "YYYY-MM" local calendar month stamped on settlement
}

export interface KOTItem {
  uid: string;
  menu_item_id: string;
  name: string;
  quantity: number;
  modifiers: SelectedModifier[];
  note: string;
  dietary: DietaryTag;
}

export interface KOT {
  kot_id: string;
  bill_id: string;
  table_id: string;
  order_type?: OrderType;
  token_number?: string | null;
  customer_name: string;
  is_addon: boolean;
  source: BillSource;
  station: Station;
  items: KOTItem[];
  status: KOTStatus;
  bill_paid_early: boolean;
  created_at: number;
  finished_at: number | null;
}

export interface ServiceRequest {
  req_id: string;
  table_id: string;
  bill_id: string | null;
  customer_name: string;
  type: ServiceRequestType;
  resolved: boolean;
  created_at: number;
}

export interface AuditLog {
  log_id: string;
  action: 'VOID_ITEM';
  bill_id: string;
  table_id: string;
  item_name: string;
  item_amount: number;
  reason: string;
  actor_role: AdminRole;
  created_at: number;
}

export interface DailySummaryItemStat {
  name: string;
  category: string;
  qty: number;
  revenue: number;
  billCount: number;
}

export interface DailySummaryKotStats {
  baristaCount: number;
  baristaTotalMs: number;
  baristaBreaches: number;
  kitchenCount: number;
  kitchenTotalMs: number;
  kitchenBreaches: number;
}

export interface DailySummaryDoc {
  date: string; // "YYYY-MM-DD" local calendar date
  dayOfWeek: number; // 0 (Sun) .. 6 (Sat)
  paidBillsCount: number;
  dineInCount: number;
  takeawayCount: number;
  grossRevenue: number;
  taxableSubtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  parcelTotal: number;
  discountTotal: number;
  cashTotal: number;
  upiTotal: number;
  cardTotal: number;
  voidCount: number;
  voidValue: number;
  newCustomerVisits: number;
  repeatCustomerVisits: number;
  hourlyOrders: Record<string, number>; // "h00".."h23"
  categoryRevenue: Record<string, number>;
  categoryQty: Record<string, number>;
  itemCounts: Record<string, DailySummaryItemStat>;
  pairCounts: Record<string, number>; // "{itemIdA}__{itemIdB}" -> count
  kotStats: DailySummaryKotStats;
  updated_at?: number;
}

export interface CustomerProfileDoc {
  phone: string; // normalized 10-digit Indian phone
  name: string;
  visits: number;
  totalSpend: number;
  firstVisitAt: number;
  lastVisitAt: number;
}

export interface CartItem {
  cartKey: string;
  menuItem: MenuItem;
  quantity: number;
  modifiers: SelectedModifier[];
  unitPrice: number;
  originalUnitPrice?: number;
  promoLabel?: string;
  effectiveDietary: DietaryTag;
  note: string;
}

export interface DbTelemetry {
  mode: 'LOCAL_PREVIEW' | 'FIRESTORE_LIVE';
  sessionReads: number;
  sessionWrites: number;
  activeListeners: number;
  lastEventAt: number;
}
