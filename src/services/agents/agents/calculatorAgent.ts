/**
 * Local Offline Calculator Agent (`local.calculator`).
 *
 * Pure TypeScript tokenizer + Shunting-Yard infix-to-RPN evaluator.
 * - Zero `eval()`, zero `new Function()`, zero dynamic code execution.
 * - Zero network dependency; executes deterministically offline.
 * - Enforces strict length, token, and exponent bounds to prevent DoS.
 */

import type { AgentRegistry } from "../agentRegistry";
import { buildAgentErrorResult } from "../resultFormatter";
import type { AgentDefinition, AgentResult } from "../types";

export const CALCULATOR_AGENT_ID = "local.calculator";
const MAX_EXPRESSION_LENGTH = 500;
const MAX_TOKEN_COUNT = 200;
const MAX_EXPONENT_ABS = 308;

type Token =
  | { type: "number"; value: number }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "%" | "^" | "u-" }
  | { type: "func"; value: SafeFuncName }
  | { type: "lparen" }
  | { type: "rparen" };

type SafeFuncName =
  | "sqrt"
  | "abs"
  | "round"
  | "floor"
  | "ceil"
  | "sin"
  | "cos"
  | "tan"
  | "log"
  | "ln";

const SAFE_FUNCTIONS: Readonly<Record<SafeFuncName, (x: number) => number>> = {
  sqrt: (x) => Math.sqrt(x),
  abs: (x) => Math.abs(x),
  round: (x) => Math.round(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  log: (x) => Math.log10(x),
  ln: (x) => Math.log(x),
};

const SAFE_CONSTANTS: Readonly<Record<string, number>> = {
  pi: Math.PI,
  e: Math.E,
};

function precedence(op: string): number {
  switch (op) {
    case "+":
    case "-":
      return 1;
    case "*":
    case "/":
    case "%":
      return 2;
    case "u-":
      return 3;
    case "^":
      return 4;
    default:
      return 0;
  }
}

function isRightAssociative(op: string): boolean {
  return op === "^" || op === "u-";
}

function tokenizeExpression(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (tokens.length >= MAX_TOKEN_COUNT) {
      throw new Error("Expression exceeds maximum token limit.");
    }

    // Numbers (integers & decimals)
    if (/[0-9.]/.test(ch)) {
      let start = i;
      let dotCount = 0;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        if (expr[i] === ".") dotCount += 1;
        if (dotCount > 1) {
          throw new Error("Invalid numeric literal in expression.");
        }
        i += 1;
      }
      const raw = expr.slice(start, i);
      if (raw === ".") {
        throw new Error("Invalid standalone decimal point.");
      }
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        throw new Error("Numeric literal overflow.");
      }
      tokens.push({ type: "number", value: num });
      continue;
    }

    // Identifiers (safe functions and constants only)
    if (/[a-zA-Z]/.test(ch)) {
      const start = i;
      while (i < expr.length && /[a-zA-Z]/.test(expr[i])) {
        i += 1;
      }
      const ident = expr.slice(start, i).toLowerCase();
      if (ident in SAFE_CONSTANTS) {
        tokens.push({ type: "number", value: SAFE_CONSTANTS[ident] });
      } else if (ident in SAFE_FUNCTIONS) {
        tokens.push({ type: "func", value: ident as SafeFuncName });
      } else {
        throw new Error(`Unsupported identifier "${ident}".`);
      }
      continue;
    }

    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }

    // Supported arithmetic operators
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%" || ch === "^") {
      const prev = tokens[tokens.length - 1];
      const isUnary =
        !prev ||
        prev.type === "op" ||
        prev.type === "lparen" ||
        prev.type === "func";
      if (ch === "-" && isUnary) {
        tokens.push({ type: "op", value: "u-" });
      } else if (ch === "+" && isUnary) {
        // Unary plus is a no-op
      } else {
        tokens.push({ type: "op", value: ch });
      }
      i += 1;
      continue;
    }

    throw new Error(`Unsupported character "${ch}" in expression.`);
  }

  return tokens;
}

function toRpn(tokens: Token[]): Token[] {
  const output: Token[] = [];
  const stack: Token[] = [];

  for (const token of tokens) {
    if (token.type === "number") {
      output.push(token);
      continue;
    }
    if (token.type === "func" || token.type === "lparen") {
      stack.push(token);
      continue;
    }
    if (token.type === "op") {
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.type === "op") {
          const higher = precedence(top.value) > precedence(token.value);
          const equalLeft =
            precedence(top.value) === precedence(token.value) &&
            !isRightAssociative(token.value);
          if (higher || equalLeft) {
            output.push(stack.pop()!);
            continue;
          }
        }
        break;
      }
      stack.push(token);
      continue;
    }
    if (token.type === "rparen") {
      let foundLeft = false;
      while (stack.length > 0) {
        const top = stack.pop()!;
        if (top.type === "lparen") {
          foundLeft = true;
          break;
        }
        output.push(top);
      }
      if (!foundLeft) {
        throw new Error("Mismatched closing parenthesis.");
      }
      if (stack.length > 0 && stack[stack.length - 1].type === "func") {
        output.push(stack.pop()!);
      }
    }
  }

  while (stack.length > 0) {
    const top = stack.pop()!;
    if (top.type === "lparen" || top.type === "rparen") {
      throw new Error("Mismatched opening parenthesis.");
    }
    output.push(top);
  }

  return output;
}

export function formatMathNumber(value: number): string {
  if (Object.is(value, -0)) return "0";
  if (Number.isInteger(value) && Math.abs(value) <= 1e15) {
    return String(value);
  }
  const rounded = Number(value.toPrecision(12));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function evaluateSafeExpression(rawExpression: string): {
  value: number;
  formatted: string;
} {
  const normalized = rawExpression
    .trim()
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-");

  if (!normalized) {
    throw new Error("Expression cannot be empty.");
  }
  if (normalized.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(`Expression exceeds maximum length (${MAX_EXPRESSION_LENGTH}).`);
  }

  const tokens = tokenizeExpression(normalized);
  if (tokens.length === 0) {
    throw new Error("Expression contains no evaluable tokens.");
  }
  const rpn = toRpn(tokens);
  const stack: number[] = [];

  for (const token of rpn) {
    if (token.type === "number") {
      stack.push(token.value);
      continue;
    }
    if (token.type === "op") {
      if (token.value === "u-") {
        if (stack.length < 1) throw new Error("Invalid unary minus syntax.");
        stack.push(-stack.pop()!);
        continue;
      }
      if (stack.length < 2) {
        throw new Error(`Invalid syntax for operator "${token.value}".`);
      }
      const b = stack.pop()!;
      const a = stack.pop()!;
      let res: number;
      switch (token.value) {
        case "+":
          res = a + b;
          break;
        case "-":
          res = a - b;
          break;
        case "*":
          res = a * b;
          break;
        case "/":
          if (b === 0) throw new Error("Division by zero is not defined.");
          res = a / b;
          break;
        case "%":
          if (b === 0) throw new Error("Modulo by zero is not defined.");
          res = a % b;
          break;
        case "^":
          if (Math.abs(b) > MAX_EXPONENT_ABS) {
            throw new Error("Exponent exceeds safe numeric bounds.");
          }
          res = Math.pow(a, b);
          break;
      }
      if (!Number.isFinite(res)) {
        throw new Error("Result overflowed finite numeric bounds.");
      }
      stack.push(res);
      continue;
    }
    if (token.type === "func") {
      if (stack.length < 1) {
        throw new Error(`Function "${token.value}" requires an argument.`);
      }
      const arg = stack.pop()!;
      if (token.value === "sqrt" && arg < 0) {
        throw new Error("Square root of a negative number is not real.");
      }
      if ((token.value === "log" || token.value === "ln") && arg <= 0) {
        throw new Error("Logarithm input must be greater than zero.");
      }
      const res = SAFE_FUNCTIONS[token.value](arg);
      if (!Number.isFinite(res)) {
        throw new Error("Result overflowed finite numeric bounds.");
      }
      stack.push(res);
    }
  }

  if (stack.length !== 1) {
    throw new Error("Invalid expression syntax.");
  }

  const value = stack[0];
  return { value, formatted: formatMathNumber(value) };
}

export function createCalculatorAgentDefinition(): AgentDefinition {
  return {
    metadata: {
      id: CALCULATOR_AGENT_ID,
      name: "Local Calculator",
      version: "1.0.0",
      description:
        "Evaluates arithmetic and safe scientific math expressions offline using a deterministic parser.",
      capabilities: ["arithmetic", "scientific_math", "calculator"],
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
        expression: {
          type: "string",
          required: true,
          minLength: 1,
          maxLength: MAX_EXPRESSION_LENGTH,
          description: "Mathematical expression using numbers, +, -, *, /, %, ^, (), pi, e, and basic math functions.",
        },
      },
    },
    outputSchema: { kind: "calculator", version: 1 },
    config: {
      enabled: true,
      timeoutMs: 500,
      maxRetries: 0,
      cache: { enabled: false, ttlMs: 0 },
    },
    async execute(input): Promise<AgentResult> {
      const start = Date.now();
      const expression = String(input.expression ?? "").trim();
      try {
        const { value, formatted } = evaluateSafeExpression(expression);
        return {
          ok: true,
          agentId: CALCULATOR_AGENT_ID,
          status: "succeeded",
          kind: "calculator",
          summaryText: `${expression} = **${formatted}**`,
          data: {
            expression,
            result: value,
            formattedResult: formatted,
          },
          untrustedExternalContent: false,
          latencyMs: Date.now() - start,
        };
      } catch (err) {
        return buildAgentErrorResult({
          agentId: CALCULATOR_AGENT_ID,
          status: "failed",
          code: "invalid_input",
          userMessage:
            err instanceof Error ? err.message : "Could not evaluate expression.",
          retryable: false,
          latencyMs: Date.now() - start,
        });
      }
    },
  };
}

export function registerCalculatorAgent(registry: AgentRegistry): void {
  registry.register(createCalculatorAgentDefinition());
}
