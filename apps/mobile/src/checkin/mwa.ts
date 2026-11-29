// The check-in signer bound to the real Mobile Wallet Adapter (E-05, app half). Only the app
// uses this signer; the tests drive mwa-signer.ts with a fake transact too. Because the native
// adapter calls TurboModuleRegistry.getEnforcing("SolanaMobileWalletAdapter") at module load time
// (which throws in stock Expo Go), it is loaded lazily inside transact when a wallet action runs.

import { MissingDevelopmentBuildError } from "./dev-build.ts";
import { ed25519Verify } from "./ed25519.ts";
import { mwaSigner, type Transact } from "./mwa-signer.ts";

const MISSING_MWA_NATIVE =
  /TurboModuleRegistry|SolanaMobileWalletAdapter.*could not be found|doesn't seem to be linked|only compatible with React Native Android|Cannot find native module/i;

async function loadTransact(): Promise<Transact> {
  let mod: { transact?: unknown };
  try {
    mod = await import("@solana-mobile/mobile-wallet-adapter-protocol");
  } catch (err) {
    throw new MissingDevelopmentBuildError(
      "@solana-mobile/mobile-wallet-adapter-protocol",
      err,
    );
  }
  if (typeof mod.transact !== "function") {
    throw new MissingDevelopmentBuildError(
      "@solana-mobile/mobile-wallet-adapter-protocol",
    );
  }
  return mod.transact as Transact;
}

const lazyTransact: Transact = async (callback) => {
  const transact = await loadTransact();
  try {
    return await transact(callback);
  } catch (err) {
    if (err instanceof Error && MISSING_MWA_NATIVE.test(err.message)) {
      throw new MissingDevelopmentBuildError(
        "@solana-mobile/mobile-wallet-adapter-protocol",
        err,
      );
    }
    throw err;
  }
};

export const walletSigner = mwaSigner(lazyTransact, {
  appName: "limen",
  chain: "solana:devnet",
  verify: ed25519Verify,
});
