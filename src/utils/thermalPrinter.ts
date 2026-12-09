import { CafeSettings } from '../types/brewos';

// ============================================================================
// ESC/POS Binary Thermal Printer Engine (80mm / 3-inch & 58mm / 2-inch)
// Supports:
//   1. Android RawBT Print Service (ru.a402d.rawbtprinter) via Chrome Intent + rawbt: scheme
//   2. Direct Web Bluetooth (BLE GATT thermal printers: Qplus, Gprinter, Xprinter, Rongta, etc.)
//   3. Direct Web Serial (Windows/Mac/ChromeOS Bluetooth Classic SPP COM ports, e.g., Qplus 3-inch)
// ============================================================================

const ESC = 0x1b;
const GS = 0x1d;
const CR = 0x0d;
const LF = 0x0a;

/**
 * Common BLE GATT service UUIDs used by Qplus, Xprinter, Gprinter, Rongta,
 * Everycom, Rugtek, and standard Chinese/Indian 80mm & 58mm Bluetooth thermal printers.
 */
const THERMAL_BLE_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard Thermal Printer Service (Qplus / Xprinter / Gprinter)
  '0000ff00-0000-1000-8000-00805f9b34fb', // Generic Chinese POS BLE Service
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / Transparent UART Service
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC / Microchip Transparent UART
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Star / Generic POS BLE
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART Service (NUS)
  '0000ae30-0000-1000-8000-00805f9b34fb', // Thermal Mini / Portable Printer Service
  '0000af30-0000-1000-8000-00805f9b34fb', // Alternate Portable Thermal Service
];

interface MinimalBluetoothCharacteristic {
  properties: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
  writeValueWithoutResponse?: (data: Uint8Array) => Promise<void>;
  writeValueWithResponse?: (data: Uint8Array) => Promise<void>;
  writeValue?: (data: Uint8Array) => Promise<void>;
}

interface MinimalBluetoothService {
  getCharacteristics: () => Promise<MinimalBluetoothCharacteristic[]>;
}

interface MinimalBluetoothServer {
  connected: boolean;
  connect: () => Promise<MinimalBluetoothServer>;
  getPrimaryServices: () => Promise<MinimalBluetoothService[]>;
}

interface MinimalBluetoothDevice {
  name?: string;
  gatt?: MinimalBluetoothServer;
  addEventListener?: (event: string, cb: () => void) => void;
}

interface MinimalSerialPort {
  readable: unknown;
  writable: WritableStream<Uint8Array> | null;
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
}

interface NavigatorWithPrinterHardware extends Navigator {
  bluetooth?: {
    requestDevice: (options: {
      acceptAllDevices?: boolean;
      optionalServices?: string[];
    }) => Promise<MinimalBluetoothDevice>;
  };
  serial?: {
    requestPort: () => Promise<MinimalSerialPort>;
  };
}

// Session-cached printer connections so repeat prints work in 1 tap
let cachedBleDevice: MinimalBluetoothDevice | null = null;
let cachedBleCharacteristic: MinimalBluetoothCharacteristic | null = null;
let cachedSerialPort: MinimalSerialPort | null = null;

export interface ThermalPrintCapabilities {
  platform: 'android' | 'ios' | 'desktop';
  isChromiumAndroid: boolean;
  isEmbeddedIframe: boolean;
  supportsWebBluetooth: boolean;
  supportsWebSerial: boolean;
  connectedBleName: string | null;
  hasCachedSerialPort: boolean;
}

export function getThermalPrintCapabilities(): ThermalPrintCapabilities {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const platform: 'android' | 'ios' | 'desktop' = isAndroid
    ? 'android'
    : isIOS
    ? 'ios'
    : 'desktop';

  // Chrome, Edge, Samsung Internet, Opera, Brave, Android WebView all support Chrome intent: URIs
  const isChromiumAndroid =
    isAndroid && !/Firefox|FxiOS/i.test(ua);

  let isEmbeddedIframe = false;
  try {
    isEmbeddedIframe = typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    isEmbeddedIframe = true;
  }

  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as NavigatorWithPrinterHardware)
      : undefined;

  return {
    platform,
    isChromiumAndroid,
    isEmbeddedIframe,
    supportsWebBluetooth: Boolean(nav?.bluetooth?.requestDevice),
    supportsWebSerial: Boolean(nav?.serial?.requestPort),
    connectedBleName: cachedBleDevice?.gatt?.connected
      ? cachedBleDevice.name || 'Bluetooth Printer'
      : null,
    hasCachedSerialPort: Boolean(cachedSerialPort),
  };
}

/**
 * Normalizes receipt text into clean printable ASCII (CP437-safe) so Qplus and
 * other Indian/Chinese ESC/POS thermal printers never print garbled UTF-8 bytes.
 */
export function sanitizeAsciiForThermal(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/₹/g, 'Rs.')
    .replace(/[·•●▪]/g, '-')
    .replace(/[–—━─]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/×/g, 'x')
    .replace(/[^\x0A\x20-\x7E]/g, '');
}

/**
 * Encodes formatted receipt text into a genuine ESC/POS binary command stream:
 * - ESC @ (hardware init & buffer reset — prevents Qplus hangs)
 * - ESC t 0 (PC437 standard ASCII code table)
 * - ESC M 0 (Font A — crisp 12x24 thermal font for 80mm/3-inch & 58mm)
 * - ESC a 0 (left align — preserves exact column padding)
 * - Emphasized (bold + double-height) Cafe Header & bold GRAND TOTAL
 * - Strict CRLF (\r\n) line endings
 * - ESC d 4 (feed 4 lines past tear bar/cutter)
 * - GS V 66 0 (feed & partial auto-cut for 3-inch auto-cutter printers)
 */
export function encodeEscPosReceipt(
  receiptText: string,
  options?: { boldFirstLine?: boolean; autoCut?: boolean }
): Uint8Array {
  const boldFirstLine = options?.boldFirstLine ?? true;
  const autoCut = options?.autoCut ?? true;
  const cleanText = sanitizeAsciiForThermal(receiptText).replace(/\n+$/, '');
  const lines = cleanText.split('\n');

  const out: number[] = [];
  const pushBytes = (...bytes: number[]) => {
    for (const b of bytes) out.push(b);
  };
  const pushAscii = (line: string) => {
    for (let i = 0; i < line.length; i += 1) {
      out.push(line.charCodeAt(i) & 0x7f);
    }
  };

  // Initialize printer + Code Page PC437 + Font A + Left Align + Normal Style
  pushBytes(ESC, 0x40); // ESC @ (Initialize)
  pushBytes(ESC, 0x74, 0x00); // ESC t 0 (PC437)
  pushBytes(ESC, 0x4d, 0x00); // ESC M 0 (Font A)
  pushBytes(ESC, 0x61, 0x00); // ESC a 0 (Left align)
  pushBytes(ESC, 0x21, 0x00); // ESC ! 0 (Normal text)

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    const isHeaderLine = boldFirstLine && index === 0 && trimmed.length > 0;
    const isTotalLine =
      /^(GRAND TOTAL|EXPECTED NET CASH|TOTAL PAID)/i.test(trimmed) ||
      /^PARCEL\s+#?\d+/i.test(trimmed);

    if (isHeaderLine) {
      // Bold + Double-height (preserves exact horizontal column count without wrapping)
      pushBytes(ESC, 0x21, 0x18);
      pushAscii(line);
      pushBytes(CR, LF);
      pushBytes(ESC, 0x21, 0x00);
    } else if (isTotalLine) {
      pushBytes(ESC, 0x45, 0x01); // Bold ON
      pushAscii(line);
      pushBytes(CR, LF);
      pushBytes(ESC, 0x45, 0x00); // Bold OFF
    } else {
      pushAscii(line);
      pushBytes(CR, LF);
    }
  });

  // Feed 4 lines cleanly past the tear bar / cutter blade
  pushBytes(ESC, 0x64, 0x04);

  // Partial auto-cut (GS V 66 0 — supported by 3-inch Qplus auto-cutters, safely ignored by tear-bar printers)
  if (autoCut) {
    pushBytes(GS, 0x56, 0x42, 0x00);
  }

  return new Uint8Array(out);
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let part = '';
    for (let j = 0; j < slice.length; j += 1) {
      part += String.fromCharCode(slice[j]);
    }
    binary += part;
  }
  return btoa(binary);
}

/**
 * Direct `rawbt:base64,...` URI carrying genuine ESC/POS bytes.
 */
export function buildRawBTDirectSchemeUrl(receiptText: string): string {
  const escPosBytes = encodeEscPosReceipt(receiptText);
  return `rawbt:base64,${bytesToBase64(escPosBytes)}`;
}

/**
 * Official Android Chrome Intent URI targeting `ru.a402d.rawbtprinter`.
 * Chrome Android requires this `intent:` format (rather than bare `rawbt:`)
 * to reliably launch RawBT from HTTPS pages and installed PWAs.
 */
export function buildRawBTAndroidIntentUrl(receiptText: string): string {
  const escPosBytes = encodeEscPosReceipt(receiptText);
  const base64 = bytesToBase64(escPosBytes);
  return `intent:base64,${base64}#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;`;
}

/**
 * Returns the optimal RawBT URL for the current browser environment.
 */
export function buildRawBTUrlFromText(receiptText: string): string {
  const caps = getThermalPrintCapabilities();
  if (caps.isChromiumAndroid) {
    return buildRawBTAndroidIntentUrl(receiptText);
  }
  return buildRawBTDirectSchemeUrl(receiptText);
}

export interface RawBTTriggerResult {
  launched: boolean;
  platform: 'android' | 'ios' | 'desktop';
  message: string;
  needsSetupHelp: boolean;
}

/**
 * Triggers RawBT with genuine ESC/POS bytes and detects whether Android
 * actually handed off to the RawBT app (via visibilitychange / blur) so the
 * cashier gets immediate, actionable feedback instead of a silent dead click.
 */
export function triggerRawBTPrint(
  receiptText: string,
  forceDirectScheme = false
): Promise<RawBTTriggerResult> {
  const caps = getThermalPrintCapabilities();

  if (caps.platform === 'desktop') {
    return Promise.resolve({
      launched: false,
      platform: 'desktop',
      needsSetupHelp: true,
      message:
        'RawBT is an Android app and does not run on Windows/Mac browsers. Use "Direct BT / COM" for your paired Qplus 3-inch Bluetooth printer, or "Print (80mm)".',
    });
  }

  if (caps.platform === 'ios') {
    return Promise.resolve({
      launched: false,
      platform: 'ios',
      needsSetupHelp: true,
      message:
        'RawBT is Android-only. On iPhone/iPad, use "Print (80mm)" via AirPrint or open BrewOS on an Android tablet with RawBT.',
    });
  }

  const targetUrl = forceDirectScheme
    ? buildRawBTDirectSchemeUrl(receiptText)
    : buildRawBTUrlFromText(receiptText);

  return new Promise((resolve) => {
    let handoffDetected = false;
    let settled = false;

    const cleanup = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', onBlur);
    };

    const finish = (launched: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (launched) {
        resolve({
          launched: true,
          platform: 'android',
          needsSetupHelp: false,
          message: 'Receipt sent to RawBT Print Service.',
        });
      } else {
        resolve({
          launched: false,
          platform: 'android',
          needsSetupHelp: true,
          message:
            'RawBT did not open automatically. Ensure the RawBT app is installed, your Qplus 3-inch printer is selected inside RawBT → Connection → Bluetooth, or try "Try rawbt:// Link" / "Direct Bluetooth" below.',
        });
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        handoffDetected = true;
        finish(true);
      }
    };

    const onBlur = () => {
      handoffDetected = true;
      finish(true);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', onBlur);

    // Fire the intent inside the user click gesture
    try {
      if (caps.isEmbeddedIframe) {
        const a = document.createElement('a');
        a.href = targetUrl;
        a.target = '_top';
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        window.location.href = targetUrl;
      }
    } catch {
      const a = document.createElement('a');
      a.href = targetUrl;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    // If Android didn't switch to RawBT within 1.4s, surface clear setup/fallback guidance
    window.setTimeout(() => {
      if (!handoffDetected) {
        finish(false);
      }
    }, 1400);
  });
}

async function writeChunkedToBleCharacteristic(
  characteristic: MinimalBluetoothCharacteristic,
  data: Uint8Array
): Promise<void> {
  // Most Qplus / Chinese BLE thermal printers reliably accept 20–100 byte chunks.
  // Start with 80 bytes; if the device rejects MTU size, fall back cleanly to 20 bytes.
  const writeBytes = async (chunk: Uint8Array) => {
    if (
      characteristic.properties.writeWithoutResponse &&
      characteristic.writeValueWithoutResponse
    ) {
      await characteristic.writeValueWithoutResponse(chunk);
    } else if (characteristic.writeValueWithResponse) {
      await characteristic.writeValueWithResponse(chunk);
    } else if (characteristic.writeValue) {
      await characteristic.writeValue(chunk);
    } else {
      throw new Error('Selected Bluetooth characteristic does not support writing.');
    }
  };

  let chunkSize = 80;
  let offset = 0;
  while (offset < data.length) {
    const end = Math.min(offset + chunkSize, data.length);
    const chunk = data.slice(offset, end);
    try {
      await writeBytes(chunk);
      offset = end;
      if (offset < data.length) {
        await new Promise((r) => window.setTimeout(r, 20));
      }
    } catch (err) {
      if (chunkSize > 20) {
        chunkSize = 20;
        continue;
      }
      throw err;
    }
  }
}

/**
 * Direct Web Bluetooth (BLE) ESC/POS printing — works in Chrome on Android,
 * Windows, macOS, and ChromeOS without needing RawBT installed.
 */
export async function printViaDirectBluetooth(
  receiptText: string
): Promise<{ ok: boolean; deviceName?: string; error?: string }> {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as NavigatorWithPrinterHardware)
      : undefined;

  if (!nav?.bluetooth?.requestDevice) {
    return {
      ok: false,
      error:
        'Web Bluetooth is not supported in this browser. Use Google Chrome on Android/Windows/Mac, or print via RawBT / System Print.',
    };
  }

  try {
    const escPosBytes = encodeEscPosReceipt(receiptText);

    if (cachedBleDevice?.gatt?.connected && cachedBleCharacteristic) {
      await writeChunkedToBleCharacteristic(cachedBleCharacteristic, escPosBytes);
      return {
        ok: true,
        deviceName: cachedBleDevice.name || 'Bluetooth Printer',
      };
    }

    const device = await nav.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: THERMAL_BLE_SERVICES,
    });

    if (!device.gatt) {
      return {
        ok: false,
        error:
          'This printer does not expose a BLE print service. If your Qplus 3-inch uses Classic Bluetooth SPP, use RawBT (Android) or Bluetooth COM Port (Windows/Mac).',
      };
    }

    const server = await device.gatt.connect();
    const services = await server.getPrimaryServices();

    let writableChar: MinimalBluetoothCharacteristic | null = null;
    for (const service of services) {
      try {
        const chars = await service.getCharacteristics();
        const preferred =
          chars.find((c) => c.properties.writeWithoutResponse) ||
          chars.find((c) => c.properties.write);
        if (preferred) {
          writableChar = preferred;
          break;
        }
      } catch {
        // Ignore unreadable system services (Battery, Generic Access, etc.)
      }
    }

    if (!writableChar) {
      return {
        ok: false,
        error:
          'Connected to the printer, but no writable BLE print channel was found. Qplus 3-inch Classic Bluetooth printers should be printed via RawBT (Android) or Bluetooth COM Port (Desktop).',
      };
    }

    cachedBleDevice = device;
    cachedBleCharacteristic = writableChar;
    device.addEventListener?.('gattserverdisconnected', () => {
      cachedBleCharacteristic = null;
    });

    await writeChunkedToBleCharacteristic(writableChar, escPosBytes);
    return {
      ok: true,
      deviceName: device.name || 'Bluetooth Printer',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/cancel/i.test(message)) {
      return { ok: false, error: 'Bluetooth printer selection was cancelled.' };
    }
    return {
      ok: false,
      error: `Direct Bluetooth print failed: ${message}`,
    };
  }
}

/**
 * Direct Web Serial ESC/POS printing — ideal for Windows / Mac / ChromeOS
 * where a paired Qplus 3-inch Classic Bluetooth printer appears as a COM port (SPP).
 */
export async function printViaBluetoothSerial(
  receiptText: string
): Promise<{ ok: boolean; error?: string }> {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as NavigatorWithPrinterHardware)
      : undefined;

  if (!nav?.serial?.requestPort) {
    return {
      ok: false,
      error: 'Bluetooth COM Port printing requires Chrome or Edge on Desktop.',
    };
  }

  let port = cachedSerialPort;
  try {
    if (!port) {
      port = await nav.serial.requestPort();
      cachedSerialPort = port;
    }

    if (!port.writable) {
      await port.open({ baudRate: 9600 });
    }

    const escPosBytes = encodeEscPosReceipt(receiptText);
    const writer = port.writable?.getWriter();
    if (!writer) {
      throw new Error('Could not acquire printer COM port writer.');
    }
    try {
      await writer.write(escPosBytes);
    } finally {
      writer.releaseLock();
    }

    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/no port selected|cancel/i.test(message)) {
      return { ok: false, error: 'Printer port selection was cancelled.' };
    }
    // Reset cached port if it disconnected
    cachedSerialPort = null;
    return {
      ok: false,
      error: `Bluetooth COM port print failed: ${message}. Make sure no other app is holding the Qplus COM port open.`,
    };
  }
}

export function resetCachedDirectPrinter(): void {
  cachedBleDevice = null;
  cachedBleCharacteristic = null;
  cachedSerialPort = null;
}

/**
 * Builds a concise 80mm (3-inch) or 58mm (2-inch) printer alignment & cutter test slip.
 */
export function buildTestPrintReceiptText(settings: CafeSettings): string {
  const width = settings.receiptWidth === '80mm' ? 42 : 32;
  const eq = '='.repeat(width);
  const dash = '-'.repeat(width);
  const center = (s: string) => {
    const trimmed = s.slice(0, width);
    const pad = Math.max(0, Math.floor((width - trimmed.length) / 2));
    return ' '.repeat(pad) + trimmed;
  };
  const row = (left: string, right: string) => {
    const maxLeft = Math.max(4, width - right.length - 1);
    const l = left.length > maxLeft ? left.slice(0, maxLeft - 1) + '.' : left;
    const spaces = Math.max(1, width - l.length - right.length);
    return l + ' '.repeat(spaces) + right;
  };
  const nowStr = new Date().toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return [
    center(settings.cafeName.toUpperCase()),
    center('PRINTER TEST SLIP'),
    eq,
    row('Paper Width', settings.receiptWidth === '80mm' ? '80mm (3-inch)' : '58mm (2-inch)'),
    row('Columns', `${width} chars/line`),
    `Time: ${nowStr}`,
    dash,
    row('1x Filter Coffee', 'Rs.120.00'),
    row('1x Masala Chai', 'Rs.80.00'),
    eq,
    row('GRAND TOTAL', 'Rs.200.00'),
    eq,
    center('Qplus / ESC-POS Ready!'),
    center('Powered by BrewOS'),
  ].join('\n');
}
