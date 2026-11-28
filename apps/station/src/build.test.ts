// E-03: the station build, one self-contained index.html that the API serves at /station.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));

/** Builds the page with `apps/station/build.ts` into a fresh folder, with `env` set for it. */
function buildWith(env: Record<string, string>): string {
  const outDir = mkdtempSync(join(tmpdir(), "limen-station-build-"));
  const r = spawnSync(
    process.execPath,
    [join(APP, "build.ts"), "--outDir", outDir],
    {
      cwd: APP,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...env },
      timeout: 120_000,
    },
  );
  assert.equal(r.status, 0, `build: ${r.stderr.slice(-600)}`);
  return outDir;
}

test("the build writes one self-contained index.html: its script inline, no other file, nothing loaded from elsewhere", () => {
  const outDir = buildWith({});
  try {
    assert.deepEqual(readdirSync(outDir, { recursive: true }), ["index.html"]);
    const html = readFileSync(join(outDir, "index.html"), "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
    assert.deepEqual(scripts, [' type="module"'], "one inline module script");
    assert.doesNotMatch(html, /<link\b/i);
    assert.doesNotMatch(html, /\s(src|href)="(?!data:)/i);
    // The page's own markup, build marker and code are in it.
    assert.ok(html.startsWith("<!doctype html>"), "starts with exact doctype");
    assert.ok(
      html.includes("<!-- limen:station-page:v1 -->"),
      "contains the station build marker",
    );
    assert.match(html, /<canvas id="qr" hidden><\/canvas>/);
    assert.match(html, /\/stations\//);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("the build loads no environment: a secret and a STATION_API_URL_LABEL set for it are not in the page", () => {
  const values = {
    STATION_DISPLAY_TOKEN: "build-env-secret-0123456789abcdefghij",
    STATION_API_URL_LABEL: "build-env-label-7f3a",
    VITE_STATION_SECRET: "build-env-vite-secret-91c2",
  };
  const outDir = buildWith(values);
  try {
    const html = readFileSync(join(outDir, "index.html"), "utf8");
    for (const [name, value] of Object.entries(values))
      assert.ok(!html.includes(value), `${name}'s value is in the page`);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
  const sources = [
    "vite.config.ts",
    ...readdirSync(join(APP, "src"))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => join("src", f)),
  ];
  for (const file of sources) {
    const text = readFileSync(join(APP, file), "utf8");
    assert.ok(!text.includes("loadEnv"), `${file} calls loadEnv`);
    assert.ok(
      !text.includes("import.meta.env"),
      `${file} reads import.meta.env`,
    );
  }
});

test("the inliner refuses a script holding </script, <script or <!-- in any case, which would change how the page parses", async () => {
  const { inlineScript } = await import("../vite.config.ts");
  const run = (code: string) => {
    const bundle: Record<string, unknown> = {
      "index.html": {
        type: "asset",
        source:
          '<html><script type="module" crossorigin src="/assets/a.js"></script></html>',
      },
      "assets/a.js": { type: "chunk", fileName: "assets/a.js", code },
    };
    const hook = inlineScript().generateBundle as unknown as (
      this: { error(message: string): never },
      options: unknown,
      bundle: Record<string, unknown>,
    ) => void;
    hook.call(
      {
        error: (message: string) => {
          throw new Error(message);
        },
      },
      {},
      bundle,
    );
    return (bundle["index.html"] as { source: string }).source;
  };
  for (const code of [
    'const a = "</SCRIPT>";',
    'const a = "</Script ";',
    'const a = "<script>";',
    'const a = "<!--";',
  ])
    assert.throws(() => run(code), /holds/, code);
  assert.equal(
    run("console.log(1);"),
    '<html><!-- limen:station-page:v1 --><script type="module">console.log(1);</script></html>',
  );
});

test("the build passes Vite PATH and NODE_ENV (plus NODE_V8_COVERAGE when Node propagates it): a VITE_ variable and DEBUG=vite:env set for it reach neither its output nor the page", () => {
  const label = "vite-secret-label-5e1b";
  const env = { VITE_SECRET_LABEL: label, DEBUG: "vite:env" };
  const viteBin = join(
    dirname(createRequire(import.meta.url).resolve("vite/package.json")),
    "bin",
    "vite.js",
  );
  const control = mkdtempSync(join(tmpdir(), "limen-station-build-"));
  try {
    // Control: Vite run directly with that environment prints the label.
    const direct = spawnSync(
      process.execPath,
      [viteBin, "build", "--outDir", control],
      {
        cwd: APP,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", ...env },
        timeout: 120_000,
      },
    );
    assert.ok(
      (direct.stdout + direct.stderr).includes(label),
      "control: Vite run directly prints the label",
    );
  } finally {
    rmSync(control, { recursive: true, force: true });
  }
  const outDir = mkdtempSync(join(tmpdir(), "limen-station-build-"));
  try {
    const r = spawnSync(
      process.execPath,
      [join(APP, "build.ts"), "--outDir", outDir],
      {
        cwd: APP,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", ...env },
        timeout: 120_000,
      },
    );
    assert.equal(r.status, 0, r.stderr.slice(-600));
    assert.ok(!(r.stdout + r.stderr).includes(label), "the label is printed");
    assert.ok(
      !readFileSync(join(outDir, "index.html"), "utf8").includes(label),
      "the label is in the page",
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

function runDocumentedBuildUnderDebug(root: string, documented: string): void {
  const secret = "station-build-shell-secret-0123456789abcdef";
  const rpcSecret =
    "https://rpc.devnet.example/?api-key=build-rpc-secret-987654";
  for (const debug of ["child_process", "*"]) {
    const outDir = mkdtempSync(join(tmpdir(), "limen-station-build-"));
    try {
      const r = spawnSync(
        "sh",
        ["-c", `${documented} --outDir "$1"`, "sh", outDir],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH ?? "",
            STATION_DISPLAY_TOKEN: secret,
            SOLANA_RPC_URL: rpcSecret,
            NODE_DEBUG: debug,
          },
          timeout: 120_000,
        },
      );
      assert.equal(r.status, 0, r.stderr.slice(-600));
      assert.ok(
        existsSync(join(outDir, "index.html")),
        "the documented build wrote index.html to the temporary outDir",
      );
      assert.match(
        r.stderr,
        /CHILD_PROCESS/,
        `NODE_DEBUG=${debug} traced child spawn`,
      );
      const combined = r.stdout + r.stderr;
      for (const forbidden of [
        secret,
        rpcSecret,
        "STATION_DISPLAY_TOKEN",
        "SOLANA_RPC_URL",
      ]) {
        assert.ok(
          !combined.includes(forbidden),
          `NODE_DEBUG=${debug} leaked ${forbidden.startsWith("http") || forbidden.includes("secret") ? "secret value" : forbidden} in output`,
        );
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

test("the station build is documented as node apps/station/build.ts, not an npm script, and under NODE_DEBUG=child_process prints neither an exported secret nor any spawn option holding it", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const stationReadme = readFileSync(join(APP, "README.md"), "utf8");
  const documented = /## Run[\s\S]*?```bash\n([^\n]+)\n```/
    .exec(stationReadme)?.[1]
    ?.trim();
  assert.ok(
    documented !== undefined,
    "apps/station/README.md documents a build command",
  );

  runDocumentedBuildUnderDebug(root, documented);

  assert.equal(documented, "node apps/station/build.ts");
  const apiReadme = readFileSync(
    join(root, "services", "api", "README.md"),
    "utf8",
  );
  assert.ok(apiReadme.includes("`node apps/station/build.ts`"));
  assert.ok(!apiReadme.includes("npm run build"));
  for (const manifestPath of [
    join(root, "package.json"),
    join(APP, "package.json"),
    join(root, "services", "api", "package.json"),
  ]) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    for (const [name, cmd] of Object.entries(manifest.scripts ?? {})) {
      assert.notEqual(name, "build", `${manifestPath} defines a build script`);
      assert.ok(
        !cmd.includes("build.ts"),
        `${manifestPath} script ${name} invokes build.ts`,
      );
    }
  }
});

test("the Vite child receives PATH and NODE_ENV=production, plus NODE_V8_COVERAGE when non-empty in the parent, and the station README and build.ts state that exact set", () => {
  const envKeysOf = (parentEnv: Record<string, string>): string[] => {
    const outDir = mkdtempSync(join(tmpdir(), "limen-station-build-"));
    try {
      const r = spawnSync(
        process.execPath,
        [join(APP, "build.ts"), "--outDir", outDir],
        {
          cwd: APP,
          encoding: "utf8",
          env: {
            PATH: process.env.PATH ?? "",
            NODE_DEBUG: "child_process",
            EXTRA_CALLER_VAR: "ignored",
            ...parentEnv,
          },
          timeout: 120_000,
        },
      );
      assert.equal(r.status, 0, r.stderr.slice(-600));
      const block = /envPairs: \[([\s\S]*?)\]/.exec(r.stderr)?.[1];
      assert.ok(block !== undefined, "CHILD_PROCESS logged envPairs");
      return [...block.matchAll(/'([A-Za-z0-9_]+)=/g)].map((m) => m[1]!);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  };

  assert.deepEqual(envKeysOf({}), ["PATH", "NODE_ENV"]);
  assert.deepEqual(envKeysOf({ NODE_V8_COVERAGE: "" }), ["PATH", "NODE_ENV"]);
  const covDir = mkdtempSync(join(tmpdir(), "limen-station-cov-"));
  try {
    assert.deepEqual(envKeysOf({ NODE_V8_COVERAGE: covDir }), [
      "PATH",
      "NODE_ENV",
      "NODE_V8_COVERAGE",
    ]);
  } finally {
    rmSync(covDir, { recursive: true, force: true });
  }

  for (const rel of ["README.md", "build.ts"]) {
    const text = readFileSync(join(APP, rel), "utf8");
    assert.match(text, /NODE_V8_COVERAGE/, `${rel} names NODE_V8_COVERAGE`);
    assert.doesNotMatch(
      text,
      /`?PATH`? and `?NODE_ENV`? alone/,
      `${rel} no longer says PATH and NODE_ENV alone`,
    );
  }
});

test("the documented build check runs against a temporary output directory so an existing apps/station/dist is left untouched", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const stationReadme = readFileSync(join(APP, "README.md"), "utf8");
  const documented = /## Run[\s\S]*?```bash\n([^\n]+)\n```/
    .exec(stationReadme)?.[1]
    ?.trim();
  assert.ok(documented !== undefined);

  const distDir = join(APP, "dist");
  const hadRealDist = existsSync(distDir);
  const backupRoot = hadRealDist
    ? mkdtempSync(join(tmpdir(), "limen-station-dist-backup-"))
    : null;
  try {
    if (backupRoot !== null) {
      cpSync(distDir, join(backupRoot, "dist"), { recursive: true });
      rmSync(distDir, { recursive: true, force: true });
    }

    runDocumentedBuildUnderDebug(root, documented);
    assert.equal(
      existsSync(distDir),
      false,
      "absent apps/station/dist remains absent",
    );

    mkdirSync(distDir, { recursive: true });
    const sentinel = "existing-dist-sentinel\n";
    writeFileSync(join(distDir, "index.html"), sentinel);
    writeFileSync(join(distDir, "extra.txt"), "keep\n");

    runDocumentedBuildUnderDebug(root, documented);
    assert.equal(
      readFileSync(join(distDir, "index.html"), "utf8"),
      sentinel,
      "existing apps/station/dist/index.html was not overwritten",
    );
    assert.equal(readFileSync(join(distDir, "extra.txt"), "utf8"), "keep\n");
  } finally {
    rmSync(distDir, { recursive: true, force: true });
    if (backupRoot !== null) {
      cpSync(join(backupRoot, "dist"), distDir, { recursive: true });
      rmSync(backupRoot, { recursive: true, force: true });
    }
  }
});
