/**
 * R1430: under 1024px the phone glass rules (app/globals.css, .gseg) recolour a segmented control's chosen button to the
 * foreground colour unless its sliding pill carries `gseg-pane`. The two launch-mode pills in Create had no class, so the
 * chosen label was painted the same colour as the pill under it ("Schedule it" went blank on phones).
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/** Index just past the `>` that ends the tag opening at `i`, skipping `>` inside {...} and quotes; and whether it is `/>`. */
function tagEnd(s: string, i: number): { end: number; self: boolean } {
  let depth = 0;
  let quote: string | null = null;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (quote) {
      if (c === "\\") j++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return { end: j + 1, self: s[j - 1] === "/" };
  }
  return { end: s.length, self: true };
}

/** The opening tag of every element with a `layoutId` inside a `gseg` element. */
export function gsegPills(s: string): string[] {
  const out: string[] = [];
  const open = /<([A-Za-z][\w.]*)(?=[\s>])/g;
  for (let m; (m = open.exec(s)); ) {
    const name = m[1];
    const { end, self } = tagEnd(s, m.index);
    if (self || !/className=[^>]*?(?<![\w-])gseg(?![\w-])/.test(s.slice(m.index, end))) continue;
    let depth = 1;
    let k = end;
    const same = new RegExp(`<${name.replace(".", "\\.")}(?=[\\s>])|</${name.replace(".", "\\.")}\\s*>`, "g");
    same.lastIndex = end;
    for (let n; depth && (n = same.exec(s)); ) {
      if (n[0].startsWith("</")) depth--;
      else if (!tagEnd(s, n.index).self) depth++;
      k = same.lastIndex;
    }
    const body = s.slice(end, k);
    for (let at = body.indexOf("layoutId="); at >= 0; at = body.indexOf("layoutId=", at + 1)) {
      const start = body.lastIndexOf("<", at);
      out.push(body.slice(start, tagEnd(body, start).end).replace(/\s+/g, " "));
    }
  }
  return out;
}

export const panelessPills = (s: string) => gsegPills(s).filter((tag) => !/(?<![\w-])gseg-pane(?![\w-])/.test(tag));

function tsx(dir: string, acc: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) tsx(p, acc);
    else if (p.endsWith(".tsx")) acc.push(p);
  }
  return acc;
}

describe("R1430 sliding pills inside a .gseg carry gseg-pane", () => {
  test("catches a hand-drawn pill without the class (the launch-mode pill as it shipped)", () => {
    const shipped = `<div role="radiogroup" className="gseg mt-5 grid grid-cols-2 gap-2 rounded-full p-1.5 hairline">
      {(["now", "schedule"] as const).map((m) => (
        <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cn("relative h-12", mode === m ? "text-background" : "text-muted-foreground")}>
          {mode === m && <motion.span layoutId="fmt-launch-mode" className="absolute inset-0 rounded-full bg-foreground" transition={T.glide} />}
          <span className="relative">{m === "now" ? "Post it now" : "Schedule it"}</span>
        </button>
      ))}
    </div>`;
    expect(panelessPills(shipped)).toHaveLength(1);
    expect(panelessPills(shipped.replace('className="absolute', 'className="gseg-pane absolute'))).toEqual([]);
  });

  test("ignores pills outside a .gseg and nested elements of the same tag", () => {
    const outside = `<div className="grid"><button>{on && <motion.span layoutId="format-pick" className="absolute inset-0" />}</button></div>`;
    expect(panelessPills(outside)).toEqual([]);
    const comment = `<ul className="gseg">{/* one layoutId across tabs */}<li><a className="x">{on && <Pill layoutId="t" className="gseg-pane" />}</a></li></ul>`;
    expect(panelessPills(comment)).toEqual([]);
    const nested = `<div className="gseg"><div className="x"><div /></div></div><div>{on && <motion.span layoutId="later" className="absolute" />}</div>`;
    expect(panelessPills(nested)).toEqual([]);
  });

  test("no component or page has one", () => {
    const files = [...tsx("components"), ...tsx("app")].map((f) => [f, read(f)] as const);
    expect(files.flatMap(([, s]) => gsegPills(s)).length).toBeGreaterThanOrEqual(12);
    const found = files.flatMap(([f, s]) => panelessPills(s).map((t) => `${f}: ${t}`));
    expect(found).toEqual([]);
  });
});

describe("R1430 the chosen launch mode is readable on phones", () => {
  const cases = [
    ["components/create/FormatComposer.tsx", "fmt-launch-mode", 'mode === m ? "text-background max-lg:text-foreground"'],
    ["components/create/LaunchPanel.tsx", "launch-mode", 'p.mode === m ? "text-background max-lg:text-foreground"'],
  ] as const;
  for (const [file, id, label] of cases)
    test(`${file}: the pill is the glass pane and the chosen label is foreground under lg`, () => {
      const s = read(file);
      expect(s).toContain(`layoutId="${id}" className="gseg-pane `);
      expect(s).toContain(label);
    });
});
