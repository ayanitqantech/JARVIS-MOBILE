import { transform as lightningTransform } from "lightningcss";
import postcss from "postcss";

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function resolveCssVariables(
  value: string,
  variables: Map<string, string>,
  depth = 0
): string {
  if (depth > 4 || !value.includes("var(")) {
    return value;
  }

  let output = "";
  let i = 0;

  while (i < value.length) {
    if (value.startsWith("var(", i)) {
      const start = i + 4;
      let parenDepth = 1;
      let end = start;
      while (end < value.length && parenDepth > 0) {
        if (value[end] === "(") parenDepth += 1;
        else if (value[end] === ")") parenDepth -= 1;
        end += 1;
      }
      if (parenDepth === 0) {
        const inner = value.slice(start, end - 1);
        const commaIdx = inner.indexOf(",");
        const varName = (
          commaIdx >= 0 ? inner.slice(0, commaIdx) : inner
        ).trim();
        const fallback =
          commaIdx >= 0 ? inner.slice(commaIdx + 1).trim() : undefined;

        const mapped = variables.get(varName);
        if (mapped) {
          output += resolveCssVariables(mapped, variables, depth + 1);
        } else if (fallback) {
          output += resolveCssVariables(fallback, variables, depth + 1);
        } else {
          output += value.slice(i, end);
        }
        i = end;
        continue;
      }
    }

    output += value[i];
    i += 1;
  }

  return output;
}

function hexAlphaToRgba(cssValue: string): string {
  return cssValue.replace(
    /#([0-9a-fA-F]{4}|[0-9a-fA-F]{8})\b/g,
    (full, hex: string) => {
      let rHex: string;
      let gHex: string;
      let bHex: string;
      let aHex: string;

      if (hex.length === 4) {
        rHex = hex[0] + hex[0];
        gHex = hex[1] + hex[1];
        bHex = hex[2] + hex[2];
        aHex = hex[3] + hex[3];
      } else if (hex.length === 8) {
        rHex = hex.slice(0, 2);
        gHex = hex.slice(2, 4);
        bHex = hex.slice(4, 6);
        aHex = hex.slice(6, 8);
      } else {
        return full;
      }

      const r = Number.parseInt(rHex, 16);
      const g = Number.parseInt(gHex, 16);
      const b = Number.parseInt(bHex, 16);
      const a = Math.round((Number.parseInt(aHex, 16) / 255) * 1000) / 1000;

      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
  );
}

function lowerColorMixToSrgb(prop: string, resolvedValue: string): string | null {
  try {
    const transformed = lightningTransform({
      filename: "safari15-fallback.css",
      code: TEXT_ENCODER.encode(`.j{${prop}:${resolvedValue}}`),
      targets: {
        // Target Chrome 80 so LightningCSS lowers color-mix/oklab/oklch to sRGB hex/rgba
        chrome: 80 << 16,
      },
      minify: false,
    });

    const cssOut = TEXT_DECODER.decode(transformed.code);
    const parsedOut = postcss.parse(cssOut);
    const candidates: string[] = [];

    parsedOut.walkDecls(prop, (d) => {
      candidates.push(d.value.trim());
    });

    const srgbCandidate = candidates.find(
      (candidate) =>
        candidate.length > 0 &&
        !/\b(?:color-mix|oklab|oklch|lab|lch|color)\(/i.test(candidate)
    );

    if (!srgbCandidate) {
      return null;
    }

    return hexAlphaToRgba(srgbCandidate);
  } catch {
    return null;
  }
}

function isInsideColorMixSupports(node: postcss.ChildNode): boolean {
  let parent: postcss.Node | undefined = node.parent;
  while (parent) {
    if (parent.type === "atrule") {
      const atRule = parent as postcss.AtRule;
      if (
        atRule.name.toLowerCase() === "supports" &&
        atRule.params.includes("color-mix(")
      ) {
        return true;
      }
    }
    parent = parent.parent;
  }
  return false;
}

/**
 * Adds sRGB rgba()/hex fallback declarations immediately before Tailwind v4
 * `color-mix(...)` declarations so Safari 15.8.x (iPhone 7 Plus) renders
 * translucent surfaces, borders, and highlights accurately without dropping rules.
 */
export function addSafari15ColorMixFallbacks(css: string): string {
  if (!css.includes("color-mix(")) {
    return css;
  }

  const root = postcss.parse(css);
  const variables = new Map<string, string>();

  root.walkRules((rule) => {
    const selector = rule.selector ?? "";
    if (!selector.includes(":root") && !selector.includes(":host")) {
      return;
    }
    rule.walkDecls((decl) => {
      if (decl.prop.startsWith("--") && decl.value) {
        variables.set(decl.prop, decl.value.trim());
      }
    });
  });

  root.walkDecls((decl) => {
    if (decl.prop.startsWith("--") || !decl.value.includes("color-mix(")) {
      return;
    }
    if (isInsideColorMixSupports(decl)) {
      return;
    }

    const resolved = resolveCssVariables(decl.value, variables);
    if (
      resolved.includes("var(") ||
      /\bcurrentcolor\b/i.test(resolved) ||
      resolved.includes("color-mix(") === false
    ) {
      return;
    }

    const fallbackValue = lowerColorMixToSrgb(decl.prop, resolved);
    if (!fallbackValue || fallbackValue === decl.value) {
      return;
    }

    const prev = decl.prev();
    if (
      prev &&
      prev.type === "decl" &&
      prev.prop === decl.prop &&
      prev.value.trim() === fallbackValue
    ) {
      return;
    }

    decl.cloneBefore({ value: fallbackValue });
  });

  return root.toString();
}
