/**
 * Local Offline Unit Converter Agent (`local.unit_converter`).
 *
 * Uses canonical SI base unit factors (plus affine transforms for temperature).
 * Zero network dependency, deterministic precision formatting, explicit
 * cross-category rejection.
 */

import type { AgentRegistry } from "../agentRegistry";
import { buildAgentErrorResult } from "../resultFormatter";
import type { AgentDefinition, AgentResult } from "../types";
import { formatMathNumber } from "./calculatorAgent";

export const UNIT_CONVERTER_AGENT_ID = "local.unit_converter";

type UnitCategory =
  | "length"
  | "mass"
  | "temperature"
  | "volume"
  | "area"
  | "speed"
  | "time"
  | "data_decimal"
  | "data_binary";

interface LinearUnitSpec {
  category: Exclude<UnitCategory, "temperature">;
  canonical: string;
  toBase: number;
}

const LINEAR_UNITS: Readonly<Record<string, LinearUnitSpec>> = {
  // Length (base: meter)
  mm: { category: "length", canonical: "mm", toBase: 0.001 },
  millimeter: { category: "length", canonical: "mm", toBase: 0.001 },
  millimeters: { category: "length", canonical: "mm", toBase: 0.001 },
  cm: { category: "length", canonical: "cm", toBase: 0.01 },
  centimeter: { category: "length", canonical: "cm", toBase: 0.01 },
  centimeters: { category: "length", canonical: "cm", toBase: 0.01 },
  m: { category: "length", canonical: "m", toBase: 1 },
  meter: { category: "length", canonical: "m", toBase: 1 },
  meters: { category: "length", canonical: "m", toBase: 1 },
  km: { category: "length", canonical: "km", toBase: 1000 },
  kilometer: { category: "length", canonical: "km", toBase: 1000 },
  kilometers: { category: "length", canonical: "km", toBase: 1000 },
  in: { category: "length", canonical: "in", toBase: 0.0254 },
  inch: { category: "length", canonical: "in", toBase: 0.0254 },
  inches: { category: "length", canonical: "in", toBase: 0.0254 },
  ft: { category: "length", canonical: "ft", toBase: 0.3048 },
  foot: { category: "length", canonical: "ft", toBase: 0.3048 },
  feet: { category: "length", canonical: "ft", toBase: 0.3048 },
  yd: { category: "length", canonical: "yd", toBase: 0.9144 },
  yard: { category: "length", canonical: "yd", toBase: 0.9144 },
  yards: { category: "length", canonical: "yd", toBase: 0.9144 },
  mi: { category: "length", canonical: "mi", toBase: 1609.344 },
  mile: { category: "length", canonical: "mi", toBase: 1609.344 },
  miles: { category: "length", canonical: "mi", toBase: 1609.344 },

  // Mass (base: kilogram)
  mg: { category: "mass", canonical: "mg", toBase: 1e-6 },
  g: { category: "mass", canonical: "g", toBase: 0.001 },
  gram: { category: "mass", canonical: "g", toBase: 0.001 },
  grams: { category: "mass", canonical: "g", toBase: 0.001 },
  kg: { category: "mass", canonical: "kg", toBase: 1 },
  kilogram: { category: "mass", canonical: "kg", toBase: 1 },
  kilograms: { category: "mass", canonical: "kg", toBase: 1 },
  oz: { category: "mass", canonical: "oz", toBase: 0.028349523125 },
  ounce: { category: "mass", canonical: "oz", toBase: 0.028349523125 },
  ounces: { category: "mass", canonical: "oz", toBase: 0.028349523125 },
  lb: { category: "mass", canonical: "lb", toBase: 0.45359237 },
  lbs: { category: "mass", canonical: "lb", toBase: 0.45359237 },
  pound: { category: "mass", canonical: "lb", toBase: 0.45359237 },
  pounds: { category: "mass", canonical: "lb", toBase: 0.45359237 },
  tonne: { category: "mass", canonical: "t", toBase: 1000 },
  tonnes: { category: "mass", canonical: "t", toBase: 1000 },
  t: { category: "mass", canonical: "t", toBase: 1000 },

  // Volume (base: liter)
  ml: { category: "volume", canonical: "mL", toBase: 0.001 },
  l: { category: "volume", canonical: "L", toBase: 1 },
  liter: { category: "volume", canonical: "L", toBase: 1 },
  liters: { category: "volume", canonical: "L", toBase: 1 },
  litre: { category: "volume", canonical: "L", toBase: 1 },
  litres: { category: "volume", canonical: "L", toBase: 1 },
  gal: { category: "volume", canonical: "gal", toBase: 3.785411784 },
  gallon: { category: "volume", canonical: "gal", toBase: 3.785411784 },
  gallons: { category: "volume", canonical: "gal", toBase: 3.785411784 },

  // Area (base: m2)
  m2: { category: "area", canonical: "m²", toBase: 1 },
  sqm: { category: "area", canonical: "m²", toBase: 1 },
  km2: { category: "area", canonical: "km²", toBase: 1e6 },
  sqkm: { category: "area", canonical: "km²", toBase: 1e6 },
  ft2: { category: "area", canonical: "ft²", toBase: 0.09290304 },
  sqft: { category: "area", canonical: "ft²", toBase: 0.09290304 },
  acre: { category: "area", canonical: "acre", toBase: 4046.8564224 },
  acres: { category: "area", canonical: "acre", toBase: 4046.8564224 },

  // Speed (base: m/s)
  "m/s": { category: "speed", canonical: "m/s", toBase: 1 },
  "km/h": { category: "speed", canonical: "km/h", toBase: 1 / 3.6 },
  kph: { category: "speed", canonical: "km/h", toBase: 1 / 3.6 },
  mph: { category: "speed", canonical: "mph", toBase: 0.44704 },
  knot: { category: "speed", canonical: "kn", toBase: 0.5144444444444445 },
  knots: { category: "speed", canonical: "kn", toBase: 0.5144444444444445 },
  kn: { category: "speed", canonical: "kn", toBase: 0.5144444444444445 },

  // Time (base: second)
  ms: { category: "time", canonical: "ms", toBase: 0.001 },
  s: { category: "time", canonical: "s", toBase: 1 },
  sec: { category: "time", canonical: "s", toBase: 1 },
  second: { category: "time", canonical: "s", toBase: 1 },
  seconds: { category: "time", canonical: "s", toBase: 1 },
  min: { category: "time", canonical: "min", toBase: 60 },
  minute: { category: "time", canonical: "min", toBase: 60 },
  minutes: { category: "time", canonical: "min", toBase: 60 },
  h: { category: "time", canonical: "h", toBase: 3600 },
  hr: { category: "time", canonical: "h", toBase: 3600 },
  hour: { category: "time", canonical: "h", toBase: 3600 },
  hours: { category: "time", canonical: "h", toBase: 3600 },
  day: { category: "time", canonical: "day", toBase: 86400 },
  days: { category: "time", canonical: "day", toBase: 86400 },

  // Data storage — Decimal SI (base: byte)
  b: { category: "data_decimal", canonical: "B", toBase: 1 },
  byte: { category: "data_decimal", canonical: "B", toBase: 1 },
  bytes: { category: "data_decimal", canonical: "B", toBase: 1 },
  kb: { category: "data_decimal", canonical: "KB", toBase: 1e3 },
  mb: { category: "data_decimal", canonical: "MB", toBase: 1e6 },
  gb: { category: "data_decimal", canonical: "GB", toBase: 1e9 },
  tb: { category: "data_decimal", canonical: "TB", toBase: 1e12 },

  // Data storage — Binary IEC (base: byte)
  kib: { category: "data_binary", canonical: "KiB", toBase: 1024 },
  mib: { category: "data_binary", canonical: "MiB", toBase: 1024 ** 2 },
  gib: { category: "data_binary", canonical: "GiB", toBase: 1024 ** 3 },
  tib: { category: "data_binary", canonical: "TiB", toBase: 1024 ** 4 },
};

function normalizeTempUnit(raw: string): "C" | "F" | "K" | null {
  const clean = raw.trim().toLowerCase().replace(/^°/, "").replace(/^deg\s*/, "");
  if (clean === "c" || clean === "celsius") return "C";
  if (clean === "f" || clean === "fahrenheit") return "F";
  if (clean === "k" || clean === "kelvin") return "K";
  return null;
}

export function convertUnitValue(
  value: number,
  fromRaw: string,
  toRaw: string
): {
  category: UnitCategory;
  inputValue: number;
  fromUnit: string;
  toUnit: string;
  result: number;
  formattedResult: string;
} {
  if (!Number.isFinite(value)) {
    throw new Error("Input value must be a finite number.");
  }

  const fromTemp = normalizeTempUnit(fromRaw);
  const toTemp = normalizeTempUnit(toRaw);
  if (fromTemp || toTemp) {
    if (!fromTemp || !toTemp) {
      throw new Error(
        `Incompatible unit conversion between "${fromRaw}" and "${toRaw}".`
      );
    }
    const kelvin =
      fromTemp === "K"
        ? value
        : fromTemp === "C"
          ? value + 273.15
          : (value - 32) * (5 / 9) + 273.15;
    if (kelvin < 0) {
      throw new Error("Temperature cannot be below absolute zero (0 K).");
    }
    const result =
      toTemp === "K"
        ? kelvin
        : toTemp === "C"
          ? kelvin - 273.15
          : (kelvin - 273.15) * (9 / 5) + 32;
    return {
      category: "temperature",
      inputValue: value,
      fromUnit: fromTemp === "K" ? "K" : `°${fromTemp}`,
      toUnit: toTemp === "K" ? "K" : `°${toTemp}`,
      result,
      formattedResult: formatMathNumber(result),
    };
  }

  const fromKey = fromRaw.trim().toLowerCase();
  const toKey = toRaw.trim().toLowerCase();
  const fromSpec = LINEAR_UNITS[fromKey];
  const toSpec = LINEAR_UNITS[toKey];

  if (!fromSpec) {
    throw new Error(`Unsupported source unit "${fromRaw}".`);
  }
  if (!toSpec) {
    throw new Error(`Unsupported target unit "${toRaw}".`);
  }
  if (fromSpec.category !== toSpec.category) {
    const isDataCross =
      (fromSpec.category === "data_decimal" && toSpec.category === "data_binary") ||
      (fromSpec.category === "data_binary" && toSpec.category === "data_decimal");
    if (!isDataCross) {
      throw new Error(
        `Cannot convert ${fromSpec.category} (${fromSpec.canonical}) to ${toSpec.category} (${toSpec.canonical}).`
      );
    }
  }

  const baseValue = value * fromSpec.toBase;
  const result = baseValue / toSpec.toBase;
  if (!Number.isFinite(result)) {
    throw new Error("Conversion result overflowed finite numeric bounds.");
  }

  return {
    category: fromSpec.category,
    inputValue: value,
    fromUnit: fromSpec.canonical,
    toUnit: toSpec.canonical,
    result,
    formattedResult: formatMathNumber(result),
  };
}

export function createUnitConverterAgentDefinition(): AgentDefinition {
  return {
    metadata: {
      id: UNIT_CONVERTER_AGENT_ID,
      name: "Local Unit Converter",
      version: "1.0.0",
      description:
        "Converts length, mass, temperature, volume, area, speed, time, and data storage units offline.",
      capabilities: ["unit_conversion", "unit_converter"],
      requiresNetwork: false,
    },
    permissionPolicy: {
      permissions: ["none"],
      requiresConfirmation: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        value: {
          type: "number",
          required: true,
          min: -1e15,
          max: 1e15,
          description: "Numeric value to convert.",
        },
        from: {
          type: "string",
          required: true,
          minLength: 1,
          maxLength: 32,
          description: "Source unit symbol or name (e.g. km, lb, C, GB).",
        },
        to: {
          type: "string",
          required: true,
          minLength: 1,
          maxLength: 32,
          description: "Target unit symbol or name (e.g. mi, kg, F, GiB).",
        },
      },
    },
    outputSchema: { kind: "unit_converter", version: 1 },
    config: {
      enabled: true,
      timeoutMs: 500,
      maxRetries: 0,
      cache: { enabled: false, ttlMs: 0 },
    },
    async execute(input): Promise<AgentResult> {
      const start = Date.now();
      try {
        const converted = convertUnitValue(
          Number(input.value),
          String(input.from ?? ""),
          String(input.to ?? "")
        );
        return {
          ok: true,
          agentId: UNIT_CONVERTER_AGENT_ID,
          status: "succeeded",
          kind: "unit_converter",
          summaryText: `${formatMathNumber(converted.inputValue)} ${converted.fromUnit} = **${converted.formattedResult} ${converted.toUnit}**`,
          data: converted,
          untrustedExternalContent: false,
          latencyMs: Date.now() - start,
        };
      } catch (err) {
        return buildAgentErrorResult({
          agentId: UNIT_CONVERTER_AGENT_ID,
          status: "failed",
          code: "invalid_input",
          userMessage:
            err instanceof Error ? err.message : "Unit conversion failed.",
          retryable: false,
          latencyMs: Date.now() - start,
        });
      }
    },
  };
}

export function registerUnitConverterAgent(registry: AgentRegistry): void {
  registry.register(createUnitConverterAgentDefinition());
}
