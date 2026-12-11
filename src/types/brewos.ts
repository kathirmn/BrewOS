export type PortalType = 'customer' | 'order' | 'admin';

export type DietaryTag = 'VEG' | 'NON_VEG' | 'EGG';
export type Station = 'BARISTA' | 'KITCHEN';
export type MenuGroup = 'LATEST' | 'ARCHIVE';

export type AggregatorChannel = 'ZOMATO' | 'SWIGGY';
export type OrderChannel =
  | 'DINE_IN'
  | 'TAKEAWAY'
  | 'ONLINE_TAKEAWAY'
  | 'ZOMATO'
  | 'SWIGGY';
export type BillSource =
  | 'QR'
  | 'ORDER_PORTAL'
  | 'ADMIN_POS'
  | 'ONLINE_TAKEAWAY'
  | 'ZOMATO'
  | 'SWIGGY';
export type BillStatus = 'OPEN' | 'PAID' | 'PENDING_APPROVAL' | 'CANCELLED';
export type OrderType = 'DINE_IN' | 'TAKEAWAY';
export type OnlineTakeawayApprovalMode = 'ADMIN_APPROVAL' | 'AUTO_KITCHEN';
export type PickupTimeOption = 'ASAP (~15m)' | 'In 30 mins' | 'In 45 mins';
export type ParcelChargeMode = 'NONE' | 'FLAT' | 'PER_ITEM';
export type CanonicalPaymentMethod = 'UPI' | 'Cash' | 'Card' | 'Split';
export type AggregatorPaymentMethod = 'ZOMATO' | 'SWIGGY';
export type PaymentMethod =
  | CanonicalPaymentMethod
  | AggregatorPaymentMethod
  | 'CASH'
  | 'CARD'
  | 'SPLIT';
export type DiscountType = 'NONE' | 'PERCENT' | 'FLAT';
export type CustomerPaymentMode = 'PAY_AT_COUNTER' | 'PREPAID_UPI_DEMO';

export interface AggregatorConfig {
  enabled: boolean;
  zomatoEnabled: boolean;
  swiggyEnabled: boolean;
  defaultMarkupPercent: number;
  zomatoCommissionPercent: number;
  swiggyCommissionPercent: number;
  applyParcelCharge: boolean;
}

export interface PaymentSplits {
  cash: number;
  upi: number;
  card: number;
}

export type KOTStatus = 'PENDING' | 'PREPARING' | 'FINISHED';
export type ServiceRequestType = 'WATER' | 'WAITER' | 'BILL';
export type AdminRole = 'CASHIER' | 'OWNER';
export type StaffRole = 'OWNER' | 'CASHIER' | 'ORDER';
export type TaxMode = 'EXCLUSIVE' | 'INCLUSIVE' | 'NONE';
export type ExpenseCategory =
  | 'Milk & Dairy'
  | 'Groceries & Ice'
  | 'Packaging'
  | 'Staff Advance'
  | 'Utilities'
  | 'Other';
export type ExpensePaymentMode = 'Cash' | 'UPI';

export interface StaffAuthConfig {
  ownerPinHash?: string;
  cashierPinHash?: string;
  orderPinHash?: string;
  authVersion: number;
  updatedAt?: number;
}

export interface CafePrivateDoc {
  staffAuth?: StaffAuthConfig;
  ownerWhatsappNumber?: string;
  updated_at?: number;
}

export interface ExpenseDoc {
  id: string;
  date: string; // "YYYY-MM-DD" local
  amount: number;
  category: ExpenseCategory;
  payment_mode: ExpensePaymentMode;
  note: string;
  recorded_by: 'Cashier' | 'Owner';
  created_at: number;
}

export interface SyncHealthState {
  online: boolean;
  fromCache: boolean;
  hasPendingWrites: boolean;
}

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
  isFeatured?: boolean;
  taxExempt?: boolean;
  aggregatorPrice?: number;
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
  zone?: string; // Optional seating zone, e.g., "Indoor", "Patio", "Balcony"
}

export interface CafeSettings {
  cafeName: string;
  tagline: string;
  logoUrl?: string;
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
  cashierPin?: string;
  staffAuth?: StaffAuthConfig;
  onlineTakeawayEnabled?: boolean;
  onlineTakeawayApprovalMode?: OnlineTakeawayApprovalMode;
  storePhone?: string;
  googleMapsUrl?: string;
  defaultBaristaPrepMins?: number;
  defaultKitchenPrepMins?: number;
  taxMode?: TaxMode;
  gstRatePercent?: number;
  brandAccentColor?: string;
  aggregatorConfig?: AggregatorConfig;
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
  taxExempt?: boolean;
  voided?: boolean;
  void_reason?: string;
}

export interface Bill {
  bill_id: string;
  display_number?: string; // Humanized sequential bill number e.g. "#1001"
  invoice_number?: string; // Gap-free FY GST invoice number e.g. "INV/26-27/0001" (allocated ONLY on PAID)
  cafe_id: string;
  table_id: string;
  order_type?: OrderType;
  channel?: OrderChannel;
  aggregatorOrderId?: string;
  riderOtp?: string;
  gstPaidByAggregator?: boolean;
  estimatedCommissionInr?: number;
  estimatedNetPayoutInr?: number;
  kds_kot_statuses?: Record<string, KOTStatus>;
  token_number?: string | null;
  pickup_time_label?: string;
  parcel_charge?: number;
  parcel_charge_waived?: boolean;
  customer_name: string;
  customer_phone: string;
  guest_uid?: string;
  session_token: string;
  source: BillSource;
  status: BillStatus;
  items: BillItem[];
  subtotal: number;
  discount_type: DiscountType;
  discount_value: number;
  discount_amount: number;
  tax_mode?: TaxMode;
  gst_rate_percent?: number;
  taxable_value?: number;
  cgst_amount: number;
  sgst_amount: number;
  total: number;
  payment_method: PaymentMethod | null;
  payment_splits?: PaymentSplits | null;
  created_at: number;
  paid_at: number | null;
  paid_month?: string; // "YYYY-MM" local calendar month stamped on settlement
  cancel_reason?: string;
  cancelled_at?: number | null;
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
  display_number?: string; // Humanized sequential bill number e.g. "#1001"
  table_id: string;
  order_type?: OrderType;
  channel?: OrderChannel;
  aggregatorOrderId?: string;
  riderOtp?: string;
  token_number?: string | null;
  pickup_time_label?: string;
  customer_name: string;
  customer_phone?: string;
  guest_uid?: string;
  is_addon: boolean;
  source: BillSource;
  station: Station;
  items: KOTItem[];
  status: KOTStatus;
  bill_paid_early: boolean;
  inventory_deducted?: boolean;
  skip_packaging_deduction?: boolean;
  created_at: number;
  finished_at: number | null;
}

export interface ServiceRequest {
  req_id: string;
  table_id: string;
  bill_id: string | null;
  guest_uid?: string;
  customer_name: string;
  type: ServiceRequestType;
  resolved: boolean;
  created_at: number;
}

export interface AuditLog {
  log_id: string;
  action: 'VOID_ITEM' | 'CANCEL_TAKEAWAY';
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
  onlineTakeawayCount?: number;
  grossRevenue: number;
  taxableSubtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  parcelTotal: number;
  discountTotal: number;
  cashTotal: number;
  upiTotal: number;
  cardTotal: number;
  zomatoRevenue?: number;
  zomatoOrders?: number;
  zomatoEstPayout?: number;
  swiggyRevenue?: number;
  swiggyOrders?: number;
  swiggyEstPayout?: number;
  aggregatorCommissionEst?: number;
  voidCount: number;
  voidValue: number;
  cashExpensesTotal?: number;
  otherExpensesTotal?: number;
  expensesCount?: number;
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

// ============================================================================
// Sprint A: Lightweight Cafe Inventory, Recipes, Auto-86 & COGS
// ============================================================================

export type InventoryCategory =
  | 'Dairy'
  | 'Coffee & Tea'
  | 'Produce & Pantry'
  | 'Meat & Protein'
  | 'Bakery & Packaged'
  | 'Packaging'
  | 'Other';

export type InventoryBaseUnit = 'g' | 'ml' | 'pcs';
export type InventoryDisplayUnit = 'kg' | 'g' | 'L' | 'ml' | 'pcs';

export interface InventoryItem {
  id: string;
  name: string;
  category: InventoryCategory;
  baseUnit: InventoryBaseUnit;
  displayUnit: InventoryDisplayUnit;
  currentStock: number; // Always stored in baseUnit (g, ml, or pcs)
  minParLevel: number; // Stored in baseUnit
  costPerDisplayUnit: number; // ₹ per displayUnit (e.g. ₹/kg, ₹/L, ₹/pcs)
  supplierName?: string;
  supplierPhone?: string;
  auto86Enabled: boolean;
  auto86MenuItemIds: string[];
  updatedAt: number;
}

export interface RecipeIngredientLine {
  inventoryItemId: string;
  qty: number;
  unit: InventoryDisplayUnit;
}

export interface DishRecipe {
  directStockItemId?: string;
  directStockQty?: number; // Defaults to 1 in baseUnit (or 1 displayUnit if pcs)
  ingredients: RecipeIngredientLine[];
  variantOverrides?: Record<string, RecipeIngredientLine[]>;
}

export interface TakeawayPackagingLine {
  inventoryItemId: string;
  qty: number;
  unit: 'pcs';
}

export interface CafeInventoryDoc {
  items: Record<string, InventoryItem>;
  recipes: Record<string, DishRecipe>;
  takeawayPackagingRecipe?: TakeawayPackagingLine[];
  updatedAt: number;
}

export type StockLogType =
  | 'STOCK_IN'
  | 'WASTAGE'
  | 'AUDIT_ADJUST'
  | 'VOID_RETURN';

export type StockLogPaymentMode = 'Cash' | 'UPI' | 'Credit';

export interface StockLogDoc {
  id: string;
  date: string; // "YYYY-MM-DD" local calendar date
  inventoryItemId: string;
  itemName: string;
  type: StockLogType;
  deltaBaseUnits: number; // Positive for STOCK_IN / VOID_RETURN / positive audit; negative for WASTAGE / negative audit
  unitLabel: string; // Human-readable delta e.g. "+5 L", "-250 g"
  totalCostInr?: number;
  paymentMode?: StockLogPaymentMode;
  linkedExpenseId?: string;
  note: string;
  recordedBy: 'Cashier' | 'Owner';
  createdAt: number;
}

export interface Auto86AlertEvent {
  id: string;
  triggeredAt: number;
  ingredientNames: string[];
  disabledMenuItemIds: string[];
  disabledMenuItemNames: string[];
  sourceLabel: string;
}

