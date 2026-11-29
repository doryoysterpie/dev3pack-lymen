// E-05 app half (audit of b5761e3, Major 1): CheckinPanel never shows the registration ID in
// clear text. The ID's TextInput uses secureTextEntry, no other element displays the ID, and the
// field is cleared once the check-in POST returns.
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import type { WalletAccount, WalletSigner } from "./flow.ts";
import type { HttpFetch } from "./http.ts";

const FIXTURE = JSON.parse(
  readFileSync(
    new URL("../../../../fixtures/station-qr/e05-app.json", import.meta.url),
    "utf8",
  ),
) as {
  issued_at: number;
  organizer_signer_id: string;
  valid: string;
};

// RFC 8032 section 7.1, TEST 2: a published Ed25519 test vector, not a real key.
const WALLET_KEY = Buffer.from(
  "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
  "hex",
);
const WALLET_PRIV = createPrivateKey({
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(
      "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
      "hex",
    ),
  ]),
  format: "der",
  type: "pkcs8",
});
const ACCOUNT: WalletAccount = {
  wallet: "52da73c173d4a26cb6cb2d8e4e6c7b3879c242a878c49927",
  key: new Uint8Array(WALLET_KEY),
  address: WALLET_KEY.toString("base64"),
  authToken: "tok-1",
};

interface VNode {
  readonly type:
    string | symbol | ((props: Record<string, unknown>) => unknown);
  readonly props: Record<string, unknown>;
}

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup: (() => void) | undefined;
  pending: (() => void | (() => void)) | null;
}

const hooksState = {
  slots: [] as unknown[],
  cursor: 0,
  effects: [] as EffectSlot[],
  effectCursor: 0,
  nowMs: (FIXTURE.issued_at + 10) * 1000,
  screenCaptureImports: 0,
  preventCalls: [] as (string | undefined)[],
  allowCalls: [] as (string | undefined)[],
  preventImpl: (async () => {}) as (key?: string) => Promise<void>,
  allowImpl: (async () => {}) as (key?: string) => Promise<void>,
  fetchFn: (async () =>
    new Response("{}", { status: 500 })) as unknown as HttpFetch,
  signer: {
    async connect() {
      return ACCOUNT;
    },
    async sign(_account, message) {
      return new Uint8Array(sign(null, Buffer.from(message), WALLET_PRIV));
    },
  } satisfies WalletSigner,
};

const harnessGlobal = globalThis as unknown as {
  __panelHarness: typeof hooksState & {
    useState<T>(initial: T): [T, (next: T | ((prev: T) => T)) => void];
    useEffect(
      effect: () => void | (() => void),
      deps?: readonly unknown[],
    ): void;
    jsx(type: VNode["type"], props: Record<string, unknown>): VNode;
  };
};
harnessGlobal.__panelHarness = Object.assign(hooksState, {
  useState<T>(initial: T): [T, (next: T | ((prev: T) => T)) => void] {
    const idx = hooksState.cursor++;
    if (idx >= hooksState.slots.length) hooksState.slots.push(initial);
    const set = (next: T | ((prev: T) => T)) => {
      const prev = hooksState.slots[idx] as T;
      hooksState.slots[idx] =
        typeof next === "function" ? (next as (p: T) => T)(prev) : next;
    };
    return [hooksState.slots[idx] as T, set];
  },
  useEffect(
    effect: () => void | (() => void),
    deps?: readonly unknown[],
  ): void {
    const idx = hooksState.effectCursor++;
    const prev = hooksState.effects[idx];
    const changed =
      prev === undefined ||
      deps === undefined ||
      prev.deps === undefined ||
      deps.length !== prev.deps.length ||
      deps.some((d, i) => !Object.is(d, prev.deps![i]));
    if (prev === undefined) {
      hooksState.effects.push({ deps, cleanup: undefined, pending: effect });
    } else if (changed) {
      prev.deps = deps;
      prev.pending = effect;
    }
  },
  jsx(type: VNode["type"], props: Record<string, unknown>): VNode {
    return { type, props };
  },
});

const checkinDirUrl = new URL("./", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const useState = (...a) => globalThis.__panelHarness.useState(...a); export const useEffect = (...a) => globalThis.__panelHarness.useEffect(...a);",
      };
    }
    if (specifier === "expo-screen-capture") {
      hooksState.screenCaptureImports += 1;
      return {
        shortCircuit: true,
        url: [
          "data:text/javascript,",
          "export const preventScreenCaptureAsync = async (key) => {",
          "  globalThis.__panelHarness.preventCalls.push(key);",
          "  return await globalThis.__panelHarness.preventImpl(key);",
          "};",
          "export const allowScreenCaptureAsync = async (key) => {",
          "  globalThis.__panelHarness.allowCalls.push(key);",
          "  return await globalThis.__panelHarness.allowImpl(key);",
          "};",
        ].join("\n"),
      };
    }
    if (specifier === "react/jsx-runtime") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const Fragment = Symbol.for('Fragment'); export const jsx = (t, p) => globalThis.__panelHarness.jsx(t, p); export const jsxs = jsx;",
      };
    }
    if (specifier === "react-native") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const View = 'View'; export const Text = 'Text'; export const TextInput = 'TextInput'; export const Button = 'Button'; export const StyleSheet = { create: (s) => s };",
      };
    }
    if (
      context.parentURL?.startsWith(checkinDirUrl) &&
      specifier === "./config.ts"
    ) {
      return {
        shortCircuit: true,
        url: `data:text/javascript,export const CHECKIN_API_URL = "https://api.example.test"; export const STATION_SIGNERS = new Set([${JSON.stringify(FIXTURE.organizer_signer_id)}]); export const parseApiUrl = (v) => v; export const parseStationSigners = () => new Set();`,
      };
    }
    if (
      context.parentURL?.startsWith(checkinDirUrl) &&
      specifier === "./mwa.ts"
    ) {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const walletSigner = { connect: (...a) => globalThis.__panelHarness.signer.connect(...a), sign: (...a) => globalThis.__panelHarness.signer.sign(...a) };",
      };
    }
    if (
      context.parentURL?.startsWith(checkinDirUrl) &&
      specifier === "./http.ts"
    ) {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const appFetch = (url, init, fn) => (fn ?? globalThis.__panelHarness.fetchFn)(url, init);",
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file://") && url.endsWith(".tsx")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      const { outputText } = ts.transpileModule(source, {
        fileName: fileURLToPath(url),
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
        },
      });
      return {
        shortCircuit: true,
        format: "module",
        source: outputText,
      };
    }
    return nextLoad(url, context);
  },
});

// Supply a valid base58 32-byte address derived from WALLET_KEY.
const { walletAddressFromMwa } = await import("./wallet-address.ts");
const walletBase58 = walletAddressFromMwa(WALLET_KEY.toString("base64"))!;
const VALID_ACCOUNT: WalletAccount = { ...ACCOUNT, wallet: walletBase58 };
hooksState.signer = {
  async connect() {
    return VALID_ACCOUNT;
  },
  async sign(_account, message) {
    return new Uint8Array(sign(null, Buffer.from(message), WALLET_PRIV));
  },
};

const { CheckinPanel } = (await import(
  new URL("./CheckinPanel.tsx", import.meta.url).href
)) as {
  CheckinPanel: (props: { readonly qr: string }) => VNode;
};
const {
  INITIAL_CHECKIN_PANEL_STATE,
  afterCheckinSign,
  checkinPanelView,
  preparePanelCheckin,
} = await import("./panel.ts");

function collectNodes(node: unknown, out: VNode[] = []): VNode[] {
  if (node === null || node === undefined || typeof node === "boolean")
    return out;
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, out);
    return out;
  }
  if (typeof node === "object" && "type" in node && "props" in node) {
    const vnode = node as VNode;
    out.push(vnode);
    collectNodes(vnode.props.children, out);
  }
  return out;
}

function textOfChildren(children: unknown): string {
  if (
    children === null ||
    children === undefined ||
    typeof children === "boolean"
  )
    return "";
  if (typeof children === "string" || typeof children === "number")
    return String(children);
  if (Array.isArray(children)) return children.map(textOfChildren).join("");
  return "";
}

function displayedTexts(tree: VNode): string[] {
  const nodes = collectNodes(tree);
  const strings: string[] = [];
  for (const n of nodes) {
    if (n.type === "Text") strings.push(textOfChildren(n.props.children));
    if (n.type === "Button" && typeof n.props.title === "string")
      strings.push(n.props.title);
    if (n.type === "TextInput" && typeof n.props.placeholder === "string")
      strings.push(n.props.placeholder);
  }
  return strings;
}

function resetPanelMount(): void {
  hooksState.slots = [];
  hooksState.effects = [];
  hooksState.preventCalls = [];
  hooksState.allowCalls = [];
  hooksState.preventImpl = async () => {};
  hooksState.allowImpl = async () => {};
}

function flushPendingEffects(): void {
  for (const slot of hooksState.effects) {
    if (slot.pending !== null) {
      slot.cleanup?.();
      const fn = slot.pending;
      slot.pending = null;
      const cleanup = fn();
      slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
    }
  }
}

function unmountEffects(): void {
  for (const slot of hooksState.effects) {
    slot.cleanup?.();
    slot.cleanup = undefined;
  }
  hooksState.effects = [];
}

const flushTurns = async (turns = 4): Promise<void> => {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((r) => setImmediate(r));
  }
};

test("CheckinPanel masks the registration ID input, never renders the ID in displayed text, and clears the field once the check-in POST returns", async () => {
  const realDateNow = Date.now;
  Date.now = () => hooksState.nowMs;
  try {
    for (const postResponse of [
      {
        status: 201,
        body: {
          status: "checked_in",
          station: "st-front",
          session: "day-2",
          mint: "MintPass1111111111111111111111111111111111",
          signature: "Sig1111",
        },
      },
      {
        status: 403,
        body: { error: "unknown_registration" },
      },
    ]) {
      resetPanelMount();
      let postedBody = "";
      hooksState.fetchFn = async (_url, init) => {
        postedBody = String(init?.body ?? "");
        return new Response(JSON.stringify(postResponse.body), {
          status: postResponse.status,
        });
      };

      const render = (): VNode => {
        hooksState.cursor = 0;
        hooksState.effectCursor = 0;
        const out = CheckinPanel({ qr: FIXTURE.valid });
        flushPendingEffects();
        return out;
      };

      const pressAndSettle = async (button: VNode): Promise<VNode> => {
        (button.props.onPress as () => void)();
        for (let i = 0; i < 100; i++) {
          await new Promise<void>((r) => setImmediate(r));
          const next = render();
          const anyBusy = collectNodes(next).some(
            (n) => n.type === "Button" && n.props.disabled === true,
          );
          if (!anyBusy) return next;
        }
        return render();
      };

      const secretId = "LMN-SECRET-7742";
      render();
      await flushTurns();
      let tree = render();
      const initialInputs = collectNodes(tree).filter(
        (n) => n.type === "TextInput",
      );
      assert.equal(initialInputs.length, 1);
      assert.equal(
        initialInputs[0]!.props.secureTextEntry,
        true,
        "registration ID TextInput must set secureTextEntry",
      );

      // Participant types the registration ID.
      (initialInputs[0]!.props.onChangeText as (v: string) => void)(secretId);
      tree = render();
      const typedInput = collectNodes(tree).find(
        (n) => n.type === "TextInput",
      )!;
      assert.equal(typedInput.props.value, secretId);
      assert.equal(typedInput.props.secureTextEntry, true);
      for (const s of displayedTexts(tree)) {
        assert.ok(
          !s.includes(secretId),
          `displayed text holds registration ID while typing: ${s}`,
        );
      }

      // Participant taps "Check in" -> preview step.
      const checkInButton = collectNodes(tree).find(
        (n) => n.type === "Button" && n.props.title === "Check in",
      )!;
      tree = await pressAndSettle(checkInButton);
      assert.equal(
        collectNodes(tree).filter((n) => n.type === "TextInput").length,
        0,
      );
      for (const s of displayedTexts(tree)) {
        assert.ok(
          !s.includes(secretId),
          `displayed text holds registration ID on preview: ${s}`,
        );
      }

      // Participant taps "Sign this message" -> POST runs and returns.
      const signButton = collectNodes(tree).find(
        (n) => n.type === "Button" && n.props.title === "Sign this message",
      )!;
      tree = await pressAndSettle(signButton);
      assert.equal(JSON.parse(postedBody).registration_id, secretId);
      const postInputs = collectNodes(tree).filter(
        (n) => n.type === "TextInput",
      );
      assert.equal(postInputs.length, 1);
      assert.equal(postInputs[0]!.props.secureTextEntry, true);
      assert.equal(
        postInputs[0]!.props.value,
        "",
        "registration ID field must be cleared once the check-in POST returns",
      );
      for (const s of displayedTexts(tree)) {
        assert.ok(
          !s.includes(secretId),
          `displayed text holds registration ID after POST: ${s}`,
        );
      }
      unmountEffects();
      await flushTurns();
    }
  } finally {
    Date.now = realDateNow;
  }
});

test("CheckinPanel blocks screen capture via preventScreenCaptureAsync on mount before showing the input, calls allowScreenCaptureAsync on unmount, and shows the development-build message when expo-screen-capture is absent", async () => {
  const render = (): VNode => {
    hooksState.cursor = 0;
    hooksState.effectCursor = 0;
    const out = CheckinPanel({ qr: FIXTURE.valid });
    flushPendingEffects();
    return out;
  };

  // 1. Mount holds back the registration ID input until preventScreenCaptureAsync resolves, and
  // unmount calls allowScreenCaptureAsync with the matching key.
  resetPanelMount();
  let releasePrevent!: () => void;
  hooksState.preventImpl = () =>
    new Promise<void>((resolve) => {
      releasePrevent = resolve;
    });
  let tree = render();
  await flushTurns();
  assert.equal(
    hooksState.preventCalls.length,
    1,
    "preventScreenCaptureAsync called on mount",
  );
  assert.equal(hooksState.allowCalls.length, 0);
  assert.equal(
    collectNodes(tree).filter((n) => n.type === "TextInput").length,
    0,
    "registration ID TextInput must not render before screen capture is blocked",
  );

  releasePrevent();
  await flushTurns();
  tree = render();
  assert.equal(
    collectNodes(tree).filter((n) => n.type === "TextInput").length,
    1,
    "registration ID TextInput renders once preventScreenCaptureAsync resolves",
  );
  assert.equal(
    hooksState.allowCalls.length,
    0,
    "screen capture stays blocked while mounted",
  );

  unmountEffects();
  await flushTurns();
  assert.deepEqual(
    hooksState.allowCalls,
    hooksState.preventCalls,
    "allowScreenCaptureAsync called on unmount with the same key",
  );

  // 2. Unmounting while preventScreenCaptureAsync is still in flight releases immediately once it settles.
  resetPanelMount();
  let releaseInFlight!: () => void;
  hooksState.preventImpl = () =>
    new Promise<void>((resolve) => {
      releaseInFlight = resolve;
    });
  render();
  await flushTurns();
  assert.equal(hooksState.preventCalls.length, 1);
  unmountEffects();
  assert.equal(hooksState.allowCalls.length, 0);
  releaseInFlight();
  await flushTurns();
  assert.deepEqual(hooksState.allowCalls, hooksState.preventCalls);

  // 3. When expo-screen-capture is absent or unavailable, CheckinPanel renders no TextInput and
  // shows the clear development-build message.
  resetPanelMount();
  hooksState.preventImpl = async () => {
    throw new Error("Cannot find native module 'ExpoScreenCapture'");
  };
  render();
  await flushTurns();
  tree = render();
  assert.equal(
    collectNodes(tree).filter((n) => n.type === "TextInput").length,
    0,
  );
  assert.ok(
    displayedTexts(tree).some((s) =>
      /this needs the development build/i.test(s),
    ),
    `expected development-build message in ${JSON.stringify(displayedTexts(tree))}`,
  );
  unmountEffects();
  await flushTurns();
  assert.deepEqual(hooksState.allowCalls, []);
});

test("checkinPanelView and preparePanelCheckin pure functions mask the input, omit the ID from all displayed text, and clear the field on every POST return", async () => {
  const secretId = "LMN-PURE-9910";
  const typedState = {
    ...INITIAL_CHECKIN_PANEL_STATE,
    registrationText: secretId,
  };
  const formView = checkinPanelView(typedState);
  assert.equal(formView.step.kind, "form");
  if (formView.step.kind === "form") {
    assert.equal(formView.step.input.secureTextEntry, true);
    assert.equal(formView.step.input.value, secretId);
    assert.ok(!formView.step.label.includes(secretId));
    assert.ok(!formView.step.submitTitle.includes(secretId));
    assert.ok(!formView.step.input.placeholder.includes(secretId));
  }
  assert.equal(formView.resultText, null);

  let clearedCount = 0;
  let current = typedState;
  const { ed25519Verify } = await import("./ed25519.ts");
  const prepared = await preparePanelCheckin(
    {
      apiBase: "https://api.example.test",
      allowlist: new Set([FIXTURE.organizer_signer_id]),
      nowMs: () => hooksState.nowMs,
      verify: ed25519Verify,
      signer: hooksState.signer,
      fetchFn: async () => {
        throw new TypeError("network down");
      },
    },
    { qr: FIXTURE.valid, registrationText: secretId },
    () => {
      clearedCount += 1;
      current = { ...current, registrationText: "" };
    },
  );
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;

  current = { ...current, ready: prepared };
  const confirmView = checkinPanelView(current);
  assert.equal(confirmView.step.kind, "confirm");
  if (confirmView.step.kind === "confirm") {
    for (const line of confirmView.step.lines) {
      assert.ok(!line.includes(secretId), line);
    }
    assert.ok(!confirmView.step.label.includes(secretId));
    assert.ok(!confirmView.step.signTitle.includes(secretId));
    assert.ok(!confirmView.step.cancelTitle.includes(secretId));
  }

  const outcome = await prepared.sign();
  assert.equal(outcome.ok, false);
  assert.equal(clearedCount, 1);
  current = afterCheckinSign(current, outcome, true);
  assert.equal(current.registrationText, "");
  const afterView = checkinPanelView(current);
  assert.equal(afterView.step.kind, "form");
  if (afterView.step.kind === "form") {
    assert.equal(afterView.step.input.value, "");
    assert.equal(afterView.step.input.secureTextEntry, true);
  }
  assert.ok(!(afterView.resultText ?? "").includes(secretId));
});
