/** JSON.parse otherwise silently drops duplicate keys, which is unacceptable
 * when retiring the only legacy credential copy after a supposedly lossless import. */
export function parseStrictSocialJson(text: string): unknown {
  const result: unknown = JSON.parse(text); let index = 0;
  const whitespace = () => { while (/\s/u.test(text[index] || "") && index < text.length) index++; };
  function string() { const start = index++; while (index < text.length) { const char = text[index++]!; if (char === "\\") index++; else if (char === '"') return JSON.parse(text.slice(start, index)) as string; } throw Error("invalid_json"); }
  function value(depth: number) {
    if (depth > 32) throw Error("json_depth"); whitespace(); const char = text[index];
    if (char === "{") { index++; whitespace(); const keys = new Set<string>(); if (text[index] === "}") { index++; return; }
      while (true) { whitespace(); const key = string(); if (keys.has(key) || key === "__proto__") throw Error("duplicate_or_unsafe_json_key"); keys.add(key); whitespace(); index++; value(depth + 1); whitespace(); if (text[index++] === "}") return; }
    }
    if (char === "[") { index++; whitespace(); if (text[index] === "]") { index++; return; } while (true) { value(depth + 1); whitespace(); if (text[index++] === "]") return; } }
    if (char === '"') { string(); return; }
    while (index < text.length && !/[\s,\]}]/u.test(text[index]!)) index++;
  }
  value(0); whitespace(); if (index !== text.length) throw Error("invalid_json"); return result;
}
