export type PortalType = 'customer' | 'order' | 'admin';

export type DietaryTag = 'VEG' | 'NON_VEG' | 'EGG';
export type Station = 'BARISTA' | 'KITCHEN';
export type MenuGroup = 'LATEST' | 'ARCHIVE';

export type BillSource = 'QR' | 'ORDER_PORTAL' | 'ADMIN_POS';
export type BillStatus = 'OPEN' | 'PAID';
export type PaymentMethod = 'UPI' | 'CASH' | 'CARD';
export type DiscountType = 'NONE' | 'PERCENT' | 'FLAT';
export type CustomerPaymentMode = 'PAY_AT_COUNTER' | 'PREPAID_UPI_DEMO';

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
  popular?: boolean;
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
  created_at: number;
  paid_at: number | null;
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

export interface CartItem {
  cartKey: string;
  menuItem: MenuItem;
  quantity: number;
  modifiers: SelectedModifier[];
  unitPrice: number;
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
