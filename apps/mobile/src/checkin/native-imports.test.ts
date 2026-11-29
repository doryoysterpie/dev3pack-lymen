// E-05 app half (audit of 2504cf7, Major 2): no native module outside Expo Go's built-in set is
// imported at app start. App.tsx imports and renders when SolanaMobileWalletAdapter is absent,
// and check-in loads the wallet adapter lazily inside the wallet action, returning a clear
// development-build message when the native module is absent.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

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

/**
 * Modules allowed in App.tsx's static import graph: React/React Native, Expo Go's built-in SDK
 * modules used on the home screen or HTTP transport, and pure-JavaScript packages with no native
 * bindings. Any native module outside Expo Go's built-in set (and screen-capture blocking, per
 * Major 4) must be loaded lazily via dynamic import() inside the action that needs it.
 */
const ALLOWED_STATIC_EXTERNALS = new Set([
  "react",
  "react/jsx-runtime",
  "react-native",
  "expo",
  "expo/fetch",
  "expo-camera",
  "expo-status-bar",
  "whatwg-url-minimum",
  "@noble/curves/ed25519.js",
]);

function resolveLocalModule(fromFile: string, specifier: string): string {
  const base = resolve(dirname(fromFile), specifier);
  if (existsSync(base)) return base;
  for (const ext of [".ts", ".tsx", ".json"]) {
    if (existsSync(`${base}${ext}`)) return `${base}${ext}`;
  }
  throw new Error(`cannot resolve ${specifier} from ${fromFile}`);
}

/** Walks every static import/export-from reachable from `entryFile`. */
function walkStaticImportGraph(entryFile: string): {
  files: string[];
  externals: Map<string, string[]>;
} {
  const visited = new Set<string>();
  const externals = new Map<string, string[]>();

  const visitFile = (filePath: string): void => {
    if (visited.has(filePath)) return;
    visited.add(filePath);
    if (filePath.endsWith(".json") || filePath.endsWith(".png")) return;
    const text = readFileSync(filePath, "utf8");
    const sf = ts.createSourceFile(
      filePath,
      text,
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const recordSpecifier = (spec: string, typeOnly: boolean): void => {
      if (typeOnly) return;
      if (spec.startsWith("./") || spec.startsWith("../")) {
        visitFile(resolveLocalModule(filePath, spec));
        return;
      }
      const list = externals.get(spec) ?? [];
      list.push(filePath);
      externals.set(spec, list);
    };
    sf.forEachChild((node) => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const isTypeOnly = Boolean(node.importClause?.isTypeOnly);
        recordSpecifier(node.moduleSpecifier.text, isTypeOnly);
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier !== undefined &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        recordSpecifier(node.moduleSpecifier.text, node.isTypeOnly);
      }
    });
  };

  visitFile(entryFile);
  return { files: [...visited].sort(), externals };
}

const mwaNativeEntryUrl = new URL(
  "../../../../node_modules/@solana-mobile/mobile-wallet-adapter-protocol/lib/esm/index.native.js",
  import.meta.url,
).href;

const turboCalls: string[] = [];

const runtimeStub = globalThis as unknown as {
  __nativeTestTurboEnforcing: (name: string) => never;
  __nativeTestState: unknown[];
  __nativeTestCursor: number;
};
runtimeStub.__nativeTestState = [];
runtimeStub.__nativeTestCursor = 0;
runtimeStub.__nativeTestTurboEnforcing = (name: string) => {
  turboCalls.push(name);
  throw new Error(
    `Invariant Violation: TurboModuleRegistry.getEnforcing(...): '${name}' could not be found. Verify that a module by this name is registered in the native binary.`,
  );
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@solana-mobile/mobile-wallet-adapter-protocol") {
      return { shortCircuit: true, url: mwaNativeEntryUrl };
    }
    if (specifier === "react") {
      return {
        shortCircuit: true,
        url: [
          "data:text/javascript,",
          "export const useState = (init) => {",
          "  const idx = globalThis.__nativeTestCursor++;",
          "  if (idx >= globalThis.__nativeTestState.length) globalThis.__nativeTestState.push(typeof init === 'function' ? init() : init);",
          "  const set = (next) => { globalThis.__nativeTestState[idx] = typeof next === 'function' ? next(globalThis.__nativeTestState[idx]) : next; };",
          "  return [globalThis.__nativeTestState[idx], set];",
          "};",
          "export const useEffect = () => {};",
        ].join("\n"),
      };
    }
    if (specifier === "react/jsx-runtime") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const Fragment = Symbol.for('Fragment'); export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
      };
    }
    if (specifier === "react-native") {
      return {
        shortCircuit: true,
        url: [
          "data:text/javascript,",
          "export const View = 'View';",
          "export const Text = 'Text';",
          "export const TextInput = 'TextInput';",
          "export const Button = 'Button';",
          "export const ScrollView = 'ScrollView';",
          "export const Image = 'Image';",
          "export const StyleSheet = { create: (s) => s };",
          "export const Platform = { OS: 'android' };",
          "export const AppRegistry = { registerHeadlessTask: () => {} };",
          "export const TurboModuleRegistry = { getEnforcing: (n) => globalThis.__nativeTestTurboEnforcing(n) };",
        ].join("\n"),
      };
    }
    if (specifier === "expo-camera") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const CameraView = 'CameraView'; export const useCameraPermissions = () => [{ granted: true, canAskAgain: true }, async () => ({ granted: true })];",
      };
    }
    if (specifier === "expo-status-bar") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const StatusBar = 'StatusBar';",
      };
    }
    if (specifier === "expo/fetch") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const fetch = (...a) => globalThis.fetch(...a);",
      };
    }
    if (specifier === "expo-screen-capture") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,throw new Error(\"Cannot find native module 'ExpoScreenCapture'\");",
      };
    }
    if (specifier.endsWith(".png")) {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export default 1;",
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
      return { shortCircuit: true, format: "module", source: outputText };
    }
    if (url.startsWith("file://") && url.endsWith(".json")) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return {
        shortCircuit: true,
        format: "module",
        source: `export default ${source};`,
      };
    }
    return nextLoad(url, context);
  },
});

test("App.tsx's static import graph contains no native module outside Expo Go's built-in set", () => {
  const appFile = fileURLToPath(new URL("../../App.tsx", import.meta.url));
  const { files, externals } = walkStaticImportGraph(appFile);
  assert.ok(files.length > 5, "walked App.tsx's transitive local graph");
  for (const [specifier, importers] of externals) {
    assert.ok(
      ALLOWED_STATIC_EXTERNALS.has(specifier),
      `disallowed static import "${specifier}" in ${importers.join(", ")}`,
    );
  }
  assert.equal(
    externals.has("@solana-mobile/mobile-wallet-adapter-protocol"),
    false,
  );
  assert.equal(externals.has("expo-screen-capture"), false);
});

test("importing and rendering App with SolanaMobileWalletAdapter absent does not throw, and check-in shows a clear development-build message when absent", async () => {
  turboCalls.length = 0;
  const appMod = (await import(
    new URL("../../App.tsx", import.meta.url).href
  )) as {
    default: () => { type: unknown; props: Record<string, unknown> };
  };
  assert.equal(typeof appMod.default, "function");
  assert.deepEqual(
    turboCalls,
    [],
    "importing App must not touch SolanaMobileWalletAdapter",
  );

  runtimeStub.__nativeTestState = [];
  runtimeStub.__nativeTestCursor = 0;
  const rendered = appMod.default();
  assert.ok(rendered && typeof rendered === "object");
  assert.deepEqual(
    turboCalls,
    [],
    "rendering the scanner must not touch SolanaMobileWalletAdapter",
  );

  const { walletSigner } = await import("./mwa.ts");
  const { prepareCheckin } = await import("./flow.ts");
  const { ed25519Verify } = await import("./ed25519.ts");
  const { appFetch } = await import("./http.ts");
  assert.deepEqual(
    turboCalls,
    [],
    "importing mwa.ts must not touch SolanaMobileWalletAdapter",
  );

  // Pre-wallet validation failure still does not load the native wallet adapter.
  const badReg = await prepareCheckin(
    {
      apiBase: "https://api.example.test",
      allowlist: new Set([FIXTURE.organizer_signer_id]),
      nowMs: () => (FIXTURE.issued_at + 10) * 1000,
      verify: ed25519Verify,
      signer: walletSigner,
      fetchFn: appFetch,
    },
    { qr: FIXTURE.valid, registrationText: "bad id with spaces" },
  );
  assert.equal(badReg.ok, false);
  assert.deepEqual(turboCalls, []);

  // Wallet connect action lazily loads the adapter, catches the missing native module, and
  // returns a clear "this needs the development build" message.
  const missingNative = await prepareCheckin(
    {
      apiBase: "https://api.example.test",
      allowlist: new Set([FIXTURE.organizer_signer_id]),
      nowMs: () => (FIXTURE.issued_at + 10) * 1000,
      verify: ed25519Verify,
      signer: walletSigner,
      fetchFn: appFetch,
    },
    { qr: FIXTURE.valid, registrationText: "LMN-0001" },
  );
  assert.equal(missingNative.ok, false);
  if (!missingNative.ok) {
    assert.equal(missingNative.error, "development_build_required");
    assert.match(missingNative.message, /this needs the development build/i);
  }
  assert.deepEqual(turboCalls, ["SolanaMobileWalletAdapter"]);

  // Screen-capture guard is also lazy: absent ExpoScreenCapture does not break App import and
  // surfaces the same clear development-build error when CheckinPanel mounts.
  const { acquireScreenCaptureBlock } = await import("./screen-capture.ts");
  await assert.rejects(acquireScreenCaptureBlock(), (err: Error) => {
    assert.equal(err.name, "MissingDevelopmentBuildError");
    assert.match(err.message, /this needs the development build/i);
    return true;
  });
});
