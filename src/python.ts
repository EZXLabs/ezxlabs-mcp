/**
 * Formatting that reads the way the Python version of this server wrote it.
 *
 * Messages and results quote values with `repr()`, round with format specs
 * and test values for truthiness; these helpers reproduce exactly that.
 *
 * @module
 */

/** Render a value like Python's `repr()` for the strings, numbers and booleans in messages. */
export function pyRepr(value: unknown): string {
  if (typeof value === "string") {
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
    const escaped = value.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`);
    return `${quote}${escaped}${quote}`;
  }
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value === null || value === undefined) return "None";
  return String(value);
}

/**
 * Format a number with fixed decimals like Python's `f"{x:.2f}"`.
 *
 * Python rounds the exact binary value half to even, so `1.125` becomes
 * `1.12`; `toFixed` rounds the same tie up. Doubles below 1e21 have an exact
 * decimal expansion of at most 100 fractional digits for the magnitudes used
 * here, which `toFixed(100)` returns, and the rounding is done on that.
 */
export function pythonFixed(value: number, digits: number): string {
  if (!Number.isFinite(value) || Math.abs(value) >= 1e21) return value.toFixed(digits);
  const negative = value < 0;
  const [whole = "0", fraction = ""] = Math.abs(value).toFixed(100).split(".");
  const kept = `${whole}${fraction.slice(0, digits)}`;
  const next = fraction.charAt(digits);
  const tail = fraction.slice(digits + 1);
  const lastKept = Number(kept.charAt(kept.length - 1));
  const roundUp = next > "5" || (next === "5" && (/[1-9]/.test(tail) || lastKept % 2 === 1));
  const digitsOut = roundUp ? incrementDigits(kept) : kept;
  const integerPart = digitsOut.slice(0, digitsOut.length - digits) || "0";
  const decimals = digits > 0 ? `.${digitsOut.slice(digitsOut.length - digits)}` : "";
  const text = `${integerPart}${decimals}`;
  return negative && /[1-9]/.test(text) ? `-${text}` : text;
}

/** Add one to a string of decimal digits. */
function incrementDigits(digits: string): string {
  const chars = digits.split("");
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    if (chars[index] === "9") {
      chars[index] = "0";
    } else {
      chars[index] = String(Number(chars[index]) + 1);
      return chars.join("");
    }
  }
  return `1${chars.join("")}`;
}

/** Python truthiness: false for `None`, `False`, zero and empty strings, lists and dicts. */
export function pythonTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") {
    return false;
  }
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}
