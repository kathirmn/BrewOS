import {
  AuditLog,
  Bill,
  BillItem,
  BillSource,
  CafeDoc,
  CafeInventoryDoc,
  CafePrivateDoc,
  CustomerProfileDoc,
  DailySummaryDoc,
  DietaryTag,
  DiscountType,
  ExpenseDoc,
  KOT,
  MenuGroup,
  MenuItem,
  ModifierGroup,
  OrderType,
  PaymentMethod,
  PaymentSplits,
  ServiceRequest,
  Station,
  StockLogDoc,
  TableInfo,
} from '../types/brewos';
import { computeBillTotals, getLocalDateKey, roundMoney } from '../utils/billing';
import {
  applyBillToDailySummary,
  applyExpenseToDailySummary,
  applyVoidToDailySummary,
  createEmptyDailySummary,
  DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
  DEFAULT_VIP_WHATSAPP_TEMPLATE,
  getLocalDateKeyOffset,
  getLocalMonthKey,
  normalize10DigitPhone,
} from '../utils/analytics';
import { formatInvoiceNumber, getIndianFinancialYearKey } from '../utils/taxMath';
import { DEFAULT_BRAND_ACCENT } from '../utils/brandTheme';
import { buildCategoriesFromMenuItems } from '../utils/menuSchedule';

export const MENU_IMAGES = {
  BIRIYANI_TANDOORI: '/src/assets/images/dish_biriyani_tandoori_1796142891926.jpg',
  WOK_NOODLES: '/src/assets/images/dish_wok_noodles_1796142890616.jpg',
  SHAWARMA_BURGERS: '/src/assets/images/dish_shawarma_burgers_1796142891818.jpg',
  STARTERS_CHICKEN: '/src/assets/images/dish_starters_chicken_1796142892857.jpg',
  FRAPPES_MOCKTAILS: '/src/assets/images/dish_frappes_mocktails_1796142894609.jpg',
  JUICES_SHAKES: '/src/assets/images/dish_juices_shakes_1796142893092.jpg',
} as const;

export const CATEGORY_IMAGE_MAP: Record<string, string> = {
  'Soup': MENU_IMAGES.WOK_NOODLES,
  'Fried Rice / Noodles (Veg)': MENU_IMAGES.WOK_NOODLES,
  'Fried Rice / Noodles (Non-Veg)': MENU_IMAGES.WOK_NOODLES,
  'Biriyani': MENU_IMAGES.BIRIYANI_TANDOORI,
  'Maggi': MENU_IMAGES.WOK_NOODLES,
  'Wrap / Roll': MENU_IMAGES.SHAWARMA_BURGERS,
  'Shawarma': MENU_IMAGES.SHAWARMA_BURGERS,
  'Starters': MENU_IMAGES.STARTERS_CHICKEN,
  'Sandwiches': MENU_IMAGES.SHAWARMA_BURGERS,
  'Burgers': MENU_IMAGES.SHAWARMA_BURGERS,
  'Pasta': MENU_IMAGES.SHAWARMA_BURGERS,
  'Mushroom / Paneer': MENU_IMAGES.STARTERS_CHICKEN,
  'Gobi / Potato': MENU_IMAGES.STARTERS_CHICKEN,
  'Beef': MENU_IMAGES.STARTERS_CHICKEN,
  'Chicken': MENU_IMAGES.STARTERS_CHICKEN,
  'Indian Gravy': MENU_IMAGES.BIRIYANI_TANDOORI,
  'Egg': MENU_IMAGES.BIRIYANI_TANDOORI,
  'Salads': MENU_IMAGES.SHAWARMA_BURGERS,
  'Tandoori': MENU_IMAGES.BIRIYANI_TANDOORI,
  'Rotti': MENU_IMAGES.BIRIYANI_TANDOORI,
  'Fish & Seafood': MENU_IMAGES.BIRIYANI_TANDOORI,
  'Momos & Snacks': MENU_IMAGES.STARTERS_CHICKEN,
  'Mocktails & Coffee Frappes': MENU_IMAGES.FRAPPES_MOCKTAILS,
  'Fresh Juice': MENU_IMAGES.JUICES_SHAKES,
  'Shakes': MENU_IMAGES.JUICES_SHAKES,
};

const MOD_RICE_OR_NOODLES: ModifierGroup = {
  id: 'style_rn',
  name: 'Choose Style',
  required: true,
  multiSelect: false,
  options: [
    { id: 'fried_rice', label: 'Fried Rice', priceDelta: 0 },
    { id: 'noodles', label: 'Noodles', priceDelta: 0 },
  ],
};

const MOD_SPICE_LEVEL: ModifierGroup = {
  id: 'spice',
  name: 'Spice Level',
  required: false,
  multiSelect: false,
  options: [
    { id: 'mild', label: 'Mild', priceDelta: 0 },
    { id: 'medium', label: 'Medium', priceDelta: 0 },
    { id: 'spicy', label: 'Extra Spicy', priceDelta: 0 },
  ],
};

const MOD_WRAP_OR_ROLL = (delta: number): ModifierGroup => ({
  id: 'wrap_roll',
  name: 'Choose Format',
  required: true,
  multiSelect: false,
  options: [
    { id: 'wrap', label: 'Wrap', priceDelta: 0 },
    { id: 'roll', label: 'Roll', priceDelta: delta },
  ],
});

const MOD_SOUP_VEG_NONVEG = (delta: number): ModifierGroup => ({
  id: 'soup_choice',
  name: 'Choose Preference',
  required: true,
  multiSelect: false,
  options: [
    { id: 'veg', label: 'Veg', priceDelta: 0, dietaryOverride: 'VEG' },
    { id: 'non_veg', label: 'Chicken (Non-Veg)', priceDelta: delta, dietaryOverride: 'NON_VEG' },
  ],
});

const MOD_MUSHROOM_OR_PANEER = (delta: number): ModifierGroup => ({
  id: 'mush_paneer',
  name: 'Choose Base',
  required: true,
  multiSelect: false,
  options: [
    { id: 'mushroom', label: 'Mushroom', priceDelta: 0 },
    { id: 'paneer', label: 'Paneer', priceDelta: delta },
  ],
});

const MOD_GOBI_OR_POTATO: ModifierGroup = {
  id: 'gobi_potato',
  name: 'Choose Base',
  required: true,
  multiSelect: false,
  options: [
    { id: 'gobi', label: 'Gobi', priceDelta: 0 },
    { id: 'potato', label: 'Potato', priceDelta: 0 },
  ],
};

const MOD_SHAKE_ICECREAM: ModifierGroup = {
  id: 'shake_style',
  name: 'Serve Style',
  required: true,
  multiSelect: false,
  options: [
    { id: 'regular', label: 'Regular', priceDelta: 0 },
    { id: 'ice_cream', label: 'With Ice Cream', priceDelta: 20 },
  ],
};

const MOD_COFFEE_CUSTOM: ModifierGroup[] = [
  {
    id: 'milk',
    name: 'Milk Choice',
    required: false,
    multiSelect: false,
    options: [
      { id: 'regular_milk', label: 'Regular Milk', priceDelta: 0 },
      { id: 'oat_milk', label: 'Oat Milk', priceDelta: 30 },
      { id: 'almond_milk', label: 'Almond Milk', priceDelta: 30 },
    ],
  },
  {
    id: 'coffee_addons',
    name: 'Add-Ons & Sugar/Ice',
    required: false,
    multiSelect: true,
    options: [
      { id: 'extra_shot', label: 'Extra Espresso Shot', priceDelta: 30 },
      { id: 'less_sugar', label: 'Less Sugar', priceDelta: 0 },
      { id: 'less_ice', label: 'Less Ice', priceDelta: 0 },
    ],
  },
];

const MOD_COLD_DRINK: ModifierGroup = {
  id: 'ice_sugar',
  name: 'Ice & Sugar',
  required: false,
  multiSelect: true,
  options: [
    { id: 'no_sugar', label: 'No Added Sugar', priceDelta: 0 },
    { id: 'less_ice', label: 'Less Ice', priceDelta: 0 },
    { id: 'no_ice', label: 'No Ice', priceDelta: 0 },
  ],
};

const MOD_SHAWARMA_EXTRAS: ModifierGroup = {
  id: 'shawarma_extras',
  name: 'Extras',
  required: false,
  multiSelect: true,
  options: [
    { id: 'extra_mayo', label: 'Extra Garlic Mayo', priceDelta: 15 },
    { id: 'cheese', label: 'Add Cheese', priceDelta: 20 },
    { id: 'spicy_chutney', label: 'Extra Spicy', priceDelta: 0 },
  ],
};

function makeItem(
  id: string,
  name: string,
  category: string,
  price: number,
  dietary: DietaryTag,
  opts?: {
    menuGroup?: MenuGroup;
    station?: Station;
    description?: string;
    modifierGroups?: ModifierGroup[];
    popular?: boolean;
    upsellIds?: string[];
  }
): MenuItem {
  return {
    id,
    name,
    category,
    menuGroup: opts?.menuGroup ?? 'LATEST',
    price,
    dietary,
    station: opts?.station ?? 'KITCHEN',
    description: opts?.description ?? `Freshly prepared ${name} made to order.`,
    imageUrl: CATEGORY_IMAGE_MAP[category] ?? MENU_IMAGES.BIRIYANI_TANDOORI,
    inStock: true,
    modifierGroups: opts?.modifierGroups ?? [MOD_SPICE_LEVEL],
    popular: opts?.popular ?? false,
    upsellIds: opts?.upsellIds ?? [],
  };
}

export function buildCompleteSeedMenu(): MenuItem[] {
  const items: MenuItem[] = [];

  // 1. Soup (Veg / Non-Veg)
  items.push(
    makeItem('soup_sweet_corn', 'Sweet Corn Soup', 'Soup', 70, 'VEG', {
      description: 'Velvety sweet corn broth — choose Veg (₹70) or Chicken (₹80).',
      modifierGroups: [MOD_SOUP_VEG_NONVEG(10)],
    }),
    makeItem('soup_clear', 'Clear Soup', 'Soup', 70, 'VEG', {
      description: 'Light aromatic broth with fresh veggies — Veg (₹70) or Chicken (₹80).',
      modifierGroups: [MOD_SOUP_VEG_NONVEG(10)],
    }),
    makeItem('soup_hot_sour', "Hot 'N' Sour Soup", 'Soup', 70, 'VEG', {
      description: 'Tangy, peppery Indo-Chinese classic — Veg (₹70) or Chicken (₹80).',
      modifierGroups: [MOD_SOUP_VEG_NONVEG(10)],
    }),
    makeItem('soup_manchow', 'Manchow Soup', 'Soup', 80, 'VEG', {
      description: 'Rich garlic-soy broth topped with crispy fried noodles — Veg (₹80) / Chicken (₹90).',
      modifierGroups: [MOD_SOUP_VEG_NONVEG(10)],
      popular: true,
    }),
    makeItem('soup_mushroom', 'Mushroom Soup', 'Soup', 70, 'VEG', {
      description: 'Warm, earthy sliced mushroom broth finished with crushed pepper.',
      modifierGroups: [],
    }),
    makeItem('soup_veg_chicken', 'Veg / Chicken Soup', 'Soup', 70, 'VEG', {
      description: 'House signature comfort soup — Veg (₹70) or Chicken (₹80).',
      modifierGroups: [MOD_SOUP_VEG_NONVEG(10)],
    }),
    makeItem('soup_tomato', 'Tomato Soup', 'Soup', 70, 'VEG', {
      description: 'Slow-simmered tangy tomato soup garnished with herb croutons.',
      modifierGroups: [],
    })
  );

  // 2. Fried Rice / Noodles (Veg)
  const vegWokDual: [string, string, number, boolean?][] = [
    ['veg_rn', 'Veg Rice / Noodles', 100, true],
    ['paneer_rn', 'Paneer Rice / Noodles', 120, false],
    ['gobi_rn', 'Gobi Rice / Noodles', 100, false],
    ['potato_rn', 'Potato Rice / Noodles', 100, false],
    ['mushroom_rn', 'Mushroom Rice / Noodles', 120, false],
    ['singapore_veg_rn', 'Singapore Rice / Noodles (Veg)', 120, false],
    ['hongkong_veg_rn', 'Hong Kong Rice / Noodles (Veg)', 120, false],
    ['schezwan_veg_rn', 'Schezwan Rice / Noodles (Veg)', 110, true],
    ['schezwan_paneer_rn', 'Schezwan Paneer Rice / Noodles', 130, false],
    ['schezwan_mushroom_rn', 'Schezwan Mushroom Rice / Noodles', 130, false],
    ['schezwan_gobi_rn', 'Schezwan Gobi Rice / Noodles', 110, false],
    ['mixed_veg_rn', 'Mixed Veg Rice / Noodles', 140, false],
    ['special_veg_rn', 'Special Veg Rice / Noodles', 140, false],
    ['special_mushroom_rn', 'Special Mushroom Rice / Noodles', 150, false],
    ['special_paneer_rn', 'Special Paneer Rice / Noodles', 150, false],
    ['special_gobi_rn', 'Special Gobi Rice / Noodles', 140, false],
  ];
  for (const [id, name, price, popular] of vegWokDual) {
    items.push(
      makeItem(id, name, 'Fried Rice / Noodles (Veg)', price, 'VEG', {
        description: `Wok-tossed ${name} served steaming hot with spring onions.`,
        modifierGroups: [MOD_RICE_OR_NOODLES, MOD_SPICE_LEVEL],
        popular,
        upsellIds: ['mush_pan_chilly', 'mocktail_mint_mojito'],
      })
    );
  }
  const vegPlainRice: [string, string, number][] = [
    ['ghee_rice', 'Ghee Rice', 100],
    ['dal_rice', 'Dal Rice', 90],
    ['dal_tadka_rice', 'Dal Tadka Rice', 100],
    ['steam_rice', 'Steam Rice', 70],
    ['jeera_rice', 'Jeera Rice', 90],
    ['curd_rice', 'Curd Rice', 70],
  ];
  for (const [id, name, price] of vegPlainRice) {
    items.push(
      makeItem(id, name, 'Fried Rice / Noodles (Veg)', price, 'VEG', {
        description: `Classic homestyle ${name}.`,
        modifierGroups: [],
      })
    );
  }

  // 3. Fried Rice / Noodles (Non-Veg)
  const nonVegWok: [string, string, number, DietaryTag, boolean?][] = [
    ['chicken_rn', 'Chicken Rice / Noodles', 120, 'NON_VEG', true],
    ['beef_rn', 'Beef Rice / Noodles', 130, 'NON_VEG', false],
    ['egg_rn', 'Egg Rice / Noodles', 110, 'EGG', false],
    ['egg_schezwan_rn', 'Egg Schezwan Rice / Noodles', 120, 'EGG', false],
    ['fish_rn', 'Fish Rice / Noodles', 140, 'NON_VEG', false],
    ['prawn_rn', 'Prawn Rice / Noodles', 150, 'NON_VEG', false],
    ['special_nv_rn', 'Special Non-Veg Rice / Noodles', 150, 'NON_VEG', false],
    ['schezwan_nv_rn', 'Schezwan Non-Veg Rice / Noodles', 130, 'NON_VEG', false],
    ['singapore_nv_rn', 'Singapore Non-Veg Rice / Noodles', 150, 'NON_VEG', false],
    ['hongkong_nv_rn', 'Hong Kong Non-Veg Rice / Noodles', 150, 'NON_VEG', false],
    ['mixed_nv_rn', 'Mixed Non-Veg Rice / Noodles', 160, 'NON_VEG', false],
    ['fried_chicken_rn', 'Fried Chicken Rice / Noodles', 140, 'NON_VEG', true],
  ];
  for (const [id, name, price, dietary, popular] of nonVegWok) {
    items.push(
      makeItem(id, name, 'Fried Rice / Noodles (Non-Veg)', price, dietary, {
        description: `High-flame wok-tossed ${name} with aromatic sauces.`,
        modifierGroups: [MOD_RICE_OR_NOODLES, MOD_SPICE_LEVEL],
        popular,
        upsellIds: ['chk_chilly', 'mocktail_mint_mojito'],
      })
    );
  }

  // 4. Biriyani
  items.push(
    makeItem('biriyani_malabar_chk', 'Malabar Chicken Biriyani', 'Biriyani', 140, 'NON_VEG', {
      description: 'Fragrant jeerakasala rice layered with spiced Malabar chicken, fried shallots, and raita.',
      popular: true,
      upsellIds: ['chk_65', 'juice_mint_lemon'],
    }),
    makeItem('biriyani_beef', 'Beef Biriyani', 'Biriyani', 150, 'NON_VEG', {
      description: 'Slow-braised spiced beef dum biriyani served with salad and pickle.',
      popular: true,
      upsellIds: ['juice_mint_lemon', 'starter_peri_fries'],
    }),
    makeItem('biriyani_egg', 'Egg Biriyani', 'Biriyani', 110, 'EGG', {
      description: 'Aromatic masala biriyani rice served with two spiced roast eggs.',
    }),
    makeItem('biriyani_paneer', 'Paneer Biriyani', 'Biriyani', 130, 'VEG', {
      description: 'Soft paneer cubes simmered in biriyani masala layered with fragrant rice.',
    }),
    makeItem('biriyani_mushroom', 'Mushroom Biriyani', 'Biriyani', 120, 'VEG', {
      description: 'Juicy mushrooms slow-cooked with whole spices and short-grain rice.',
    })
  );

  // 5. Maggi
  items.push(
    makeItem('maggi_veg', 'Veg Maggi', 'Maggi', 50, 'VEG', {
      description: 'Classic masala Maggi tossed with crunchy seasonal vegetables.',
    }),
    makeItem('maggi_egg', 'Egg Maggi', 'Maggi', 60, 'EGG', {
      description: 'Street-style scrambled egg masala Maggi.',
    }),
    makeItem('maggi_chicken', 'Chicken Maggi', 'Maggi', 70, 'NON_VEG', {
      description: 'Loaded masala Maggi with tender spiced chicken bites.',
    })
  );

  // 6. Wrap / Roll
  const wraps: [string, string, number, number, DietaryTag][] = [
    ['wrap_paneer', 'Paneer Wrap / Roll', 80, 10, 'VEG'],
    ['wrap_gobi', 'Gobi Wrap / Roll', 70, 10, 'VEG'],
    ['wrap_potato', 'Potato Wrap / Roll', 70, 10, 'VEG'],
    ['wrap_mushroom', 'Mushroom Wrap / Roll', 80, 10, 'VEG'],
    ['wrap_chicken', 'Chicken Wrap / Roll', 90, 10, 'NON_VEG'],
    ['wrap_nuggets', 'Chicken Nuggets Wrap / Roll', 90, 10, 'NON_VEG'],
    ['wrap_chilly_chk', 'Chilly Chicken Wrap / Roll', 80, 10, 'NON_VEG'],
    ['wrap_pepper_chk', 'Pepper Chicken Wrap / Roll', 80, 10, 'NON_VEG'],
    ['wrap_garlic_chk', 'Garlic Chicken Wrap / Roll', 80, 10, 'NON_VEG'],
  ];
  for (const [id, name, price, delta, dietary] of wraps) {
    items.push(
      makeItem(id, name, 'Wrap / Roll', price, dietary, {
        description: `Toasted wrap (₹${price}) or flaky roll (₹${price + delta}) with house mayo and slaw.`,
        modifierGroups: [MOD_WRAP_OR_ROLL(delta), MOD_SHAWARMA_EXTRAS],
        upsellIds: ['starter_peri_fries', 'coffee_cold'],
      })
    );
  }

  // 7. Shawarma
  items.push(
    makeItem('shawarma_roll', 'Shawarma Roll', 'Shawarma', 80, 'NON_VEG', {
      description: 'Spit-roasted chicken shaved warm into kuboos with garlic toum and pickles.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
      popular: true,
      upsellIds: ['starter_peri_fries', 'mocktail_mint_mojito'],
    }),
    makeItem('shawarma_plate', 'Shawarma Plate', 'Shawarma', 120, 'NON_VEG', {
      description: 'Generous open shawarma platter served with two kuboos and garlic dip.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
    }),
    makeItem('shawarma_spl_plate', 'Spl. Shawarma Plate', 'Shawarma', 140, 'NON_VEG', {
      description: 'All-meat special shawarma plate with extra roasted chicken and toum.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
      popular: true,
    }),
    makeItem('shawarma_spl_roll', 'Spl. Shawarma Roll', 'Shawarma', 100, 'NON_VEG', {
      description: 'Extra-stuffed full-meat shawarma roll with rich garlic sauce.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
    }),
    makeItem('shawarma_paneer', 'Paneer Shawarma', 'Shawarma', 90, 'VEG', {
      description: 'Char-grilled spiced paneer rolled with garlic mayo and crisp veggies.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
    }),
    makeItem('shawarma_mushroom', 'Mushroom Shawarma', 'Shawarma', 90, 'VEG', {
      description: 'Pepper-roasted mushroom shawarma wrap with creamy dressing.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
    })
  );

  // 8. Starters
  const starters: [string, string, number, DietaryTag, boolean?][] = [
    ['starter_fried_chk_1', 'Fried Chicken (1 pc)', 80, 'NON_VEG', true],
    ['starter_chk_strips', 'Chicken Strips', 120, 'NON_VEG', false],
    ['starter_chk_nuggets', 'Chicken Nuggets', 100, 'NON_VEG', false],
    ['starter_peri_fries', 'Peri Peri Fries', 70, 'VEG', true],
    ['starter_french_fries', 'French Fries', 60, 'VEG', false],
    ['starter_masala_fries', 'Masala Fries', 70, 'VEG', false],
    ['starter_wedges', 'Potato Wedges', 70, 'VEG', false],
    ['starter_smiley', 'Smiley', 70, 'VEG', false],
    ['starter_chk_popcorn', 'Chicken Popcorn', 100, 'NON_VEG', true],
  ];
  for (const [id, name, price, dietary, popular] of starters) {
    items.push(
      makeItem(id, name, 'Starters', price, dietary, {
        description: `Golden crispy ${name} served hot with ketchup & dip.`,
        modifierGroups: [],
        popular,
        upsellIds: ['coffee_hazelnut_frappe', 'mocktail_mint_mojito'],
      })
    );
  }

  // 9. Sandwiches
  const sandwiches: [string, string, number, DietaryTag][] = [
    ['sand_veg', 'Veg Sandwich', 80, 'VEG'],
    ['sand_paneer', 'Paneer Sandwich', 90, 'VEG'],
    ['sand_mushroom', 'Mushroom Sandwich', 90, 'VEG'],
    ['sand_corn', 'Corn Sandwich', 90, 'VEG'],
    ['sand_egg', 'Egg Sandwich', 90, 'EGG'],
    ['sand_chicken', 'Chicken Sandwich', 100, 'NON_VEG'],
    ['sand_chilly_chk', 'Chilly Chicken Sandwich', 120, 'NON_VEG'],
  ];
  for (const [id, name, price, dietary] of sandwiches) {
    items.push(
      makeItem(id, name, 'Sandwiches', price, dietary, {
        description: `Grilled cafe-style ${name} served crisp and warm.`,
        modifierGroups: [MOD_SHAWARMA_EXTRAS],
        upsellIds: ['coffee_cold', 'starter_french_fries'],
      })
    );
  }

  // 10. Burgers
  items.push(
    makeItem('burger_veg', 'Veg Burger', 'Burgers', 80, 'VEG', {
      description: 'Crispy herb-veggie patty with lettuce, tomato, and house sauce in a toasted bun.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
      upsellIds: ['starter_peri_fries', 'shake_oreo'],
    }),
    makeItem('burger_paneer', 'Paneer Burger', 'Burgers', 90, 'VEG', {
      description: 'Spiced crunchy paneer slab topped with creamy mayo and slaw.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
    }),
    makeItem('burger_fried_chk', 'Fried Chicken Burger', 'Burgers', 120, 'NON_VEG', {
      description: 'Golden buttermilk fried chicken fillet in a warm brioche-style bun.',
      modifierGroups: [MOD_SHAWARMA_EXTRAS],
      popular: true,
      upsellIds: ['starter_peri_fries', 'coffee_hazelnut_frappe'],
    })
  );

  // 11. Pasta
  const pastas: [string, string, number, DietaryTag][] = [
    ['pasta_veg', 'Veg Pasta', 110, 'VEG'],
    ['pasta_paneer', 'Paneer Pasta', 130, 'VEG'],
    ['pasta_mushroom', 'Mushroom Pasta', 130, 'VEG'],
    ['pasta_chicken', 'Chicken Pasta', 140, 'NON_VEG'],
    ['pasta_corn', 'Corn Pasta', 120, 'VEG'],
    ['pasta_pumpkin', 'Pumpkin Pasta', 130, 'VEG'],
  ];
  for (const [id, name, price, dietary] of pastas) {
    items.push(
      makeItem(id, name, 'Pasta', price, dietary, {
        description: `Al dente penne tossed in rich cafe sauce — ${name}.`,
        modifierGroups: [
          {
            id: 'pasta_sauce',
            name: 'Sauce Style',
            required: false,
            multiSelect: false,
            options: [
              { id: 'creamy', label: 'Creamy White', priceDelta: 0 },
              { id: 'arrabbiata', label: 'Spicy Red', priceDelta: 0 },
              { id: 'pink', label: 'Pink Sauce', priceDelta: 0 },
            ],
          },
        ],
      })
    );
  }

  // 12. Mushroom / Paneer
  const mushPan: [string, string, number, number][] = [
    ['mush_pan_chilly', 'Chilly Mushroom / Paneer', 100, 20],
    ['mush_pan_garlic', 'Garlic Mushroom / Paneer', 100, 20],
    ['mush_pan_ginger', 'Ginger Mushroom / Paneer', 100, 20],
    ['mush_pan_pepper', 'Pepper Mushroom / Paneer', 100, 20],
    ['mush_pan_manchurian', 'Mushroom / Paneer Manchurian', 110, 20],
    ['mush_pan_65', 'Mushroom 65 / Paneer 65', 120, 20],
  ];
  for (const [id, name, price, delta] of mushPan) {
    items.push(
      makeItem(id, name, 'Mushroom / Paneer', price, 'VEG', {
        description: `Choose Mushroom (₹${price}) or Paneer (₹${price + delta}) tossed in bold Indo-Chinese spices.`,
        modifierGroups: [MOD_MUSHROOM_OR_PANEER(delta), MOD_SPICE_LEVEL],
      })
    );
  }

  // 13. Gobi / Potato
  const gobiPot: [string, string, number][] = [
    ['gp_chilly', 'Chilly Gobi / Potato', 100],
    ['gp_garlic', 'Garlic Gobi / Potato', 100],
    ['gp_ginger', 'Ginger Gobi / Potato', 100],
    ['gp_pepper', 'Pepper Gobi / Potato', 100],
    ['gp_manchurian', 'Gobi / Potato Manchurian', 100],
    ['gp_65', 'Gobi 65 / Potato 65', 110],
  ];
  for (const [id, name, price] of gobiPot) {
    items.push(
      makeItem(id, name, 'Gobi / Potato', price, 'VEG', {
        description: `Crispy florets or potato cubes tossed to order — select Gobi or Potato.`,
        modifierGroups: [MOD_GOBI_OR_POTATO, MOD_SPICE_LEVEL],
      })
    );
  }

  // 14. Beef
  const beefs: [string, string, number][] = [
    ['beef_garlic', 'Garlic Beef', 140],
    ['beef_ginger', 'Ginger Beef', 140],
    ['beef_pepper', 'Pepper Beef', 140],
    ['beef_manchurian', 'Beef Manchurian', 140],
  ];
  for (const [id, name, price] of beefs) {
    items.push(
      makeItem(id, name, 'Beef', price, 'NON_VEG', {
        description: `Slow-cooked tender beef finished with crushed spices and curry leaves.`,
        popular: id === 'beef_pepper',
      })
    );
  }

  // 15. Chicken
  const chickens: [string, string, number, boolean?][] = [
    ['chk_chilly', 'Chilly Chicken', 180, true],
    ['chk_garlic', 'Garlic Chicken', 180],
    ['chk_ginger', 'Ginger Chicken', 180],
    ['chk_pepper', 'Pepper Chicken', 180],
    ['chk_manchurian', 'Chicken Manchurian', 180],
    ['chk_65', 'Chicken 65', 180, true],
    ['chk_lollipop', 'Chicken Lollipop', 180, true],
    ['chk_lollipop_manch', 'Lollipop Manchurian', 190],
    ['chk_dilkey', 'Dilkey Chicken', 180],
    ['chk_dragon', 'Dragon Chicken', 180, true],
  ];
  for (const [id, name, price, popular] of chickens) {
    items.push(
      makeItem(id, name, 'Chicken', price, 'NON_VEG', {
        description: `Signature wok-fired ${name} portion, ideal for sharing.`,
        popular,
      })
    );
  }

  // 16. Indian Gravy
  const gravies: [string, string, number, DietaryTag, boolean?][] = [
    ['gravy_dal_fry', 'Dal Fry', 80, 'VEG'],
    ['gravy_green_peas', 'Green Peas Masala', 120, 'VEG'],
    ['gravy_gobi_masala', 'Gobi Masala', 120, 'VEG'],
    ['gravy_pbm', 'Paneer Butter Masala', 150, 'VEG', true],
    ['gravy_mushroom_masala', 'Mushroom Masala', 140, 'VEG'],
    ['gravy_aloo_gobi', 'Aloo Gobi Masala', 120, 'VEG'],
    ['gravy_mix_veg', 'Mix Veg Masala', 120, 'VEG'],
    ['gravy_kadai_paneer', 'Kadai Paneer', 150, 'VEG'],
    ['gravy_kadai_mushroom', 'Kadai Mushroom', 140, 'VEG'],
    ['gravy_chk_masala', 'Chicken Masala', 180, 'NON_VEG'],
    ['gravy_butter_chk', 'Butter Chicken Masala', 180, 'NON_VEG', true],
    ['gravy_kadai_chk', 'Kadai Chicken', 180, 'NON_VEG'],
    ['gravy_hyd_chk', 'Hyderabadi Chicken', 180, 'NON_VEG'],
    ['gravy_chettinad_chk', 'Chettinad Chicken', 180, 'NON_VEG', true],
  ];
  for (const [id, name, price, dietary, popular] of gravies) {
    items.push(
      makeItem(id, name, 'Indian Gravy', price, dietary, {
        description: `Rich, slow-simmered ${name} — pairs perfectly with Butter Naan or Ghee Rice.`,
        popular,
        upsellIds: ['rotti_butter_naan', 'rotti_garlic_naan'],
      })
    );
  }

  // 17. Egg
  const eggs: [string, string, number, DietaryTag][] = [
    ['egg_masala', 'Egg Masala', 100, 'EGG'],
    ['egg_keema', 'Egg Keema Masala', 100, 'EGG'],
    ['egg_bread_omelette', 'Bread Omelette', 25, 'EGG'],
    ['egg_omelette', 'Egg Omelette', 30, 'EGG'],
    ['egg_half_boil', 'Half Boil', 15, 'EGG'],
    ['egg_full_boil', 'Full Boil', 15, 'EGG'],
    ['egg_boiled', 'Boiled Egg', 15, 'EGG'],
    ['egg_burji', 'Egg Burji', 40, 'EGG'],
    ['egg_chk_paneer_burji', 'Chicken Paneer Burji', 80, 'NON_VEG'],
  ];
  for (const [id, name, price, dietary] of eggs) {
    items.push(
      makeItem(id, name, 'Egg', price, dietary, {
        description: `Hot off the tawa — ${name}.`,
        modifierGroups: [],
      })
    );
  }

  // 18. Salads
  items.push(
    makeItem('salad_veg', 'Veg Salad', 'Salads', 80, 'VEG', {
      description: 'Crisp garden cucumber, tomatoes, lettuce, and lemon pepper dressing.',
      modifierGroups: [],
    }),
    makeItem('salad_chicken', 'Chicken Salad', 'Salads', 90, 'NON_VEG', {
      description: 'Grilled spiced chicken strips tossed over fresh greens.',
      modifierGroups: [],
    }),
    makeItem('salad_fruit', 'Fruit Salad', 'Salads', 60, 'VEG', {
      station: 'BARISTA',
      description: 'Chilled seasonal fresh cut fruits finished with honey drizzle.',
      modifierGroups: [],
    })
  );

  // =========================================================================
  // CLASSIC ARCHIVE MENU SECTIONS (7 Categories)
  // =========================================================================

  // 19. Tandoori
  const tandooris: [string, string, number, DietaryTag, boolean?][] = [
    ['tand_full', 'Tandoori Full', 300, 'NON_VEG', true],
    ['tand_half', 'Tandoori Half', 150, 'NON_VEG', true],
    ['tand_chk_tikka', 'Chicken Tikka', 130, 'NON_VEG'],
    ['tand_fish_tikka', 'Fish Tikka', 140, 'NON_VEG'],
    ['tand_paneer_tikka', 'Paneer Tikka', 140, 'VEG'],
    ['tand_tangdi', 'Tangdi (2 pcs)', 100, 'NON_VEG'],
    ['tand_seekh_veg', 'Seekh Kabab Veg', 80, 'VEG'],
    ['tand_seekh_chk', 'Seekh Chicken Kabab', 120, 'NON_VEG'],
  ];
  for (const [id, name, price, dietary, popular] of tandooris) {
    items.push(
      makeItem(id, name, 'Tandoori', price, dietary, {
        menuGroup: 'ARCHIVE',
        description: `Charcoal clay-oven roasted ${name} served with mint chutney and onion rings.`,
        popular,
        upsellIds: ['rotti_butter_naan', 'mocktail_mint_mojito'],
      })
    );
  }

  // 20. Rotti
  const rottis: [string, string, number, DietaryTag][] = [
    ['rotti_romali', 'Romali Rotti', 25, 'VEG'],
    ['rotti_tandoori', 'Tandoori Rotti', 20, 'VEG'],
    ['rotti_naan', 'Naan', 20, 'VEG'],
    ['rotti_butter_naan', 'Butter Naan', 25, 'VEG'],
    ['rotti_stuffed_kulcha_naan', 'Stuffed Kulcha Naan', 25, 'VEG'],
    ['rotti_stuffed_chk_kulcha', 'Stuffed Chicken Kulcha', 40, 'NON_VEG'],
    ['rotti_paneer_kulcha', 'Paneer Kulcha', 30, 'VEG'],
    ['rotti_potato_kulcha', 'Potato Kulcha', 25, 'VEG'],
    ['rotti_crispy_naan', 'Crispy Naan', 20, 'VEG'],
    ['rotti_tandoori_kulcha', 'Tandoori Kulcha', 20, 'VEG'],
    ['rotti_garlic_naan', 'Garlic Naan', 25, 'VEG'],
    ['rotti_chapathi', 'Chapathi', 10, 'VEG'],
  ];
  for (const [id, name, price, dietary] of rottis) {
    items.push(
      makeItem(id, name, 'Rotti', price, dietary, {
        menuGroup: 'ARCHIVE',
        description: `Freshly baked ${name} straight from the tandoor or tawa.`,
        modifierGroups: [],
      })
    );
  }

  // 21. Fish & Seafood
  const seafood: [string, string, number, string?][] = [
    ['sea_prawn_65', 'Prawn 65', 110],
    ['sea_fish_masala', 'Fish Masala', 100],
    ['sea_tawa_fish', 'Tawa Fish Fry', 130, 'Seasonal catch pan-seared with coastal masala (editable market rate).'],
    ['sea_thread_fish', 'Thread Fish', 100],
    ['sea_prawn_masala', 'Prawn Masala', 130],
    ['sea_fish_manch', 'Fish Manchurian', 100],
    ['sea_garlic_fish', 'Garlic Fish', 100],
  ];
  for (const [id, name, price, desc] of seafood) {
    items.push(
      makeItem(id, name, 'Fish & Seafood', price, 'NON_VEG', {
        menuGroup: 'ARCHIVE',
        description: desc ?? `Fresh coastal-style ${name} cooked to order.`,
      })
    );
  }

  // 22. Momos & Snacks
  const momosSnacks: [string, string, number, DietaryTag, boolean?][] = [
    ['momo_veg', 'Veg Momos', 100, 'VEG', true],
    ['momo_chicken', 'Chicken Momos', 130, 'NON_VEG', true],
    ['snack_egg_chilly_bread', 'Egg Chilly Bread', 50, 'EGG'],
    ['snack_chilly_parotta', 'Chilly Parotta', 80, 'VEG'],
    ['snack_onion_pakkoda', 'Onion Pakkoda', 50, 'VEG'],
    ['snack_chk_pakkoda', 'Chicken Pakkoda', 90, 'NON_VEG'],
    ['snack_paneer_taters', 'Paneer Taters', 50, 'VEG'],
    ['snack_veg_stix', 'Veg Stix', 50, 'VEG'],
    ['snack_fried_chk_3', 'Fried Chicken (3 pcs)', 200, 'NON_VEG'],
    ['snack_beef_burger', 'Beef Fried Burger', 70, 'NON_VEG'],
    ['snack_egg_mayo_sand', 'Egg Mayo Sandwich', 70, 'EGG'],
    ['snack_chk_mayo_sand', 'Chicken Mayo Sandwich', 90, 'NON_VEG'],
    ['snack_american_chk_chop', 'American Chicken Chopsuey', 130, 'NON_VEG'],
    ['snack_american_veg_chop', 'American Veg Chopsuey', 100, 'VEG'],
    ['snack_garden_veg_salad', 'Garden Veg Salad', 70, 'VEG'],
    ['snack_tandoori_chk_salad', 'Tandoori Chicken Salad', 90, 'NON_VEG'],
  ];
  for (const [id, name, price, dietary, popular] of momosSnacks) {
    items.push(
      makeItem(id, name, 'Momos & Snacks', price, dietary, {
        menuGroup: 'ARCHIVE',
        description: `Classic cafe favorite — ${name}.`,
        popular,
      })
    );
  }

  // 23. Mocktails & Coffee Frappes (BARISTA)
  items.push(
    makeItem('mocktail_mint_mojito', 'Mint Lime Mojito', 'Mocktails & Coffee Frappes', 50, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Muddled fresh mint, squeezed lime, and chilled sparkling fizz.',
      modifierGroups: [MOD_COLD_DRINK],
      popular: true,
    }),
    makeItem('mocktail_green_apple', 'Green Apple Crush', 'Mocktails & Coffee Frappes', 50, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Crisp tart green apple cooler served over crushed ice.',
      modifierGroups: [MOD_COLD_DRINK],
    }),
    makeItem('mocktail_blue_crush', 'Blue Crush', 'Mocktails & Coffee Frappes', 50, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Vibrant citrus blue curacao sparkling mocktail.',
      modifierGroups: [MOD_COLD_DRINK],
    }),
    makeItem('mocktail_any_flavour', 'Any Flavour Mocktail', 'Mocktails & Coffee Frappes', 50, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Custom fruit cooler — specify your preferred flavour in notes.',
      modifierGroups: [MOD_COLD_DRINK],
    }),
    makeItem('coffee_cold', 'Cold Coffee', 'Mocktails & Coffee Frappes', 80, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Chilled espresso blended creamy with milk and subtle sweetness.',
      modifierGroups: MOD_COFFEE_CUSTOM,
      popular: true,
    }),
    makeItem('coffee_hazelnut_frappe', 'Hazelnut Coffee Frappe', 'Mocktails & Coffee Frappes', 100, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Thick blended iced espresso infused with roasted hazelnut syrup.',
      modifierGroups: MOD_COFFEE_CUSTOM,
      popular: true,
    }),
    makeItem('coffee_caramel_frappe', 'Caramel Coffee Frappe', 'Mocktails & Coffee Frappes', 100, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Velvety cold coffee frappe swirled with salted caramel.',
      modifierGroups: MOD_COFFEE_CUSTOM,
    }),
    makeItem('coffee_irish_frappe', 'Irish Coffee Frappe', 'Mocktails & Coffee Frappes', 100, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Rich non-alcoholic Irish cream flavored iced espresso frappe.',
      modifierGroups: MOD_COFFEE_CUSTOM,
    })
  );

  // 24. Fresh Juice (BARISTA)
  const juices: [string, string, number][] = [
    ['juice_pomegranate', 'Pomegranate Juice', 40],
    ['juice_apple', 'Apple Juice', 40],
    ['juice_carrot', 'Carrot Juice', 40],
    ['juice_pineapple', 'Pineapple Juice', 30],
    ['juice_orange', 'Orange Juice', 30],
    ['juice_musambi', 'Musambi Juice', 30],
    ['juice_grape', 'Grape Juice', 30],
    ['juice_mango', 'Mango Juice', 30],
    ['juice_chikku', 'Chikku Juice', 30],
    ['juice_watermelon', 'Watermelon Juice', 25],
    ['juice_muskmelon', 'Muskmelon Juice', 25],
    ['juice_papaya', 'Papaya Juice', 25],
    ['juice_banana', 'Banana Juice', 25],
    ['juice_grape_lemon', 'Grape Lemon', 20],
    ['juice_mint_lemon', 'Mint Lemon', 20],
    ['juice_pineapple_lemon', 'Pineapple Lemon', 20],
    ['juice_orange_lemon', 'Orange Lemon', 20],
    ['juice_lemon', 'Fresh Lemon Juice', 10],
  ];
  for (const [id, name, price] of juices) {
    items.push(
      makeItem(id, name, 'Fresh Juice', price, 'VEG', {
        menuGroup: 'ARCHIVE',
        station: 'BARISTA',
        description: `Freshly pressed chilled ${name}.`,
        modifierGroups: [MOD_COLD_DRINK],
        popular: id === 'juice_pomegranate' || id === 'juice_mint_lemon',
      })
    );
  }

  // 25. Shakes (Regular ₹50 / With Ice Cream ₹70 + Blended ₹100) (BARISTA)
  const regularShakes = [
    'Blueberry',
    'Blackcurrant',
    'Chocolate',
    'Vanilla',
    'Butterscotch',
    'Green Apple',
    'Pineapple',
    'Litchi',
    'Apple',
    'Chikku',
    'Mango',
    'Banana',
    'Papaya',
    'Muskmelon',
    'Strawberry',
  ];
  for (const flavour of regularShakes) {
    const slug = flavour.toLowerCase().replace(/\s+/g, '_');
    items.push(
      makeItem(`shake_${slug}`, `${flavour} Shake`, 'Shakes', 50, 'VEG', {
        menuGroup: 'ARCHIVE',
        station: 'BARISTA',
        description: `Chilled ${flavour.toLowerCase()} milkshake — Regular (₹50) or topped With Ice Cream (₹70).`,
        modifierGroups: [MOD_SHAKE_ICECREAM],
        popular: flavour === 'Chocolate' || flavour === 'Mango',
      })
    );
  }
  items.push(
    makeItem('shake_oreo', 'Oreo Blended', 'Shakes', 100, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Thick crunchy Oreo cookie cream shake topped with crumbles.',
      modifierGroups: [MOD_COLD_DRINK],
      popular: true,
    }),
    makeItem('shake_kitkat', 'Kit Kat Crushers', 'Shakes', 100, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Wafer-chocolate Kit Kat thick shake blended smooth.',
      modifierGroups: [MOD_COLD_DRINK],
    }),
    makeItem('shake_snickers', 'Snickers Shake', 'Shakes', 100, 'VEG', {
      menuGroup: 'ARCHIVE',
      station: 'BARISTA',
      description: 'Rich roasted peanut, caramel, and chocolate Snickers thick shake.',
      modifierGroups: [MOD_COLD_DRINK],
    })
  );

  return items;
}

export function buildDefaultTables(count = 8): TableInfo[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `T${idx + 1}`,
    label: `Table ${idx + 1}`,
    seats: idx % 3 === 0 ? 6 : 4,
    active: true,
    zone: idx < 5 ? 'Indoor' : 'Patio',
  }));
}

export function buildStarterCafeMenu18(): MenuItem[] {
  const full = buildCompleteSeedMenu();
  const preferredIds = [
    'coffee_cold',
    'coffee_hazelnut_frappe',
    'coffee_caramel_frappe',
    'mocktail_mint_mojito',
    'mocktail_blue_crush',
    'shake_oreo',
    'shake_kitkat',
    'juice_mint_lemon',
    'juice_watermelon',
    'starter_peri_fries',
    'starter_chk_popcorn',
    'sand_chicken',
    'burger_fried_chk',
    'shawarma_spl_roll',
    'biriyani_malabar_chk',
    'chk_lollipop',
    'gravy_pbm',
    'rotti_butter_naan',
  ];
  const byId = new Map(full.map((m) => [m.id, m]));
  const picked: MenuItem[] = [];
  for (const id of preferredIds) {
    const item = byId.get(id);
    if (item) picked.push({ ...item });
  }
  if (picked.length < 18) {
    const pickedIds = new Set(picked.map((p) => p.id));
    for (const item of full) {
      if (picked.length >= 18) break;
      if (!pickedIds.has(item.id)) picked.push({ ...item });
    }
  }
  return picked.slice(0, 18);
}

export function createInitialCafeDoc(cafeId = 'default_cafe'): CafeDoc {
  const menuItems = buildCompleteSeedMenu();
  return {
    cafe_id: cafeId,
    settings: {
      cafeName: 'BrewOS Kitchen & Roastery',
      tagline: 'Craft Coffee · Malabar Kitchen · Wok & Grill',
      logoUrl: '',
      address: '42 MG Road, Indiranagar, Bengaluru 560038',
      phone: '+91 98450 22190',
      gstin: '29AABCB4120F1Z5',
      upiId: '',
      upiPayeeName: '',
      ownerWhatsappNumber: '',
      parcelChargeMode: 'PER_ITEM',
      parcelChargeAmount: 15,
      googleReviewUrl: '',
      vipWhatsappTemplate: DEFAULT_VIP_WHATSAPP_TEMPLATE,
      missingRegularWhatsappTemplate: DEFAULT_MISSING_REGULAR_WHATSAPP_TEMPLATE,
      dailyPinEnabled: false,
      dailyPin: '4829',
      ownerPin: '1234',
      cashierPin: '',
      staffAuth: {
        authVersion: 1,
      },
      onlineTakeawayEnabled: true,
      onlineTakeawayApprovalMode: 'ADMIN_APPROVAL',
      storePhone: '+91 98450 22190',
      googleMapsUrl: '',
      defaultBaristaPrepMins: 6,
      defaultKitchenPrepMins: 12,
      taxMode: 'EXCLUSIVE',
      gstRatePercent: 5,
      brandAccentColor: DEFAULT_BRAND_ACCENT,
      paymentMode: 'PAY_AT_COUNTER',
      receiptWidth: '80mm',
    },
    tables: buildDefaultTables(8),
    menuItems,
    categories: buildCategoriesFromMenuItems(menuItems, CATEGORY_IMAGE_MAP),
    takeawayTokenDate: new Date().toLocaleDateString('en-CA'),
    lastTakeawayToken: 100,
    updated_at: Date.now(),
  };
}

export interface LocalStoreSnapshot {
  cafe: CafeDoc;
  cafePrivate?: CafePrivateDoc;
  cafeInventory?: CafeInventoryDoc;
  bills: Bill[];
  kots: KOT[];
  serviceRequests: ServiceRequest[];
  auditLogs: AuditLog[];
  expenses?: ExpenseDoc[];
  stockLogs?: StockLogDoc[];
  dailySummaries: Record<string, DailySummaryDoc>;
  customers: Record<string, CustomerProfileDoc>;
  lastBillNumber?: number;
  takeawayTokenDate?: string;
  lastTakeawayToken?: number;
  aggregatorCounterDate?: string;
  lastZomatoFallbackSeq?: number;
  lastSwiggyFallbackSeq?: number;
  invoiceFy?: string;
  lastInvoiceNumber?: number;
}

export function createInitialLocalPreviewStore(
  cafeId = 'default_cafe'
): LocalStoreSnapshot {
  const cafe = createInitialCafeDoc(cafeId);
  const now = Date.now();
  const min = 60 * 1000;

  // Seed 2 realistic OPEN bills on T4 (demonstrates Multi-Phone Same Table right out of the box!)
  // and 1 OPEN bill on T2, plus active Barista + Kitchen KOTs with varied aging times
  const bill1Items = [
    {
      uid: 'bi_seed_1',
      menu_item_id: 'biriyani_malabar_chk',
      name: 'Malabar Chicken Biriyani',
      category: 'Biriyani',
      dietary: 'NON_VEG' as DietaryTag,
      station: 'KITCHEN' as Station,
      base_price: 140,
      unit_price: 140,
      quantity: 2,
      modifiers: [{ groupName: 'Spice Level', optionLabel: 'Medium', priceDelta: 0 }],
      note: 'Less oil, extra raita',
      kot_id: 'KOT-101',
      added_at: now - 12 * min,
    },
    {
      uid: 'bi_seed_2',
      menu_item_id: 'coffee_hazelnut_frappe',
      name: 'Hazelnut Coffee Frappe',
      category: 'Mocktails & Coffee Frappes',
      dietary: 'VEG' as DietaryTag,
      station: 'BARISTA' as Station,
      base_price: 100,
      unit_price: 100,
      quantity: 2,
      modifiers: [{ groupName: 'Add-Ons & Sugar/Ice', optionLabel: 'Less Sugar', priceDelta: 0 }],
      note: '',
      kot_id: 'KOT-102',
      added_at: now - 12 * min,
    },
  ];
  const t1 = computeBillTotals(bill1Items, 'NONE', 0);
  const openBill1: Bill = {
    bill_id: 'BOS-1001',
    display_number: '#1001',
    cafe_id: 'default_cafe',
    table_id: 'T4',
    customer_name: 'Aarav Menon',
    customer_phone: '9845011223',
    session_token: 'seed_sess_aarav',
    source: 'QR',
    status: 'OPEN',
    items: bill1Items,
    discount_type: 'NONE',
    discount_value: 0,
    ...t1,
    payment_method: null,
    created_at: now - 12 * min,
    paid_at: null,
  };

  const bill2Items = [
    {
      uid: 'bi_seed_3',
      menu_item_id: 'shawarma_spl_roll',
      name: 'Spl. Shawarma Roll',
      category: 'Shawarma',
      dietary: 'NON_VEG' as DietaryTag,
      station: 'KITCHEN' as Station,
      base_price: 100,
      unit_price: 115,
      quantity: 1,
      modifiers: [{ groupName: 'Extras', optionLabel: 'Extra Garlic Mayo', priceDelta: 15 }],
      note: 'Cut into two halves',
      kot_id: 'KOT-103',
      added_at: now - 5 * min,
    },
    {
      uid: 'bi_seed_4',
      menu_item_id: 'mocktail_mint_mojito',
      name: 'Mint Lime Mojito',
      category: 'Mocktails & Coffee Frappes',
      dietary: 'VEG' as DietaryTag,
      station: 'BARISTA' as Station,
      base_price: 50,
      unit_price: 50,
      quantity: 1,
      modifiers: [{ groupName: 'Ice & Sugar', optionLabel: 'Less Ice', priceDelta: 0 }],
      note: '',
      kot_id: 'KOT-104',
      added_at: now - 5 * min,
    },
  ];
  const t2 = computeBillTotals(bill2Items, 'NONE', 0);
  const openBill2: Bill = {
    bill_id: 'BOS-1002',
    display_number: '#1002',
    cafe_id: 'default_cafe',
    table_id: 'T4',
    customer_name: 'Meera Nair',
    customer_phone: '9880144556',
    session_token: 'seed_sess_meera',
    source: 'QR',
    status: 'OPEN',
    items: bill2Items,
    discount_type: 'NONE',
    discount_value: 0,
    ...t2,
    payment_method: null,
    created_at: now - 5 * min,
    paid_at: null,
  };

  const bill3Items = [
    {
      uid: 'bi_seed_5',
      menu_item_id: 'chk_lollipop',
      name: 'Chicken Lollipop',
      category: 'Chicken',
      dietary: 'NON_VEG' as DietaryTag,
      station: 'KITCHEN' as Station,
      base_price: 180,
      unit_price: 180,
      quantity: 1,
      modifiers: [{ groupName: 'Spice Level', optionLabel: 'Extra Spicy', priceDelta: 0 }],
      note: '',
      kot_id: 'KOT-105',
      added_at: now - 16 * min,
    },
    {
      uid: 'bi_seed_6',
      menu_item_id: 'shake_oreo',
      name: 'Oreo Blended',
      category: 'Shakes',
      dietary: 'VEG' as DietaryTag,
      station: 'BARISTA' as Station,
      base_price: 100,
      unit_price: 100,
      quantity: 2,
      modifiers: [],
      note: '',
      kot_id: 'KOT-106',
      added_at: now - 3 * min,
    },
  ];
  const t3 = computeBillTotals(bill3Items, 'NONE', 0);
  const openBill3: Bill = {
    bill_id: 'BOS-1003',
    display_number: '#1003',
    cafe_id: 'default_cafe',
    table_id: 'T2',
    customer_name: 'Rohan Kulkarni',
    customer_phone: '9741299001',
    session_token: 'seed_sess_rohan',
    source: 'ORDER_PORTAL',
    status: 'OPEN',
    items: bill3Items,
    discount_type: 'NONE',
    discount_value: 0,
    ...t3,
    payment_method: null,
    created_at: now - 16 * min,
    paid_at: null,
  };

  const kots: KOT[] = [
    {
      kot_id: 'KOT-101',
      bill_id: 'BOS-1001',
      display_number: '#1001',
      table_id: 'T4',
      customer_name: 'Aarav Menon',
      is_addon: false,
      source: 'QR',
      station: 'KITCHEN',
      items: [
        {
          uid: 'bi_seed_1',
          menu_item_id: 'biriyani_malabar_chk',
          name: 'Malabar Chicken Biriyani',
          quantity: 2,
          modifiers: [{ groupName: 'Spice Level', optionLabel: 'Medium', priceDelta: 0 }],
          note: 'Less oil, extra raita',
          dietary: 'NON_VEG',
        },
      ],
      status: 'PREPARING',
      bill_paid_early: false,
      created_at: now - 12 * min,
      finished_at: null,
    },
    {
      kot_id: 'KOT-102',
      bill_id: 'BOS-1001',
      display_number: '#1001',
      table_id: 'T4',
      customer_name: 'Aarav Menon',
      is_addon: false,
      source: 'QR',
      station: 'BARISTA',
      items: [
        {
          uid: 'bi_seed_2',
          menu_item_id: 'coffee_hazelnut_frappe',
          name: 'Hazelnut Coffee Frappe',
          quantity: 2,
          modifiers: [{ groupName: 'Add-Ons & Sugar/Ice', optionLabel: 'Less Sugar', priceDelta: 0 }],
          note: '',
          dietary: 'VEG',
        },
      ],
      status: 'PENDING',
      bill_paid_early: false,
      created_at: now - 12 * min,
      finished_at: null,
    },
    {
      kot_id: 'KOT-103',
      bill_id: 'BOS-1002',
      display_number: '#1002',
      table_id: 'T4',
      customer_name: 'Meera Nair',
      is_addon: false,
      source: 'QR',
      station: 'KITCHEN',
      items: [
        {
          uid: 'bi_seed_3',
          menu_item_id: 'shawarma_spl_roll',
          name: 'Spl. Shawarma Roll',
          quantity: 1,
          modifiers: [{ groupName: 'Extras', optionLabel: 'Extra Garlic Mayo', priceDelta: 15 }],
          note: 'Cut into two halves',
          dietary: 'NON_VEG',
        },
      ],
      status: 'PENDING',
      bill_paid_early: false,
      created_at: now - 5 * min,
      finished_at: null,
    },
    {
      kot_id: 'KOT-105',
      bill_id: 'BOS-1003',
      display_number: '#1003',
      table_id: 'T2',
      customer_name: 'Rohan Kulkarni',
      is_addon: false,
      source: 'ORDER_PORTAL',
      station: 'KITCHEN',
      items: [
        {
          uid: 'bi_seed_5',
          menu_item_id: 'chk_lollipop',
          name: 'Chicken Lollipop',
          quantity: 1,
          modifiers: [{ groupName: 'Spice Level', optionLabel: 'Extra Spicy', priceDelta: 0 }],
          note: '',
          dietary: 'NON_VEG',
        },
      ],
      status: 'PREPARING',
      bill_paid_early: false,
      created_at: now - 16 * min,
      finished_at: null,
    },
    {
      kot_id: 'KOT-106',
      bill_id: 'BOS-1003',
      display_number: '#1003',
      table_id: 'T2',
      customer_name: 'Rohan Kulkarni',
      is_addon: true,
      source: 'ORDER_PORTAL',
      station: 'BARISTA',
      items: [
        {
          uid: 'bi_seed_6',
          menu_item_id: 'shake_oreo',
          name: 'Oreo Blended',
          quantity: 2,
          modifiers: [],
          note: '',
          dietary: 'VEG',
        },
      ],
      status: 'PENDING',
      bill_paid_early: false,
      created_at: now - 3 * min,
      finished_at: null,
    },
  ];

  const serviceRequests: ServiceRequest[] = [
    {
      req_id: 'REQ-501',
      table_id: 'T4',
      bill_id: 'BOS-1001',
      customer_name: 'Aarav Menon',
      type: 'WATER',
      resolved: false,
      created_at: now - 2 * min,
    },
  ];

  // Build complete 7-day realistic fake order dataset (today + past 6 days)
  const demo = buildSevenDayDemoDataset(cafe.menuItems);
  const todayKey = getLocalDateKey();
  const sampleExpenses: ExpenseDoc[] = [
    {
      id: 'EXP-DEMO-1',
      date: todayKey,
      amount: 320,
      category: 'Milk & Dairy',
      payment_mode: 'Cash',
      note: 'Morning full-cream milk crates',
      recorded_by: 'Cashier',
      created_at: now - 140 * min,
    },
    {
      id: 'EXP-DEMO-2',
      date: todayKey,
      amount: 180,
      category: 'Packaging',
      payment_mode: 'Cash',
      note: 'Kraft takeaway bags & lids',
      recorded_by: 'Cashier',
      created_at: now - 65 * min,
    },
  ];
  const todaySummary =
    demo.dailySummaries[todayKey] ||
    (demo.dailySummaries[todayKey] = createEmptyDailySummary(todayKey));
  sampleExpenses.forEach((exp) => applyExpenseToDailySummary(todaySummary, exp, 1));

  // Seed 1 realistic PENDING_APPROVAL Online Takeaway so Admin Approval Queue & Sandbox can be tested immediately
  const pendingTakeawayItems = [
    {
      uid: 'bi_seed_pending_1',
      menu_item_id: 'coffee_cold',
      name: 'Cold Coffee',
      category: 'Mocktails & Coffee Frappes',
      dietary: 'VEG' as DietaryTag,
      station: 'BARISTA' as Station,
      base_price: 90,
      unit_price: 90,
      quantity: 2,
      modifiers: [{ groupName: 'Add-Ons & Sugar/Ice', optionLabel: 'Less Sugar', priceDelta: 0 }],
      note: 'Pack cups separately',
      kot_id: 'PENDING',
      added_at: now - 2 * min,
    },
    {
      uid: 'bi_seed_pending_2',
      menu_item_id: 'starter_peri_fries',
      name: 'Peri Peri French Fries',
      category: 'Starters & Snacks',
      dietary: 'VEG' as DietaryTag,
      station: 'KITCHEN' as Station,
      base_price: 110,
      unit_price: 110,
      quantity: 1,
      modifiers: [],
      note: 'Extra dip',
      kot_id: 'PENDING',
      added_at: now - 2 * min,
    },
  ];
  const pendingTotals = computeBillTotals(pendingTakeawayItems, 'NONE', 0, 30);
  const pendingTakeawayBill: Bill = {
    bill_id: 'BOS-1004',
    display_number: '#1004',
    cafe_id: cafeId,
    table_id: 'TAKEAWAY',
    order_type: 'TAKEAWAY',
    token_number: '#101',
    pickup_time_label: 'ASAP (~15m)',
    parcel_charge_waived: false,
    customer_name: 'Priya Subramanian',
    customer_phone: '9845177220',
    session_token: 'seed_sess_priya_takeaway',
    source: 'ONLINE_TAKEAWAY',
    status: 'PENDING_APPROVAL',
    items: pendingTakeawayItems,
    discount_type: 'NONE',
    discount_value: 0,
    ...pendingTotals,
    payment_method: null,
    created_at: now - 2 * min,
    paid_at: null,
  };

  const stampedOpenBills = [openBill1, openBill2, openBill3, pendingTakeawayBill].map((b) => ({
    ...b,
    cafe_id: cafeId,
  }));

  return {
    cafe,
    cafePrivate: {
      staffAuth: { authVersion: 1 },
      ownerWhatsappNumber: '',
      updated_at: now,
    },
    bills: [...stampedOpenBills, ...demo.bills.map((b) => ({ ...b, cafe_id: cafeId }))],
    kots,
    serviceRequests,
    auditLogs: demo.auditLogs,
    expenses: sampleExpenses,
    dailySummaries: demo.dailySummaries,
    customers: demo.customers,
    lastBillNumber: 1004,
    takeawayTokenDate: todayKey,
    lastTakeawayToken: 101,
    invoiceFy: getIndianFinancialYearKey(now),
    lastInvoiceNumber: demo.bills.length,
  };
}

function localDayTimestamp(dayOffset: number, hour24: number, minute: number): number {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour24, minute, 0, 0);
  return d.getTime();
}

export interface SevenDayDemoDataset {
  bills: Bill[];
  auditLogs: AuditLog[];
  dailySummaries: Record<string, DailySummaryDoc>;
  customers: Record<string, CustomerProfileDoc>;
  missingRegularCustomers: Record<string, CustomerProfileDoc>;
}

/**
 * Generates a realistic, deterministic 7-day fake order dataset (offsets 0..-6)
 * using real MenuItems from the catalog so Analytics (Overview, Heatmap, SLA,
 * Category Pareto, Frequently Bought Together pairings, VIP & Missing Regulars,
 * GST CSV export, Void Audit Log, and Day-End Z-Report) can be evaluated immediately.
 */
export function buildSevenDayDemoDataset(menuItemsInput?: MenuItem[]): SevenDayDemoDataset {
  const catalog = menuItemsInput && menuItemsInput.length > 0 ? menuItemsInput : buildCompleteSeedMenu();
  const byId = new Map<string, MenuItem>(catalog.map((m) => [m.id, m]));
  const fallbackItem = catalog[0];

  const resolveMenuItem = (id: string): MenuItem => byId.get(id) || fallbackItem;

  interface ComboTemplate {
    lines: Array<{ id: string; qty: number }>;
  }

  const COMBOS: ComboTemplate[] = [
    // Biriyani + Mojito / Mint Lemon + Starters (frequent pairing!)
    { lines: [{ id: 'biriyani_malabar_chk', qty: 2 }, { id: 'mocktail_mint_mojito', qty: 2 }] },
    { lines: [{ id: 'biriyani_malabar_chk', qty: 1 }, { id: 'chk_65', qty: 1 }, { id: 'mocktail_mint_mojito', qty: 1 }] },
    // Coffee Frappe + Peri Peri Fries (high-confidence pairing!)
    { lines: [{ id: 'coffee_hazelnut_frappe', qty: 2 }, { id: 'starter_peri_fries', qty: 1 }] },
    { lines: [{ id: 'coffee_hazelnut_frappe', qty: 1 }, { id: 'starter_peri_fries', qty: 1 }, { id: 'burger_fried_chk', qty: 1 }] },
    // Shawarma + Cold Coffee / Fries
    { lines: [{ id: 'shawarma_spl_roll', qty: 2 }, { id: 'coffee_cold', qty: 2 }] },
    { lines: [{ id: 'shawarma_roll', qty: 2 }, { id: 'starter_peri_fries', qty: 1 }, { id: 'mocktail_mint_mojito', qty: 1 }] },
    // Indian Gravy + Butter Naan + Fresh Juice
    { lines: [{ id: 'gravy_pbm', qty: 1 }, { id: 'rotti_butter_naan', qty: 3 }, { id: 'juice_pomegranate', qty: 2 }] },
    { lines: [{ id: 'gravy_butter_chk', qty: 1 }, { id: 'rotti_garlic_naan', qty: 3 }, { id: 'juice_mint_lemon', qty: 2 }] },
    // Wok Fried Rice / Noodles + Chilly Chicken
    { lines: [{ id: 'chicken_rn', qty: 2 }, { id: 'chk_chilly', qty: 1 }, { id: 'mocktail_blue_crush', qty: 1 }] },
    { lines: [{ id: 'schezwan_veg_rn', qty: 1 }, { id: 'mush_pan_chilly', qty: 1 }, { id: 'coffee_caramel_frappe', qty: 1 }] },
    // Tandoori + Romali Rotti
    { lines: [{ id: 'tand_half', qty: 1 }, { id: 'rotti_romali', qty: 3 }, { id: 'juice_watermelon', qty: 2 }] },
    // Evening Snacks: Chicken Lollipop / Popcorn + Oreo Shake
    { lines: [{ id: 'chk_lollipop', qty: 1 }, { id: 'shake_oreo', qty: 2 }] },
    { lines: [{ id: 'starter_chk_popcorn', qty: 1 }, { id: 'shake_kitkat', qty: 1 }, { id: 'maggi_chicken', qty: 1 }] },
    // Breakfast / Quick Bite
    { lines: [{ id: 'sand_chicken', qty: 1 }, { id: 'coffee_cold', qty: 1 }] },
    { lines: [{ id: 'biriyani_beef', qty: 1 }, { id: 'juice_mint_lemon', qty: 1 }] },
  ];

  const GUESTS: Array<{ name: string; phone: string }> = [
    { name: 'Divya Krishnan', phone: '9900188776' },
    { name: 'Aarav Menon', phone: '9845011223' },
    { name: 'Karthik Rao', phone: '9845099881' },
    { name: 'Meera Nair', phone: '9880144556' },
    { name: 'Rohan Kulkarni', phone: '9741299001' },
    { name: 'Ananya Iyer', phone: '9980123456' },
    { name: 'Siddharth Verma', phone: '9611234567' },
    { name: 'Nandini Reddy', phone: '9739011224' },
    { name: 'Farhan Siddiqui', phone: '9844077889' },
    { name: 'Pooja Hegde', phone: '9945033221' },
    { name: 'Arjun Nambiar', phone: '9880966554' },
    { name: 'Kavya Sharma', phone: '9740011998' },
    { name: 'Pranav Joshi', phone: '9900244551' },
    { name: 'Rhea Kapoor', phone: '9845588112' },
    { name: 'Nikhil Gowda', phone: '9620099443' },
    { name: 'Tanvi Bhat', phone: '9731122334' },
  ];

  // Day specs: offset 0 (Today) back to -6 (6 days ago)
  const DAY_ORDER_HOURS: Array<{
    offset: number;
    hours: Array<[number, number]>;
    baristaAvgMin: number;
    baristaBreaches: number;
    kitchenAvgMin: number;
    kitchenBreaches: number;
  }> = [
    {
      offset: 0,
      hours: [[9, 25], [10, 40], [12, 15], [13, 10], [13, 45], [15, 20], [18, 15], [19, 10], [20, 5]],
      baristaAvgMin: 5.4,
      baristaBreaches: 0,
      kitchenAvgMin: 11.2,
      kitchenBreaches: 1,
    },
    {
      offset: -1,
      hours: [[9, 45], [11, 15], [12, 30], [13, 5], [13, 50], [14, 25], [17, 40], [18, 25], [19, 15], [19, 55], [20, 40]],
      baristaAvgMin: 5.8,
      baristaBreaches: 1,
      kitchenAvgMin: 12.6,
      kitchenBreaches: 2,
    },
    {
      offset: -2,
      hours: [[10, 10], [12, 20], [13, 15], [14, 5], [16, 30], [18, 10], [18, 50], [19, 45], [21, 10]],
      baristaAvgMin: 6.1,
      baristaBreaches: 1,
      kitchenAvgMin: 11.9,
      kitchenBreaches: 1,
    },
    {
      offset: -3,
      hours: [[9, 50], [11, 40], [13, 0], [13, 35], [15, 10], [17, 50], [18, 35], [19, 30]],
      baristaAvgMin: 5.2,
      baristaBreaches: 0,
      kitchenAvgMin: 10.7,
      kitchenBreaches: 1,
    },
    {
      offset: -4,
      hours: [[10, 20], [12, 10], [12, 55], [13, 40], [14, 30], [17, 15], [18, 20], [19, 5], [20, 15], [21, 5]],
      baristaAvgMin: 6.5,
      baristaBreaches: 1,
      kitchenAvgMin: 13.8,
      kitchenBreaches: 3,
    },
    {
      offset: -5,
      hours: [[9, 30], [12, 40], [13, 25], [16, 15], [18, 40], [19, 25], [20, 30]],
      baristaAvgMin: 5.7,
      baristaBreaches: 0,
      kitchenAvgMin: 11.1,
      kitchenBreaches: 1,
    },
    {
      offset: -6,
      hours: [[10, 5], [12, 5], [13, 15], [13, 55], [15, 40], [18, 5], [19, 0], [19, 50], [20, 50]],
      baristaAvgMin: 6.0,
      baristaBreaches: 1,
      kitchenAvgMin: 12.1,
      kitchenBreaches: 2,
    },
  ];

  const bills: Bill[] = [];
  const tables = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
  const sources: BillSource[] = ['QR', 'QR', 'ADMIN_POS', 'ORDER_PORTAL'];
  let tokenCounter = 101;
  let globalBillSeq = 0;

  // Build bills chronologically from oldest (-6) to today (0) so customer visits roll up accurately
  const orderedDays = [...DAY_ORDER_HOURS].sort((a, b) => a.offset - b.offset);

  for (const daySpec of orderedDays) {
    const absOffset = Math.abs(daySpec.offset);
    daySpec.hours.forEach(([hour, minute], idxInDay) => {
      globalBillSeq += 1;
      const combo = COMBOS[(globalBillSeq * 3 + idxInDay) % COMBOS.length];
      // Bias frequent repeat VIP visits to first 5 guests so VIP table shines
      const guestIdx =
        globalBillSeq % 3 === 0
          ? globalBillSeq % 5
          : (globalBillSeq + idxInDay * 2) % GUESTS.length;
      const guest = GUESTS[guestIdx];

      const isTakeaway = (globalBillSeq + idxInDay) % 4 === 0;
      const tableId = isTakeaway ? 'Takeaway' : tables[(globalBillSeq + idxInDay) % tables.length];
      const orderType: OrderType = isTakeaway ? 'TAKEAWAY' : 'DINE_IN';
      const tokenNumber = isTakeaway ? `#${tokenCounter++}` : undefined;

      const createdAt = localDayTimestamp(daySpec.offset, hour, minute);
      const paidAt = createdAt + (18 + (idxInDay % 4) * 6) * 60 * 1000;
      const billId = `BOS-DEMO-D${absOffset}-${String(idxInDay + 1).padStart(2, '0')}`;

      const items: BillItem[] = combo.lines.map((line, lineIdx) => {
        const m = resolveMenuItem(line.id);
        return {
          uid: `bi_demo_${absOffset}_${idxInDay}_${lineIdx}`,
          menu_item_id: m.id,
          name: m.name,
          category: m.category,
          dietary: m.dietary,
          station: m.station,
          base_price: m.price,
          unit_price: m.price,
          quantity: line.qty,
          modifiers: [],
          note: '',
          kot_id: `KOT-D${absOffset}-${idxInDay + 1}`,
          added_at: createdAt,
        };
      });

      const totalQty = items.reduce((s, i) => s + i.quantity, 0);
      const parcelCharge = isTakeaway ? totalQty * 15 : 0;

      // Occasional discount (~20% of bills)
      let discountType: DiscountType = 'NONE';
      let discountValue = 0;
      if (globalBillSeq % 5 === 0) {
        discountType = 'PERCENT';
        discountValue = 10;
      } else if (globalBillSeq % 9 === 0) {
        discountType = 'FLAT';
        discountValue = 30;
      }

      const totals = computeBillTotals(items, discountType, discountValue, parcelCharge);

      // Realistic payment mix: UPI ~58%, Cash ~22%, Card ~12%, Split ~8%
      const payRoll = globalBillSeq % 12;
      let paymentMethod: PaymentMethod = 'UPI';
      let paymentSplits: PaymentSplits | undefined;
      if (payRoll === 11) {
        paymentMethod = 'SPLIT';
        const upiPart = Math.round(totals.total * 0.6);
        const cashPart = roundMoney(totals.total - upiPart);
        paymentSplits = { cash: cashPart, upi: upiPart, card: 0 };
      } else if (payRoll >= 8) {
        paymentMethod = 'CASH';
      } else if (payRoll === 7) {
        paymentMethod = 'CARD';
      } else {
        paymentMethod = 'UPI';
      }

      bills.push({
        bill_id: billId,
        invoice_number: formatInvoiceNumber(getIndianFinancialYearKey(paidAt), globalBillSeq),
        cafe_id: 'default_cafe',
        table_id: tableId,
        order_type: orderType,
        token_number: tokenNumber,
        customer_name: guest.name,
        customer_phone: guest.phone,
        session_token: `demo_sess_${absOffset}_${idxInDay}`,
        source: isTakeaway
          ? globalBillSeq % 2 === 0
            ? 'ONLINE_TAKEAWAY'
            : 'ADMIN_POS'
          : sources[globalBillSeq % sources.length],
        status: 'PAID',
        items,
        discount_type: discountType,
        discount_value: discountValue,
        ...totals,
        payment_method: paymentMethod,
        payment_splits: paymentSplits,
        created_at: createdAt,
        paid_at: paidAt,
        paid_month: getLocalMonthKey(paidAt),
      });
    });
  }

  // Void audit logs spread across the 7 days
  const auditLogs: AuditLog[] = [
    {
      log_id: 'AUD-DEMO-1',
      action: 'VOID_ITEM',
      bill_id: 'BOS-DEMO-D0-03',
      table_id: 'T6',
      item_name: 'Peri Peri Fries',
      item_amount: 70,
      reason: 'Guest changed mind before frying',
      actor_role: 'CASHIER',
      created_at: localDayTimestamp(0, 12, 22),
    },
    {
      log_id: 'AUD-DEMO-2',
      action: 'VOID_ITEM',
      bill_id: 'BOS-DEMO-D1-05',
      table_id: 'T3',
      item_name: 'Mint Lime Mojito',
      item_amount: 50,
      reason: 'Duplicate tap from table QR',
      actor_role: 'CASHIER',
      created_at: localDayTimestamp(-1, 13, 54),
    },
    {
      log_id: 'AUD-DEMO-3',
      action: 'VOID_ITEM',
      bill_id: 'BOS-DEMO-D3-04',
      table_id: 'T2',
      item_name: 'Spl. Shawarma Roll',
      item_amount: 100,
      reason: 'Switched to Malabar Chicken Biriyani',
      actor_role: 'OWNER',
      created_at: localDayTimestamp(-3, 13, 40),
    },
    {
      log_id: 'AUD-DEMO-4',
      action: 'VOID_ITEM',
      bill_id: 'BOS-DEMO-D4-07',
      table_id: 'T5',
      item_name: 'Chicken Lollipop',
      item_amount: 180,
      reason: 'Kitchen out of batch before prep',
      actor_role: 'OWNER',
      created_at: localDayTimestamp(-4, 18, 28),
    },
    {
      log_id: 'AUD-DEMO-5',
      action: 'VOID_ITEM',
      bill_id: 'BOS-DEMO-D6-06',
      table_id: 'T1',
      item_name: 'Oreo Blended',
      item_amount: 100,
      reason: 'Guest requested cold coffee instead',
      actor_role: 'CASHIER',
      created_at: localDayTimestamp(-6, 18, 12),
    },
  ];

  // Missing Regulars (3+ visits, last seen 24-34 days ago) so Retention outreach works out of the box
  const nowTs = Date.now();
  const dayMs = 86400 * 1000;
  const missingRegularCustomers: Record<string, CustomerProfileDoc> = {
    '9886055412': {
      phone: '9886055412',
      name: 'Sneha Deshmukh',
      visits: 5,
      totalSpend: 3290,
      firstVisitAt: nowTs - 64 * dayMs,
      lastVisitAt: nowTs - 25 * dayMs,
    },
    '9740233819': {
      phone: '9740233819',
      name: 'Vikram Shetty',
      visits: 6,
      totalSpend: 4180,
      firstVisitAt: nowTs - 78 * dayMs,
      lastVisitAt: nowTs - 31 * dayMs,
    },
    '9845711029': {
      phone: '9845711029',
      name: 'Lavanya Rao',
      visits: 4,
      totalSpend: 2450,
      firstVisitAt: nowTs - 52 * dayMs,
      lastVisitAt: nowTs - 28 * dayMs,
    },
  };

  // Build exact dailySummaries & customers from bills + voids + KOT SLA stats
  const dailySummaries: Record<string, DailySummaryDoc> = {};
  const customers: Record<string, CustomerProfileDoc> = { ...missingRegularCustomers };

  for (const bill of bills) {
    const ts = bill.paid_at || bill.created_at;
    const dk = getLocalDateKey(ts);
    let summary = dailySummaries[dk];
    if (!summary) {
      summary = createEmptyDailySummary(dk);
      dailySummaries[dk] = summary;
    }

    const phone10 = normalize10DigitPhone(bill.customer_phone);
    let kind: 'NEW' | 'REPEAT' | 'WALKIN' = 'WALKIN';
    if (phone10) {
      const existing = customers[phone10];
      if (existing) {
        kind = 'REPEAT';
        existing.name = bill.customer_name || existing.name;
        existing.visits += 1;
        existing.totalSpend = roundMoney(existing.totalSpend + bill.total);
        existing.firstVisitAt = Math.min(existing.firstVisitAt, ts);
        existing.lastVisitAt = Math.max(existing.lastVisitAt, ts);
      } else {
        kind = 'NEW';
        customers[phone10] = {
          phone: phone10,
          name: bill.customer_name,
          visits: 1,
          totalSpend: roundMoney(bill.total),
          firstVisitAt: ts,
          lastVisitAt: ts,
        };
      }
    }

    applyBillToDailySummary(summary, bill, kind);
  }

  for (const log of auditLogs) {
    const dk = getLocalDateKey(log.created_at);
    const summary = dailySummaries[dk] || (dailySummaries[dk] = createEmptyDailySummary(dk));
    applyVoidToDailySummary(summary, log.item_amount);
  }

  for (const daySpec of DAY_ORDER_HOURS) {
    const dk = getLocalDateKeyOffset(daySpec.offset);
    const summary = dailySummaries[dk] || (dailySummaries[dk] = createEmptyDailySummary(dk));
    const baristaCount = Math.max(6, Math.round(summary.paidBillsCount * 0.85));
    const kitchenCount = Math.max(7, summary.paidBillsCount);
    summary.kotStats = {
      baristaCount,
      baristaTotalMs: Math.round(baristaCount * daySpec.baristaAvgMin * 60000),
      baristaBreaches: daySpec.baristaBreaches,
      kitchenCount,
      kitchenTotalMs: Math.round(kitchenCount * daySpec.kitchenAvgMin * 60000),
      kitchenBreaches: daySpec.kitchenBreaches,
    };
  }

  // Sort bills newest-first to match live bill order
  bills.sort((a, b) => (b.paid_at || b.created_at) - (a.paid_at || a.created_at));

  return {
    bills,
    auditLogs,
    dailySummaries,
    customers,
    missingRegularCustomers,
  };
}

