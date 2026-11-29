// E-15 done test: every string on the app's result cards, around them and on the check-in panel
// appears in the README's claims table, and every file:line in README.md resolves in this tree.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import type { HttpFetch } from "./checkin/http.ts";
import { checkinMessage } from "./checkin/message.ts";
import type { ReadyCheckin } from "./checkin/panel.ts";
import { loadRecipientLists } from "./pay/recipient-lists.ts";
import { resultCard } from "./result-card.ts";

const nodeHttpFetch = globalThis.fetch;
(
  globalThis as unknown as { __limenTestExpoFetch?: HttpFetch }
).__limenTestExpoFetch ??= (url, init) => nodeHttpFetch(url, init);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "expo/fetch") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const fetch = (...args) => globalThis.__limenTestExpoFetch(...args);",
      };
    }
    return nextResolve(specifier, context);
  },
});

const { CHECKIN_MESSAGES, postCheckin } = await import("./checkin/client.ts");
const { FLOW_MESSAGES } = await import("./checkin/flow.ts");
const { checkinPanelView, INITIAL_CHECKIN_PANEL_STATE } =
  await import("./checkin/panel.ts");

const ROOT_URL = new URL("../../../", import.meta.url);
const README = readFileSync(new URL("README.md", ROOT_URL), "utf8");

interface Fixture {
  readonly lists?: unknown;
  readonly cases: readonly { readonly text: string }[];
}
const fixture = (path: string): Fixture =>
  JSON.parse(
    readFileSync(new URL(`fixtures/${path}`, ROOT_URL), "utf8"),
  ) as Fixture;

const transfers = fixture("pay/e08-transfer.json");
const LISTS = loadRecipientLists(transfers.lists);
const ORGANIZER = "3vMQ3uubVTa1BQf9cQE5FETCDhSP5ZbLjfv87zvvMe7p";

// Inputs for card branches the fixtures do not reach.
const EXTRA = [
  // A field that is not valid URL encoding.
  `solana:${ORGANIZER}?amount=1&label=%E0%A4%A`,
  // A message, quoted on one line.
  `solana:${ORGANIZER}?amount=1&message=Line%0Atwo`,
  // A transaction request over 2048 characters, and a solana: URL over it with no recipient
  // and no link, which is neither kind.
  `solana:https://example.com/${"a".repeat(2048)}`,
  `solana:?${"x".repeat(2049)}`,
];

/** Each placeholder a row may hold, and what it matches. */
const PLACEHOLDERS: Readonly<Record<string, string>> = {
  "{address}": "[1-9A-HJ-NP-Za-km-z]{32,44}",
  "{addresses, one per line}":
    "[1-9A-HJ-NP-Za-km-z]{32,44}(?:\\n[1-9A-HJ-NP-Za-km-z]{32,44})*",
  "{amount}": "[0-9]+(?:\\.[0-9]+)?",
  "{id}": "[A-Za-z0-9_-]{1,64}",
  "{link}": "https?://\\S+",
  "{status}": "(?:[0-9]{3}|unknown)",
  "{text}": '(?:[^"\\\\]|\\\\.)*',
};

/** The first cell of each row under `heading`, without its backticks, up to the next heading. */
function tableRows(heading: string): string[] {
  const start = README.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `README.md has the heading ${heading}`);
  const rest = README.slice(start + heading.length + 2);
  const end = rest.search(/\n#{1,6} /);
  const rows: string[] = [];
  for (const line of (end === -1 ? rest : rest.slice(0, end)).split("\n")) {
    const cell = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (cell) rows.push(cell[1]!);
  }
  assert.ok(rows.length > 0, `the table under ${heading} has rows`);
  return rows;
}

/** A row as a regular expression over the whole string. */
function pattern(row: string): RegExp {
  let source = "";
  for (const part of row.split(/(\{[^}]*\})/)) {
    if (part.startsWith("{")) {
      const match = PLACEHOLDERS[part];
      assert.ok(match, `${JSON.stringify(row)}: ${part} is not a placeholder`);
      source += match;
    } else {
      source += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

function assertTable(heading: string, shown: ReadonlySet<string>): void {
  const rows = tableRows(heading);
  const patterns = rows.map(pattern);
  for (const text of shown)
    assert.ok(
      patterns.some((p) => p.test(text)),
      `${JSON.stringify(text)} is shown but has no row under ${heading}`,
    );
  rows.forEach((row, i) =>
    assert.ok(
      [...shown].some((text) => patterns[i]!.test(text)),
      `the row ${JSON.stringify(row)} under ${heading} matches nothing shown`,
    ),
  );
}

test("E-15 done test: every string on the app's result cards has a row in the README, and every row is shown", () => {
  const inputs = [
    ...fixture("qr/e04-classify.json").cases.map((c) => c.text),
    ...transfers.cases.map((c) => c.text),
    ...EXTRA,
  ];
  const shown = new Set<string>();
  for (const text of inputs) {
    const card = resultCard(text, LISTS);
    shown.add(card.title);
    shown.add(card.status);
    for (const row of card.rows) {
      shown.add(row.label);
      shown.add(row.value);
    }
  }
  assertTable("### Strings on the app's result cards", shown);
});

test("E-15 done test: every string on the screens around the card has a row in the README", () => {
  const shown = new Set<string>();
  for (const file of ["../App.tsx", "./ui/LogoHeader.tsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    // Text between JSX tags, and the button titles and image alt text.
    for (const m of source.matchAll(/<Text[^>]*>\s*([^<{}]+?)\s*<\/Text>/g))
      shown.add(m[1]!.replace(/\s+/g, " "));
    for (const m of source.matchAll(/\b(?:title|alt)="([^"]+)"/g))
      shown.add(m[1]!);
  }
  assert.ok(shown.size > 0);
  assertTable("### Strings around the card", shown);
});

test("E-15 done test: every string on the check-in panel has a row in the README, and every row is shown", async () => {
  const shown = new Set<string>();

  const blocking = checkinPanelView(INITIAL_CHECKIN_PANEL_STATE, "blocking");
  assert.equal(blocking.step.kind, "blocking");
  shown.add(blocking.step.message);

  const unavailable = checkinPanelView(
    INITIAL_CHECKIN_PANEL_STATE,
    "unavailable",
  );
  assert.equal(unavailable.step.kind, "unavailable");
  shown.add(unavailable.step.message);

  for (const busy of [false, true]) {
    const form = checkinPanelView({ ...INITIAL_CHECKIN_PANEL_STATE, busy });
    assert.equal(form.step.kind, "form");
    shown.add(form.step.label);
    shown.add(form.step.input.placeholder);
    shown.add(form.step.submitTitle);
  }

  const lines = checkinMessage({
    station: "st-front",
    session: "day-2",
    nonce: "nonce_0000000001",
    wallet: ORGANIZER,
  }).split("\n");
  const ready: ReadyCheckin = {
    ok: true,
    preview: { lines, bytes: new Uint8Array() },
    sign: () => Promise.reject(new Error("unused")),
  };
  for (const busy of [false, true]) {
    const confirm = checkinPanelView({
      ...INITIAL_CHECKIN_PANEL_STATE,
      busy,
      ready,
    });
    assert.equal(confirm.step.kind, "confirm");
    shown.add(confirm.step.label);
    shown.add(confirm.step.signTitle);
    shown.add(confirm.step.cancelTitle);
    for (const line of confirm.step.lines) shown.add(line);
  }

  const checkedIn = checkinPanelView({
    ...INITIAL_CHECKIN_PANEL_STATE,
    result: {
      ok: true,
      station: "st-front",
      session: "day-2",
      mint: ORGANIZER,
      signature: null,
    },
  });
  assert.ok(checkedIn.resultText !== null);
  shown.add(checkedIn.resultText);

  for (const msg of Object.values(CHECKIN_MESSAGES)) shown.add(msg);
  for (const msg of Object.values(FLOW_MESSAGES)) shown.add(msg);

  const badUrl = await postCheckin(
    () => Promise.reject(new Error("unused")),
    "http://evil.example",
    {
      qr: "limen:station:v1.a.b.c",
      wallet: ORGANIZER,
      registrationId: null,
      signature: new Uint8Array(64),
    },
  );
  assert.equal(badUrl.ok, false);
  shown.add(badUrl.message);

  const unknownStatus = await postCheckin(
    () => Promise.resolve(new Response("{}", { status: 502 })),
    "https://api.example",
    {
      qr: "limen:station:v1.a.b.c",
      wallet: ORGANIZER,
      registrationId: null,
      signature: new Uint8Array(64),
    },
  );
  assert.equal(unknownStatus.ok, false);
  shown.add(unknownStatus.message);

  assertTable("### Strings on the check-in panel", shown);
});

test("every file:line reference in README.md resolves in this tree, with no pending unit rows, dashes or banned words", () => {
  assert.doesNotMatch(README, /[\u2013\u2014]/, "no en or em dashes");
  assert.doesNotMatch(
    README,
    /\b(?:safe|secure|protects|guaranteed|unhackable|scam-proof|revolutionary|game-changing)\b/i,
    "no banned words",
  );
  assert.doesNotMatch(
    README,
    /^### E-\d+:.*\bpending\b/m,
    "no unit heading marked pending",
  );

  let count = 0;
  for (const [idx, line] of README.split("\n").entries()) {
    let currentFile: string | null = null;
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const token = m[1]!;
      const commitPrefixed = /^[0-9a-f]{7,40}:\S+:\d+$/.exec(token);
      assert.equal(
        commitPrefixed,
        null,
        `README.md:${idx + 1} holds commit-prefixed reference ${token}`,
      );
      const full = /^([A-Za-z0-9_./-]+\.[A-Za-z0-9_]+):(\d+)$/.exec(token);
      if (full) {
        currentFile = full[1]!;
        const lineNo = Number(full[2]);
        const target = fileURLToPath(new URL(currentFile, ROOT_URL));
        assert.ok(
          existsSync(target),
          `README.md:${idx + 1} missing file ${currentFile}`,
        );
        const lines = readFileSync(target, "utf8").split("\n");
        assert.ok(
          lineNo >= 1 && lineNo <= lines.length,
          `README.md:${idx + 1} out-of-range ${currentFile}:${lineNo} (max ${lines.length})`,
        );
        assert.notEqual(
          lines[lineNo - 1]!.trim(),
          "",
          `README.md:${idx + 1} blank line at ${currentFile}:${lineNo}`,
        );
        count += 1;
      } else if (/^:(\d+)$/.test(token)) {
        assert.ok(
          currentFile !== null,
          `README.md:${idx + 1} bare ${token} with no preceding file`,
        );
        const lineNo = Number(token.slice(1));
        const target = fileURLToPath(new URL(currentFile, ROOT_URL));
        const lines = readFileSync(target, "utf8").split("\n");
        assert.ok(
          lineNo >= 1 && lineNo <= lines.length,
          `README.md:${idx + 1} out-of-range ${currentFile}:${lineNo} (max ${lines.length})`,
        );
        assert.notEqual(
          lines[lineNo - 1]!.trim(),
          "",
          `README.md:${idx + 1} blank line at ${currentFile}:${lineNo}`,
        );
        count += 1;
      }
    }
  }
  assert.ok(count > 200, `resolved ${count} file:line references`);
});
