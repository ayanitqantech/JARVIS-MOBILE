/**
 * Dependency-free strict runtime parameter validator for Agent inputs.
 *
 * Security invariants:
 * - Rejects `__proto__`, `constructor`, and `prototype` keys at every nesting depth.
 * - Rejects unknown properties (`additionalProperties: false`).
 * - Never silently coerces invalid types.
 * - Never executes input as code.
 * - Bounds recursion depth to prevent stack-exhaustion payloads.
 */

import type {
  AgentFieldSchema,
  AgentInputSchema,
  AgentValidationIssue,
  AgentValidationResult,
} from "./types";

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_VALIDATION_DEPTH = 8;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function getAllOwnStringKeys(obj: Record<string, unknown>): string[] {
  // Include non-enumerable own string keys so defined `__proto__` properties are caught too.
  return Object.getOwnPropertyNames(obj);
}

function joinPath(base: string, key: string | number): string {
  if (typeof key === "number") return `${base}[${key}]`;
  return base ? `${base}.${key}` : key;
}

function validateValue(
  value: unknown,
  schema: AgentFieldSchema,
  path: string,
  depth: number,
  issues: AgentValidationIssue[]
): unknown {
  if (depth > MAX_VALIDATION_DEPTH) {
    issues.push({
      path,
      code: "max_depth_exceeded",
      message: `Input exceeds maximum nesting depth of ${MAX_VALIDATION_DEPTH}.`,
    });
    return undefined;
  }

  switch (schema.type) {
    case "string": {
      if (typeof value !== "string") {
        issues.push({
          path,
          code: "invalid_type",
          message: `Expected a string at "${path}".`,
        });
        return undefined;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        issues.push({
          path,
          code: "invalid_length",
          message: `String at "${path}" must be at least ${schema.minLength} characters long.`,
        });
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        issues.push({
          path,
          code: "invalid_length",
          message: `String at "${path}" must be at most ${schema.maxLength} characters long.`,
        });
      }
      if (schema.enum && !schema.enum.includes(value)) {
        issues.push({
          path,
          code: "invalid_enum",
          message: `String at "${path}" must be one of the allowed values.`,
        });
      }
      if (schema.pattern) {
        // Reset lastIndex defensively in case caller provided a global/sticky regex.
        schema.pattern.lastIndex = 0;
        if (!schema.pattern.test(value)) {
          issues.push({
            path,
            code: "invalid_pattern",
            message: `String at "${path}" does not match the required format.`,
          });
        }
      }
      return value;
    }

    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({
          path,
          code: "invalid_type",
          message: `Expected a finite number at "${path}".`,
        });
        return undefined;
      }
      if (schema.integer && !Number.isInteger(value)) {
        issues.push({
          path,
          code: "invalid_type",
          message: `Expected an integer at "${path}".`,
        });
      }
      if (schema.min !== undefined && value < schema.min) {
        issues.push({
          path,
          code: "out_of_range",
          message: `Number at "${path}" must be >= ${schema.min}.`,
        });
      }
      if (schema.max !== undefined && value > schema.max) {
        issues.push({
          path,
          code: "out_of_range",
          message: `Number at "${path}" must be <= ${schema.max}.`,
        });
      }
      if (schema.enum && !schema.enum.includes(value)) {
        issues.push({
          path,
          code: "invalid_enum",
          message: `Number at "${path}" must be one of the allowed values.`,
        });
      }
      return value;
    }

    case "boolean": {
      if (typeof value !== "boolean") {
        issues.push({
          path,
          code: "invalid_type",
          message: `Expected a boolean at "${path}".`,
        });
        return undefined;
      }
      if (schema.enum && !schema.enum.includes(value)) {
        issues.push({
          path,
          code: "invalid_enum",
          message: `Boolean at "${path}" must be one of the allowed values.`,
        });
      }
      return value;
    }

    case "array": {
      if (!Array.isArray(value)) {
        issues.push({
          path,
          code: "invalid_type",
          message: `Expected an array at "${path}".`,
        });
        return undefined;
      }
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        issues.push({
          path,
          code: "invalid_length",
          message: `Array at "${path}" must contain at least ${schema.minItems} items.`,
        });
      }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        issues.push({
          path,
          code: "invalid_length",
          message: `Array at "${path}" must contain at most ${schema.maxItems} items.`,
        });
      }
      const validatedItems: unknown[] = [];
      for (let i = 0; i < value.length; i += 1) {
        validatedItems.push(
          validateValue(value[i], schema.items, joinPath(path, i), depth + 1, issues)
        );
      }
      return validatedItems;
    }

    case "object": {
      if (!isPlainObject(value)) {
        issues.push({
          path,
          code: "invalid_type",
          message: `Expected a plain object at "${path}".`,
        });
        return undefined;
      }
      return validateObjectFields(value, schema.properties, path, depth + 1, issues);
    }

    default: {
      issues.push({
        path,
        code: "invalid_schema",
        message: `Unsupported schema type at "${path}".`,
      });
      return undefined;
    }
  }
}

function validateObjectFields(
  input: Record<string, unknown>,
  properties: Record<string, AgentFieldSchema>,
  basePath: string,
  depth: number,
  issues: AgentValidationIssue[]
): Record<string, unknown> {
  if (depth > MAX_VALIDATION_DEPTH) {
    issues.push({
      path: basePath || "<root>",
      code: "max_depth_exceeded",
      message: `Input exceeds maximum nesting depth of ${MAX_VALIDATION_DEPTH}.`,
    });
    return {};
  }

  // Catch forbidden keys on the schema itself defensively.
  const ownKeys = getAllOwnStringKeys(input);
  for (const key of ownKeys) {
    const fieldPath = joinPath(basePath, key);
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push({
        path: fieldPath,
        code: "forbidden_key",
        message: `Forbidden property "${key}" is not allowed.`,
      });
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(properties, key)) {
      issues.push({
        path: fieldPath,
        code: "unknown_property",
        message: `Unknown property "${key}" is not allowed.`,
      });
    }
  }

  const output: Record<string, unknown> = {};
  for (const key of Object.keys(properties)) {
    const fieldPath = joinPath(basePath, key);
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push({
        path: fieldPath,
        code: "invalid_schema",
        message: `Schema cannot declare forbidden property "${key}".`,
      });
      continue;
    }
    const fieldSchema = properties[key];
    const hasProp = Object.prototype.hasOwnProperty.call(input, key);
    const fieldValue = hasProp ? input[key] : undefined;

    if (!hasProp || fieldValue === undefined) {
      if (fieldSchema.required) {
        issues.push({
          path: fieldPath,
          code: "missing_required",
          message: `Required property "${fieldPath}" is missing.`,
        });
      }
      continue;
    }

    output[key] = validateValue(fieldValue, fieldSchema, fieldPath, depth, issues);
  }

  return output;
}

export function validateAgentParameters<
  T extends Record<string, unknown> = Record<string, unknown>,
>(input: unknown, schema: AgentInputSchema): AgentValidationResult<T> {
  if (
    !schema ||
    typeof schema !== "object" ||
    schema.type !== "object" ||
    schema.additionalProperties !== false ||
    !isPlainObject(schema.properties)
  ) {
    return {
      ok: false,
      issues: Object.freeze([
        {
          path: "<schema>",
          code: "invalid_schema",
          message: "Agent input schema must be an object schema with additionalProperties: false.",
        },
      ]),
    };
  }

  if (!isPlainObject(input)) {
    return {
      ok: false,
      issues: Object.freeze([
        {
          path: "<root>",
          code: "invalid_root",
          message: "Agent parameters must be a plain object.",
        },
      ]),
    };
  }

  const issues: AgentValidationIssue[] = [];
  const validated = validateObjectFields(input, schema.properties, "", 0, issues);

  if (issues.length > 0) {
    return {
      ok: false,
      issues: Object.freeze(issues),
    };
  }

  return {
    ok: true,
    value: validated as T,
  };
}
